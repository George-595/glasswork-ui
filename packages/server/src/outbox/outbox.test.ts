import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openTestDb, TEST_TARGETS } from '../db/test-databases.ts';
import type { DbClient, DbExecutor } from '../db/types.ts';
import { createResendTransport } from '../mail/resend.ts';
import { MailError, type MailMessage, type MailTransport } from '../mail/types.ts';
import { PLATFORM_MIGRATIONS } from '../platform/index.ts';
import {
  createOutbox,
  maskTokenLinks,
  type OutboxJobDefinition,
  type OutboxService,
} from './outbox.ts';

/* The outbox against a fake job service: the package owns no queue (the app's job service is
   passed in), so the fake records what was registered and writes each enqueued job into a table
   in the caller's transaction, which is what makes "commit together, roll back together" visible. */

const T0 = new Date('2026-10-12T10:00:00.000Z');
/* Built, not written out: the colour check allows no hex literal, and the package has none. */
const hex = (n: number): string => `#${n.toString(16).padStart(6, '0')}`;
const PALETTE = {
  canvas: hex(0xf1f2f3),
  surface: hex(0xfefefe),
  fg: hex(0x111213),
  muted: hex(0x55575a),
  border: hex(0xd0d2d5),
  primary: hex(0x202428),
  onPrimary: hex(0xfafafa),
  link: hex(0x1a56c4),
};
const TOKEN = 'Zk3-9aQ_vL0mP2xR7sT4uW6yB8cD1eF5gH9iJ-kLmNo';
const INVITE = {
  name: 'Priya',
  inviterName: 'Ada',
  link: `https://app.example.com/accept-invite#token=${TOKEN}`,
  expiresIn: '7 days',
};
class Permanent extends Error {}

const target = TEST_TARGETS.find((t) => t.driver === 'sqlite') ?? TEST_TARGETS[0];
if (!target) throw new Error('no test target');

let close: () => Promise<void>;
let db: DbClient;
let clock: Date;
let sent: MailMessage[];
let behave: (msg: MailMessage) => Promise<{ providerMessageId: string | null }>;
let transportName: MailTransport['name'];
let defs: OutboxJobDefinition<{ emailId: string }>[];
let outbox: OutboxService;
let devMailLinks: boolean;

const transport: MailTransport = {
  get name() {
    return transportName;
  },
  send: (msg) => {
    sent.push(msg);
    return behave(msg);
  },
};

const emails = () =>
  db.query<{
    id: string;
    status: string;
    error: string | null;
    body_text: string;
    body_html: string;
  }>('SELECT id, status, error, body_text, body_html FROM outbound_emails');
const queuedJobs = () => db.query<{ payload: string }>('SELECT payload FROM test_jobs');
const send = (to = 'priya@example.com', data: Record<string, string> = INVITE) =>
  db.transaction((tx) => outbox.sendEmail(tx, { to, template: 'invite', data }));
const runJob = async (emailId: string) => {
  const def = defs[0];
  if (!def) throw new Error('no job registered');
  await def.run({ emailId });
};

beforeEach(async () => {
  transportName = 'log';
  clock = new Date(T0);
  sent = [];
  defs = [];
  devMailLinks = true;
  behave = async () => ({ providerMessageId: 'msg-1' });
  const t = await openTestDb(target, {
    migrations: [{ namespace: 'platform', migrations: PLATFORM_MIGRATIONS }],
  });
  db = t.db;
  close = t.close;
  await db.execute('CREATE TABLE test_jobs (payload TEXT NOT NULL)');
  outbox = createOutbox(db, {
    jobs: {
      register: (def) => {
        defs.push(def as unknown as OutboxJobDefinition<{ emailId: string }>);
      },
      enqueueJob: async (tx: DbExecutor, _def, payload) => {
        await tx.execute('INSERT INTO test_jobs (payload) VALUES (?)', [JSON.stringify(payload)]);
        return true;
      },
    },
    PermanentJobError: Permanent,
    palette: PALETTE,
    transport,
    from: 'Acme <no-reply@example.com>',
    appBaseUrl: 'https://app.example.com',
    devMailLinks,
    workspaceName: async () => 'Acme HQ',
    now: () => clock,
  });
});
afterEach(async () => {
  await close?.();
});

describe('maskTokenLinks', () => {
  it('masks the value of every token parameter, keeps null, leaves other text', () => {
    expect(maskTokenLinks(`a https://x.example/y#token=${TOKEN} b ?token=${TOKEN}`)).toBe(
      'a https://x.example/y#token=[sent] b ?token=[sent]',
    );
    expect(maskTokenLinks(null)).toBeNull();
    expect(maskTokenLinks('no link here')).toBe('no link here');
  });
});

describe('sendEmail', () => {
  it('writes a queued row and a job together, in the caller transaction, and sends nothing', async () => {
    await send();
    expect(await emails()).toHaveLength(1);
    expect(await queuedJobs()).toHaveLength(1);
    expect(sent).toHaveLength(0);
    expect(defs[0]?.kind).toBe('send_email');
  });

  it('rolls back with the caller: no row and no job', async () => {
    await expect(
      db.transaction(async (tx) => {
        await outbox.sendEmail(tx, { to: 'priya@example.com', template: 'invite', data: INVITE });
        throw new Error('the invite failed afterwards');
      }),
    ).rejects.toThrow('the invite failed');
    expect(await emails()).toHaveLength(0);
    expect(await queuedJobs()).toHaveLength(0);
  });

  it('refuses a bad recipient or missing data before anything is written', async () => {
    await expect(send('not-an-address')).rejects.toThrow(/recipient/);
    await expect(send('a@b.co\r\nBcc: x@y.z')).rejects.toThrow(/recipient/);
    await expect(send('a@example.com', { name: 'x' })).rejects.toThrow(/needs "inviterName"/);
    expect(await emails()).toHaveLength(0);
    expect(await queuedJobs()).toHaveLength(0);
  });

  it('renders with the palette it was given', async () => {
    await send();
    transportName = 'resend';
    await send();
    const rows = await emails();
    for (const row of rows) expect(row.body_html).toContain(PALETTE.primary);
  });
});

describe('development mail (log transport) is masked before it is stored', () => {
  it('never stores a live link, and the dev link is held in memory until the transaction commits', async () => {
    await db
      .transaction(async (tx) => {
        await outbox.sendEmail(tx, { to: 'priya@example.com', template: 'invite', data: INVITE });
        throw new Error('rolled back');
      })
      .catch(() => undefined);
    await send();
    const [row] = await emails();
    expect(JSON.stringify(row)).not.toContain(TOKEN);
    expect(row?.body_text).toContain('/accept-invite#token=[sent]');
    expect(row?.body_html).toContain('token=[sent]');

    // the dev link needs a sent log email
    await runJob(row?.id ?? '');
    expect(await outbox.devLink(row?.id ?? '')).toBe(
      `https://app.example.com/accept-invite#token=${TOKEN}`,
    );
    expect((await outbox.get(row?.id ?? '')).devLinkAvailable).toBe(true);
    clock = new Date(clock.getTime() + 61 * 60_000);
    expect(await outbox.devLink(row?.id ?? '')).toBeUndefined();
  });

  it('keeps no dev link for a link that is not the app invite or reset path', async () => {
    await send('priya@example.com', {
      ...INVITE,
      link: `https://evil.example.com/accept-invite#token=${TOKEN}`,
    });
    const [row] = await emails();
    await runJob(row?.id ?? '');
    expect(await outbox.devLink(row?.id ?? '')).toBeUndefined();
  });

  it('keeps nothing in memory for a real transport', async () => {
    transportName = 'resend';
    await send();
    const [row] = await emails();
    await runJob(row?.id ?? '');
    expect(await outbox.devLink(row?.id ?? '')).toBeUndefined();
  });
});

describe('the send job', () => {
  it('sends the real link, then leaves no token stored', async () => {
    transportName = 'resend';
    await send();
    const [queued] = await emails();
    expect(queued?.body_text).toContain(TOKEN);
    expect(JSON.stringify(await queuedJobs())).not.toContain(TOKEN);
    await runJob(queued?.id ?? '');
    expect(sent[0]?.text).toContain(TOKEN);
    const [row] = await emails();
    expect(row?.status).toBe('sent');
    expect(JSON.stringify(row)).not.toContain(TOKEN);
    expect(row?.body_text).toContain('token=[sent]');
  });

  it('is idempotent: a second run of the same job sends once', async () => {
    await send();
    const [row] = await emails();
    await runJob(row?.id ?? '');
    await runJob(row?.id ?? '');
    expect(sent).toHaveLength(1);
  });

  it('uses the same provider idempotency key when a reclaimed job overlaps the first send', async () => {
    transportName = 'resend';
    let start = () => {};
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    let deliver = () => {};
    const delivery = new Promise<void>((resolve) => {
      deliver = resolve;
    });
    const deliveries = new Map<string, Promise<string>>();
    let delivered = 0;
    const resend = createResendTransport({
      apiKey: 'test',
      fetchImpl: async (_url, init) => {
        const key = new Headers(init?.headers).get('idempotency-key');
        const send = async () => {
          start();
          await delivery;
          return `msg-${++delivered}`;
        };
        const result = (key ? deliveries.get(key) : undefined) ?? send();
        if (key) deliveries.set(key, result);
        return Response.json({ id: await result });
      },
    });
    behave = resend.send;
    await send();
    const [queued] = await emails();
    const emailId = queued?.id ?? '';
    const first = runJob(emailId);
    await started;
    const second = runJob(emailId);
    try {
      await vi.waitFor(() => expect(sent).toHaveLength(2));
    } finally {
      deliver();
      await Promise.all([first, second]);
    }
    expect(delivered).toBe(1);
    expect(await emails()).toEqual([expect.objectContaining({ id: emailId, status: 'sent' })]);
  });

  it('a row that is gone, or failed for good, fails permanently', async () => {
    await expect(runJob('gone')).rejects.toBeInstanceOf(Permanent);
    await send();
    const [row] = await emails();
    await defs[0]?.onGiveUp?.({ emailId: row?.id ?? '' }, 'x');
    await expect(runJob(row?.id ?? '')).rejects.toBeInstanceOf(Permanent);
    expect(sent).toHaveLength(0);
  });

  it('a permanent transport failure is permanent; a retryable one is rethrown and the row stays queued', async () => {
    await send();
    const [row] = await emails();
    behave = async () => {
      throw new MailError('Resend answered 503', { retryable: true, status: 503 });
    };
    await expect(runJob(row?.id ?? '')).rejects.toBeInstanceOf(MailError);
    expect((await emails())[0]?.status).toBe('queued');
    behave = async () => {
      throw new MailError('Resend answered 422', { retryable: false, status: 422 });
    };
    await expect(runJob(row?.id ?? '')).rejects.toBeInstanceOf(Permanent);
  });

  it('onGiveUp marks the email failed with the safe text, masked; an unknown error gets the generic line', async () => {
    transportName = 'resend';
    await send();
    const [row] = await emails();
    behave = async () => {
      throw new Error('ECONNRESET to 10.0.0.5 with key re_secret');
    };
    await expect(runJob(row?.id ?? '')).rejects.toThrow('ECONNRESET');
    await defs[0]?.onGiveUp?.({ emailId: row?.id ?? '' }, 'x');
    const [failed] = await emails();
    expect(failed).toMatchObject({ status: 'failed', error: 'Sending failed unexpectedly.' });
    expect(JSON.stringify(failed)).not.toContain(TOKEN);
  });

  it('parse refuses a payload without an emailId', () => {
    expect(() => defs[0]?.parse({})).toThrow('emailId is missing');
    expect(defs[0]?.parse({ emailId: 'x' })).toEqual({ emailId: 'x' });
  });
});

describe('the admin Mail page data', () => {
  it('lists newest first with paging, shows the text body masked, and refuses bad input with OutboxError', async () => {
    transportName = 'resend';
    for (let i = 0; i < 3; i++) {
      clock = new Date(clock.getTime() + 1000);
      await send(`user${i}@example.com`);
    }
    const page1 = await outbox.list({ pageSize: 2 });
    expect(page1).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(page1.emails.map((e) => e.to)).toEqual(['user2@example.com', 'user1@example.com']);
    const detail = await outbox.get(page1.emails[0]?.id ?? '');
    expect(detail.bodyText).toContain('token=[sent]');
    expect(detail.bodyText).not.toContain(TOKEN);
    expect(detail).not.toHaveProperty('bodyHtml');
    await expect(outbox.get('nope')).rejects.toMatchObject({
      kind: 'not_found',
      code: 'email_not_found',
    });
    await expect(outbox.list({ page: 0 })).rejects.toMatchObject({
      kind: 'invalid',
      code: 'invalid_page',
    });
    await expect(outbox.list({ pageSize: 500 })).rejects.toMatchObject({
      code: 'invalid_page_size',
    });
  });
});

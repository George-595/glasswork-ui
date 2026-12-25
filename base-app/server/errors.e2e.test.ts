/* Tracing and error alerts through the real app (createApp: the same wiring `npm start` runs),
   on a fresh in-memory SQLite database. A deliberate crash (POST /api/dev/throw, ERRORS_DEV_THROW)
   becomes one error group, one admin notification and one stored trace; and a test email, password
   and session cookie reach none of it. */
import type { AddressInfo } from 'node:net';
import { defineJob } from '@glassyard/server/jobs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type App, createApp } from './app.ts';
import { readServerEnv } from './config/env.ts';

const EMAIL = 'private.person@example.test';
const PASSWORD = 'Pa55-w0rd-secret-probe-7731';
const RELEASE = 'rel-2026-12-21';
const ORIGIN = 'http://127.0.0.1:5173';

let app: App;
let base = '';
let cookie = '';
const lines: Record<string, unknown>[] = [];
let stdout: ReturnType<typeof vi.spyOn>;

// biome-ignore lint/suspicious/noExplicitAny: response JSON is inspected loosely in tests
type Json = any; // oxlint-disable-line typescript/no-explicit-any

beforeAll(async () => {
  // the app's own log lines, as JSON, without printing them
  stdout = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    for (const text of String(chunk).split('\n')) {
      if (!text.startsWith('{')) continue;
      try {
        lines.push(JSON.parse(text));
      } catch {
        // not one of ours
      }
    }
    return true;
  }) as typeof process.stdout.write);
  const env = readServerEnv({
    ERRORS_DEV_THROW: 'true',
    APP_RELEASE: RELEASE,
    TRACING: 'log',
    LOG_LEVEL: 'debug',
    ADMIN_EMAIL: EMAIL,
    ADMIN_PASSWORD: PASSWORD,
  });
  app = await createApp(env, { schema: 'migrate', ssr: 'off' });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', () => resolve()));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  if (res.status !== 200) throw new Error(`sign-in failed: ${res.status}`);
  cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
});

afterAll(async () => {
  stdout.mockRestore();
  app.server.closeAllConnections();
  await new Promise<void>((resolve) => app.server.close(() => resolve()));
  await app.services.flushObservability();
  await app.db.close();
});

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin: ORIGIN, cookie, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const json = async (r: Response | Promise<Response>): Promise<Json> => (await r).json();
/* Runs every job that is due, a few at a time as the runner would. */
async function runDueJobs(): Promise<void> {
  for (let pass = 0; pass < 20; pass += 1) {
    const started = await app.services.jobs.tick();
    await app.services.jobs.idle();
    if (started === 0) return;
  }
}
const settle = () => app.services.flushObservability();
const throwKind = async (kind: 'type' | 'range', path = '/api/dev/throw') => {
  const res = await call('POST', path, { kind });
  const body = await json(res);
  await settle();
  return { res, body };
};
const groups = async (): Promise<Json[]> =>
  (await json(call('GET', '/api/admin/errors'))).groups as Json[];
const alertsOf = async (title: string): Promise<Json[]> => {
  const reply = await json(call('GET', '/api/notifications?limit=50'));
  if (!Array.isArray(reply.notifications)) throw new Error(JSON.stringify(reply));
  return (reply.notifications as Json[]).filter((n) => n.title === title);
};

describe('an error through the whole app', () => {
  let fingerprint = '';

  it('a dev throw answers 500 with an errorId and no internals', async () => {
    const { res, body } = await throwKind('type');
    expect(res.status).toBe(500);
    expect(body.error.code).toBe('internal_error');
    expect(body.error.errorId).toMatch(/^[\w.-]{8,64}$/);
    expect(JSON.stringify(body)).not.toContain('dev throw');
  });

  it('makes one open group at the route template, with the release', async () => {
    const found = await groups();
    expect(found).toHaveLength(1);
    const [g] = found;
    expect(g).toMatchObject({
      status: 'open',
      count: 1,
      source: 'http',
      location: 'POST /api/dev/throw',
      errorType: 'TypeError',
      lastRelease: RELEASE,
      firstRelease: RELEASE,
    });
    expect(g.fingerprint).toMatch(/^[0-9a-f]{32}$/);
    expect(g.frames[0]).toContain('devThrowTypeError@server/routes/dev-throw.ts');
    fingerprint = g.fingerprint;
  });

  it('raises one admin "New error" notification linking the full fingerprint', async () => {
    const made = await alertsOf('New error');
    expect(made).toHaveLength(1);
    expect(made[0].link).toBe(`/admin/errors#${fingerprint}`);
    expect(made[0].kind).toBe('system');
    expect(made[0].body).toBe('POST /api/dev/throw · TypeError · 1 time');
  });

  it('a second throw adds to the count and makes no new notification', async () => {
    await throwKind('type');
    expect((await groups())[0]).toMatchObject({ count: 2 });
    expect(await alertsOf('New error')).toHaveLength(1);
  });

  it('resolved, then thrown again, is "Error is back"', async () => {
    const done = await json(
      call('POST', `/api/admin/errors/${fingerprint}/status`, { from: 'open', to: 'resolved' }),
    );
    expect(done).toMatchObject({ ok: true, changed: true });
    const stale = await json(
      call('POST', `/api/admin/errors/${fingerprint}/status`, { from: 'open', to: 'muted' }),
    );
    expect(stale).toMatchObject({ ok: true, changed: false });
    await throwKind('type');
    expect((await alertsOf('Error is back')).length).toBe(1);
    expect((await groups()).find((g) => g.fingerprint === fingerprint)).toMatchObject({
      status: 'open',
      count: 3,
    });
  });

  it('a RangeError is a second group; twenty of them make "Error is rising" once', async () => {
    for (let i = 0; i < 20; i += 1) await call('POST', '/api/dev/throw', { kind: 'range' });
    await settle();
    const found = await groups();
    expect(found).toHaveLength(2);
    expect(found.find((g) => g.errorType === 'RangeError')).toMatchObject({ count: 20 });
    expect(await alertsOf('Error is rising')).toHaveLength(1);
    expect(await alertsOf('New error')).toHaveLength(2);
  });

  it('get_error keeps the failed request’s spans, and its trace is the one in the 500’s log line', async () => {
    const res = await call('POST', '/api/dev/throw', { kind: 'type' });
    const body = await json(res);
    await settle();
    const detail = await json(call('GET', `/api/admin/errors/${fingerprint}`));
    const names = (detail.sample as Json[]).map((s) => s.name);
    expect(names).toContain('POST /api/dev/throw');
    const request = lines.find((l) => l.msg === 'request' && l.requestId === body.error.errorId);
    expect(request?.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(detail.lastTraceId).toBe(request?.traceId);
    expect(detail.lastRequestId).toBe(body.error.errorId);
    expect(detail.sample.every((s: Json) => s.traceId === detail.lastTraceId)).toBe(true);
    // the error's own log line carries the same ids
    const failure = lines.find(
      (l) => l.msg === 'unhandled error' && l.errorId === body.error.errorId,
    );
    expect(failure?.traceId).toBe(detail.lastTraceId);
  });

  it('after the bucket, errors.deliver ran and every alert row is in_app', async () => {
    const past = new Date(Date.now() - 60_000);
    await app.db.execute("UPDATE jobs SET run_at = ? WHERE kind = 'errors.deliver'", [past]);
    await runDueJobs();
    const rows = await app.db.query<{ status: string }>('SELECT status FROM error_alerts');
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect([...new Set(rows.map((r) => r.status))]).toEqual(['in_app']);
    const detail = await json(call('GET', `/api/admin/errors/${fingerprint}`));
    expect(detail.alerts.length).toBeGreaterThan(0);
    expect(detail.alerts.every((a: Json) => a.status === 'in_app')).toBe(true);
    expect(detail.alerts.every((a: Json) => a.release === RELEASE)).toBe(true);
  });

  it('the errors are for admins only, and a malformed fingerprint is refused', async () => {
    const anonymous = await fetch(`${base}/api/admin/errors`);
    expect(anonymous.status).toBe(401);
    const bad = await call('GET', '/api/admin/errors/not-a-fingerprint');
    expect(bad.status).toBe(400);
    const missing = await call('GET', `/api/admin/errors/${'0'.repeat(32)}`);
    expect(missing.status).toBe(404);
  });
});

describe('no timer runs while nothing is queued', () => {
  const timers = () => process.getActiveResourcesInfo().filter((t) => t === 'Timeout').length;

  it('a capture leaves no timer behind once it is written', async () => {
    await throwKind('range');
    await runDueJobs();
    const before = timers();
    await throwKind('range');
    await settle();
    await runDueJobs();
    expect(timers()).toBeLessThanOrEqual(before);
  });
});

describe('a test email, password and session cookie reach nothing exported, stored or sent', () => {
  const SECRETS = () => {
    const session = cookie.split('=')[1] ?? '';
    return { email: EMAIL, password: PASSWORD, cookie: session, loopback: '127.0.0.1' };
  };

  it('even when the crash carries them in its message, query, headers and a job', async () => {
    // a crash whose message holds the email and password (the way a careless `throw` would)
    const probe = defineJob({
      kind: 'privacy.probe',
      maxAttempts: 1,
      parse: () => undefined,
      run: async () => {
        throw new Error(`failed for ${EMAIL} with password ${PASSWORD} at 127.0.0.1`);
      },
    });
    app.services.jobs.register(probe);
    await app.db.transaction(async (tx) => {
      await app.services.jobs.enqueue(tx, 'privacy.probe', undefined, { maxAttempts: 1 });
    });
    await runDueJobs();
    // a crash on a request that carries them in the query, the user agent and the request id
    const query = `?email=${encodeURIComponent(EMAIL)}&password=${encodeURIComponent(PASSWORD)}`;
    await call(
      'POST',
      `/api/dev/throw${query}`,
      { kind: 'range' },
      { 'user-agent': `Mozilla/5.0 (${EMAIL})`, 'x-forwarded-for': '203.0.113.9' },
    );
    await settle();

    // a control: the scan below can see the secrets where they are allowed to be (the job's own
    // row keeps its failure text, as it always has), so a clean result is not a blind one
    const [probeRow] = await app.db.query(
      "SELECT last_error FROM jobs WHERE kind = 'privacy.probe'",
    );
    expect(JSON.stringify(probeRow)).toContain(EMAIL);
    const found = await groups();
    expect(found.some((g) => g.source === 'job' && g.location === 'privacy.probe')).toBe(true);
    const stored = {
      groups: await app.db.query('SELECT * FROM error_groups'),
      alerts: await app.db.query('SELECT * FROM error_alerts'),
      // the alerts' own notifications (others, such as a new sign-in, carry an address on purpose)
      notifications: await app.db.query(
        "SELECT * FROM notifications WHERE link LIKE '/admin/errors%'",
      ),
      deliveryJobs: await app.db.query("SELECT * FROM jobs WHERE kind LIKE 'errors.%'"),
      emails: await app.db.query('SELECT * FROM outbound_emails'),
    };
    const exported = {
      list: found,
      details: await Promise.all(
        found.map((g) => json(call('GET', `/api/admin/errors/${g.fingerprint}`))),
      ),
      notifications: (
        (await json(call('GET', '/api/notifications?limit=50'))).notifications as Json[]
      ).filter((n) => String(n.link).startsWith('/admin/errors')),
      // every span as the log sink wrote it (what TRACING=log exports)
      spans: lines.filter((l) => l.msg === 'span'),
    };
    expect(stored.groups.length).toBeGreaterThan(0);
    expect(exported.spans.length).toBeGreaterThan(0);
    for (const [where, value] of Object.entries({ ...stored, ...exported })) {
      const text = JSON.stringify(value);
      for (const [what, secret] of Object.entries(SECRETS())) {
        expect({ where, what, leaked: text.includes(secret) }).toEqual({
          where,
          what,
          leaked: false,
        });
      }
      expect({ where, leaked: text.includes('203.0.113.9') }).toEqual({ where, leaked: false });
    }
    // the query reached the log line only as keys-allowed-or-redacted, never the values
    const requestLines = JSON.stringify(lines.filter((l) => l.msg === 'request'));
    expect(requestLines).not.toContain(PASSWORD);
  });
});

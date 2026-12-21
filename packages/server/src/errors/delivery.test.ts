import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openTestDb, type TestDb } from '../db/test-databases.ts';
import type { DbExecutor } from '../db/types.ts';
import type { EnqueueOptions, JobContext } from '../jobs/service.ts';
import { createLogger } from '../log/logger.ts';
import { errorDelivery } from './delivery.ts';
import { ERROR_MIGRATIONS } from './migrations.ts';
import { createErrorStore, type ErrorStore } from './store.ts';
import type { AlertSink, OutwardBatch, QuietHours } from './types.ts';

/* Delivery on a memory clock: a fake sink, a fake jobs queue that honours dedupe keys and runAt,
   SQLite underneath. */

const T0 = new Date('2026-12-21T10:00:00.000Z');
const MIN = 60_000;
const DAY = 86_400_000;
const boom = (): Error => {
  const e = new Error('boom');
  e.stack = 'Error: boom\n    at load (/srv/app/server/things.ts:3:3)';
  return e;
};

interface Queued {
  kind: string;
  runAt: Date;
  key: string | undefined;
  ran: boolean;
}

function setup(opts: {
  quiet?: QuietHours | null;
  rules?: Parameters<typeof errorDelivery>[0]['rules'];
  sink?: Partial<AlertSink> & { send?: AlertSink['send'] };
  noSink?: boolean;
}) {
  const state = {
    clock: T0,
    queue: [] as Queued[],
    keys: new Set<string>(),
    sent: [] as OutwardBatch[],
    pauses: [] as { sink: string; failures: number; since: string }[],
    sinkResult: 'sent' as 'sent' | 'failed',
    sinkOn: true,
    lines: [] as string[],
  };
  const sink: AlertSink = {
    name: 'fake',
    enabled: async () => state.sinkOn,
    send: async (b) => {
      state.sent.push(b);
      return state.sinkResult;
    },
    ...opts.sink,
  };
  const enqueue = async (_tx: DbExecutor, kind: string, _p: undefined, o: EnqueueOptions) => {
    if (o.dedupeKey) {
      if (state.keys.has(o.dedupeKey)) return false;
      state.keys.add(o.dedupeKey);
    }
    state.queue.push({ kind, runAt: o.runAt ?? state.clock, key: o.dedupeKey, ran: false });
    return true;
  };
  return { state, sink, enqueue, opts };
}

describe('error delivery', () => {
  let t: TestDb;
  let h: ReturnType<typeof setup>;
  let store: ErrorStore;
  let delivery: ReturnType<typeof errorDelivery>;

  const build = (o: Parameters<typeof setup>[0] = {}) => {
    h = setup(o);
    const log = createLogger({ write: (l) => h.state.lines.push(l) });
    delivery = errorDelivery({
      db: t.db,
      app: 'test-app',
      sinks: o.noSink ? [] : [h.sink],
      rules: o.rules,
      quietHours: async () => o.quiet ?? null,
      link: (fp) => (fp ? `https://app.example/errors#${fp}` : null),
      enqueue: h.enqueue,
      onPaused: async (_tx, info) => {
        h.state.pauses.push(info);
      },
      now: () => h.state.clock,
      log,
    });
    store = createErrorStore({
      db: t.db,
      now: () => h.state.clock,
      root: '/srv/app',
      release: 'rel-1',
      onAlert: (tx) => delivery.enqueueDelivery(tx, h.state.clock),
    });
  };
  const ctx = (): JobContext => ({
    jobId: 'j',
    kind: 'errors.deliver',
    attempt: 1,
    maxAttempts: 3,
    signal: new AbortController().signal,
    now: () => h.state.clock,
  });
  /** Real time passes before the error: jobs due by `at` run first. */
  const alertAt = async (at: Date, location = 'GET /a') => {
    await runUntil(at);
    return store.record({ source: 'http', location, error: boom() });
  };
  /** The jobs runner: moves the clock to each due job in order and runs it. */
  const runUntil = async (until: Date) => {
    for (;;) {
      const next = h.state.queue
        .filter((q) => !q.ran && q.runAt <= until)
        .toSorted((a, b) => a.runAt.getTime() - b.runAt.getTime())[0];
      if (!next) break;
      next.ran = true;
      if (next.runAt > h.state.clock) h.state.clock = next.runAt;
      await delivery.job.run(undefined, ctx());
    }
    h.state.clock = until;
  };
  const rows = async () =>
    t.db.query(
      'SELECT status, due_at, finished_at, batch_id, attempts FROM error_alerts ORDER BY created_at, id',
    );
  const statuses = async () => (await rows()).map((r) => String(r.status));

  beforeEach(async () => {
    t = await openTestDb(
      { driver: 'sqlite', url: undefined, available: true },
      { migrations: [{ namespace: 'errors', migrations: ERROR_MIGRATIONS }] },
    );
  });
  afterEach(async () => {
    vi.useRealTimers();
    await t.close();
  });

  it('two alerts more than a bucket apart give two deliveries', async () => {
    build();
    await alertAt(T0, 'GET /a');
    await alertAt(new Date(T0.getTime() + 2 * MIN), 'GET /b');
    await runUntil(new Date(T0.getTime() + 3 * MIN));
    expect(h.state.sent.map((b) => b.alerts.length)).toEqual([1, 1]);
    expect(await statuses()).toEqual(['sent', 'sent']);
    expect(h.state.sent[0]).toMatchObject({ app: 'test-app', lastOfDay: false });
    expect(h.state.sent[0]?.alerts[0]).toMatchObject({ reason: 'new', release: 'rel-1', count: 1 });
    expect(h.state.sent[0]?.link(h.state.sent[0].alerts[0]?.fingerprint ?? null)).toMatch(
      /#[0-9a-f]{32}$/,
    );
  });

  it('ten alerts in one bucket give one message', async () => {
    build();
    for (let i = 0; i < 10; i += 1) await alertAt(new Date(T0.getTime() + i * 1000), `GET /r/${i}`);
    await runUntil(new Date(T0.getTime() + 2 * MIN));
    expect(h.state.sent).toHaveLength(1);
    expect(h.state.sent[0]?.alerts).toHaveLength(10);
    expect(h.state.sent[0]?.since).toBe(T0.toISOString());
    // the bucket's job and the next bucket's (the late-commit net): both, each once
    expect(h.state.queue.filter((q) => q.kind === 'errors.deliver')).toHaveLength(2);
  });

  it('a batch is at most maxBatch rows and the rest follow in the next message', async () => {
    build({ rules: { maxBatch: 3 } });
    for (let i = 0; i < 7; i += 1) await alertAt(new Date(T0.getTime() + i * 1000), `GET /r/${i}`);
    await runUntil(new Date(T0.getTime() + 2 * MIN));
    expect(h.state.sent.map((b) => b.alerts.length)).toEqual([3, 3, 1]);
  });

  it('quiet hours hold a batch and deliver it at the end, across the October clock change', async () => {
    const quiet: QuietHours = { from: '22:00', to: '07:00', zone: 'Europe/London' };
    build({ quiet });
    // 2026-10-24 23:30Z is 00:30 on the 25th in BST; the clocks go back at 02:00 BST, so the
    // morning end is 07:00 GMT = 07:00Z.
    const at = new Date('2026-10-24T23:30:00.000Z');
    await alertAt(at);
    await runUntil(new Date('2026-10-25T06:59:00.000Z'));
    expect(h.state.sent).toHaveLength(0);
    expect(await statuses()).toEqual(['pending']);
    const held = h.state.queue.find((q) => q.key?.startsWith('errors.deliver:q:'));
    expect(held?.runAt.toISOString()).toBe('2026-10-25T07:00:00.000Z');
    await runUntil(new Date('2026-10-25T07:01:00.000Z'));
    expect(h.state.sent).toHaveLength(1);
    expect(h.state.sent[0]?.since).toBe(at.toISOString());
  });

  it('quiet hours in summer end at 07:00 local (06:00Z), and none are outside them', async () => {
    build({ quiet: { from: '22:00', to: '07:00', zone: 'Europe/London' } });
    await alertAt(new Date('2026-07-01T21:30:00.000Z')); // 22:30 BST
    await runUntil(new Date('2026-07-01T22:00:00.000Z'));
    expect(
      h.state.queue.find((q) => q.key?.startsWith('errors.deliver:q:'))?.runAt.toISOString(),
    ).toBe('2026-07-02T06:00:00.000Z');
    await runUntil(new Date('2026-07-02T06:01:00.000Z'));
    expect(h.state.sent).toHaveLength(1);
  });

  it('the cap: the 10th message has lastOfDay, the next goes out tomorrow with no new alert', async () => {
    build();
    for (let i = 0; i < 11; i += 1)
      await alertAt(new Date(T0.getTime() + i * 2 * MIN), `GET /r/${i}`);
    await runUntil(new Date(T0.getTime() + 30 * MIN));
    expect(h.state.sent).toHaveLength(10);
    expect(h.state.sent.map((b) => b.lastOfDay)).toEqual([...Array(9).fill(false), true]);
    expect((await statuses()).filter((s) => s === 'pending')).toHaveLength(1);
    const tomorrow = new Date('2026-12-22T00:00:00.000Z');
    expect(h.state.queue.some((q) => q.key === `errors.deliver:d:${tomorrow.toISOString()}`)).toBe(
      true,
    );
    await runUntil(new Date(tomorrow.getTime() + MIN));
    expect(h.state.sent).toHaveLength(11);
    expect(h.state.sent[10]?.alerts).toHaveLength(1);
    expect(h.state.sent[10]?.lastOfDay).toBe(false);
  });

  it('a failing sink fails the batch and is not called again for it', async () => {
    build();
    h.state.sinkResult = 'failed';
    await alertAt(T0);
    await runUntil(new Date(T0.getTime() + MIN));
    await delivery.job.run(undefined, ctx());
    await delivery.job.run(undefined, ctx());
    expect(h.state.sent).toHaveLength(1);
    expect(await statuses()).toEqual(['failed']);
    const logged = h.state.lines
      .map((l) => JSON.parse(l))
      .find((l) => l.msg === 'errors.alert_failed');
    expect(logged).toMatchObject({ sink: 'fake', batch: 1 });
    expect(JSON.stringify(logged)).not.toContain('boom');
  });

  it('a sink that throws counts as failed', async () => {
    build({
      sink: {
        send: async () => {
          throw new Error('network down');
        },
      },
    });
    await alertAt(T0);
    await runUntil(new Date(T0.getTime() + MIN));
    expect(await statuses()).toEqual(['failed']);
  });

  it('two consecutive failures call onPaused once, hold rows in-app for pauseMs, then allow one probe', async () => {
    build();
    h.state.sinkResult = 'failed';
    await alertAt(T0, 'GET /a');
    await runUntil(new Date(T0.getTime() + MIN));
    expect(h.state.pauses).toHaveLength(0);
    await alertAt(new Date(T0.getTime() + 2 * MIN), 'GET /b');
    await runUntil(new Date(T0.getTime() + 3 * MIN));
    expect(h.state.pauses).toHaveLength(1);
    expect(h.state.pauses[0]).toMatchObject({ sink: 'fake', failures: 2 });
    expect(h.state.sent).toHaveLength(2);
    // paused: the next alert is in_app and the sink is not called
    await alertAt(new Date(T0.getTime() + 5 * MIN), 'GET /c');
    await runUntil(new Date(T0.getTime() + 6 * MIN));
    expect(h.state.sent).toHaveLength(2);
    expect((await statuses()).at(-1)).toBe('in_app');
    // after pauseMs one probe batch is allowed; it succeeds
    h.state.sinkResult = 'sent';
    await alertAt(new Date(T0.getTime() + 2 * DAY), 'GET /d');
    await runUntil(new Date(T0.getTime() + 2 * DAY + MIN));
    expect(h.state.sent).toHaveLength(3);
    expect((await statuses()).at(-1)).toBe('sent');
    expect(h.state.pauses).toHaveLength(1);
  });

  it('a failed probe starts no new notice (still one run of failures)', async () => {
    build();
    h.state.sinkResult = 'failed';
    for (let i = 0; i < 2; i += 1) {
      await alertAt(new Date(T0.getTime() + i * 2 * MIN), `GET /r/${i}`);
      await runUntil(new Date(T0.getTime() + i * 2 * MIN + MIN));
    }
    await alertAt(new Date(T0.getTime() + 2 * DAY), 'GET /probe');
    await runUntil(new Date(T0.getTime() + 2 * DAY + MIN));
    expect(h.state.sent).toHaveLength(3);
    expect(h.state.pauses).toHaveLength(1);
  });

  it('a sink that never resolves is failed at 15 s', async () => {
    build({ sink: { send: () => new Promise<never>(() => {}) } });
    await alertAt(T0);
    vi.useFakeTimers();
    const run = delivery.job.run(undefined, ctx());
    await vi.advanceTimersByTimeAsync(15_000);
    await run;
    expect(await statuses()).toEqual(['failed']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a stale sending row past the lease becomes failed and is never resent', async () => {
    build();
    await alertAt(T0);
    await t.db.execute(
      "UPDATE error_alerts SET status = 'sending', batch_id = 'b1', claimed_at = ?, attempts = 1",
      [new Date(T0.getTime() - 6 * MIN)],
    );
    await delivery.job.run(undefined, ctx());
    expect(await statuses()).toEqual(['failed']);
    expect(h.state.sent).toHaveLength(0);
    expect(
      h.state.lines.map((l) => JSON.parse(l)).some((l) => l.msg === 'errors.alert_uncertain'),
    ).toBe(true);
    // a claim inside the lease is left alone
    await alertAt(new Date(T0.getTime() + MIN), 'GET /b');
    await t.db.execute(
      "UPDATE error_alerts SET status = 'sending', batch_id = 'b2', claimed_at = ? WHERE status = 'pending'",
      [new Date(T0.getTime())],
    );
    await delivery.job.run(undefined, ctx());
    expect((await statuses()).at(-1)).toBe('sending');
  });

  it('with no enabled sink rows go in_app and do not count towards the cap', async () => {
    build({ noSink: true });
    for (let i = 0; i < 12; i += 1)
      await alertAt(new Date(T0.getTime() + i * 2 * MIN), `GET /r/${i}`);
    await runUntil(new Date(T0.getTime() + 30 * MIN));
    expect((await statuses()).every((s) => s === 'in_app')).toBe(true);
    // the sink is switched on: today's cap is untouched
    h.state.sinkOn = true;
    const on = errorDelivery({
      db: t.db,
      app: 'a',
      sinks: [h.sink],
      quietHours: async () => null,
      link: () => null,
      enqueue: h.enqueue,
      now: () => h.state.clock,
    });
    await alertAt(new Date(T0.getTime() + 40 * MIN), 'GET /late');
    await on.job.run(undefined, ctx());
    expect(h.state.sent).toHaveLength(1);
  });

  it('a sink switched off at send time leaves the rows in_app', async () => {
    build();
    h.state.sinkOn = false;
    await alertAt(T0);
    await runUntil(new Date(T0.getTime() + MIN));
    expect(await statuses()).toEqual(['in_app']);
    expect(h.state.sent).toHaveLength(0);
  });

  it('running the job twice concurrently sends once', async () => {
    build();
    await alertAt(T0);
    h.state.clock = new Date(T0.getTime() + MIN);
    await Promise.all([delivery.job.run(undefined, ctx()), delivery.job.run(undefined, ctx())]);
    expect(h.state.sent).toHaveLength(1);
    expect(await statuses()).toEqual(['sent']);
  });

  it('enqueues one job per bucket under a bucketed key and none under the old fixed key', async () => {
    build();
    await alertAt(T0, 'GET /a');
    await alertAt(new Date(T0.getTime() + 5_000), 'GET /b');
    await alertAt(new Date(T0.getTime() + 31_000), 'GET /c');
    const keys = h.state.queue.map((q) => q.key);
    expect(keys).toEqual([
      'errors.deliver:b:2026-12-21T10:00:00.000Z',
      'errors.deliver:b:2026-12-21T10:00:30.000Z',
      'errors.deliver:b:2026-12-21T10:01:00.000Z',
    ]);
    expect(h.state.queue[0]?.runAt.toISOString()).toBe('2026-12-21T10:00:30.000Z');
  });

  it('S2: an alert that commits after its bucket job already ran is delivered one bucket later', async () => {
    build();
    await alertAt(T0, 'GET /a');
    await runUntil(new Date(T0.getTime() + 31_000)); // the bucket's job ran and sent A
    expect(h.state.sent).toHaveLength(1);
    // B's clock was inside that bucket, but it commits only now: the key is taken, the job has run
    h.state.clock = new Date(T0.getTime() + 29_000);
    await store.record({ source: 'http', location: 'GET /b', error: boom() });
    expect(await statuses()).toEqual(['sent', 'pending']);
    await runUntil(new Date(T0.getTime() + 61_000));
    expect(h.state.sent).toHaveLength(2);
    expect(await statuses()).toEqual(['sent', 'sent']);
  });

  it('S2: a stale alert clock is lifted to the wall clock, so it never reuses a finished bucket', async () => {
    build();
    await alertAt(T0, 'GET /a');
    await runUntil(new Date(T0.getTime() + 31_000));
    await t.db.transaction((tx) => delivery.enqueueDelivery(tx, T0)); // an alert stamped T0
    const keys = h.state.queue.filter((q) => !q.ran).map((q) => q.key);
    expect(keys).toContain('errors.deliver:b:2026-12-21T10:00:30.000Z');
  });

  it('S2: the daily sweep queues a delivery for a row left pending past its time', async () => {
    build();
    await alertAt(T0, 'GET /a');
    h.state.queue.length = 0; // its jobs were lost
    h.state.keys.clear();
    h.state.clock = new Date(T0.getTime() + 2 * DAY);
    await delivery.sweep(store).job.run(undefined, ctx());
    expect(h.state.queue.map((q) => q.key)).toEqual([expect.stringMatching(/^errors\.deliver:s:/)]);
    await runUntil(new Date(T0.getTime() + 2 * DAY));
    expect(h.state.sent).toHaveLength(1);
  });

  it('S2: a second sweep the same day queues again for a row stranded after the first ran', async () => {
    build();
    await alertAt(T0, 'GET /a');
    h.state.queue.length = 0; // its jobs were lost
    h.state.keys.clear();
    h.state.clock = new Date(T0.getTime() + 2 * DAY);
    await delivery.sweep(store).job.run(undefined, ctx());
    await runUntil(new Date(T0.getTime() + 2 * DAY));
    expect(h.state.sent).toHaveLength(1);
    // a later alert whose jobs are lost too; the first sweep's key is still held
    await alertAt(new Date(T0.getTime() + 2 * DAY + 60 * 60_000), 'GET /b');
    h.state.queue = h.state.queue.filter((q) => q.ran);
    h.state.clock = new Date(T0.getTime() + 2 * DAY + 2 * 60 * 60_000);
    await delivery.sweep(store).job.run(undefined, ctx());
    expect(h.state.queue.filter((q) => !q.ran).map((q) => q.key)).toEqual([
      expect.stringMatching(/^errors\.deliver:s:/),
    ]);
    await runUntil(h.state.clock);
    expect(h.state.sent).toHaveLength(2);
  });

  it('S3: a failed read-back after the claim gives the rows back instead of leaving them sending', async () => {
    build();
    let fail = true;
    const flaky = {
      ...t.db,
      driver: t.db.driver,
      query: (sql: string, params?: unknown[]) => {
        if (fail && sql.includes('JOIN error_groups')) {
          fail = false;
          return Promise.reject(new Error('read-back failed'));
        }
        return t.db.query(sql, params as never);
      },
      execute: t.db.execute.bind(t.db),
      transaction: t.db.transaction.bind(t.db),
    } as typeof t.db;
    const broken = errorDelivery({
      db: flaky,
      app: 'a',
      sinks: [h.sink],
      quietHours: async () => null,
      link: () => null,
      enqueue: h.enqueue,
      now: () => h.state.clock,
    });
    await alertAt(T0);
    h.state.clock = new Date(T0.getTime() + MIN);
    await expect(broken.job.run(undefined, ctx())).rejects.toThrow('read-back failed');
    expect(await statuses()).toEqual(['pending']); // not `sending`, so not failed by the lease
    expect(h.state.sent).toHaveLength(0);
    await broken.job.run(undefined, ctx()); // the job's retry
    expect(h.state.sent).toHaveLength(1);
    expect(await statuses()).toEqual(['sent']);
    expect(Number((await rows())[0]?.attempts)).toBe(1);
  });

  it('S6: a run that starts while another batch is still sending counts it against the cap', async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((r) => {
      open = r;
    });
    let started: () => void = () => {};
    const sending = new Promise<void>((r) => {
      started = r;
    });
    const sentBatches: OutwardBatch[] = [];
    build({
      rules: { dailyMessageCap: 1, maxBatch: 1 },
      sink: {
        send: async (b) => {
          sentBatches.push(b);
          started();
          await gate;
          return 'sent';
        },
      },
    });
    await alertAt(T0, 'GET /a');
    await alertAt(new Date(T0.getTime() + 1000), 'GET /b');
    h.state.clock = new Date(T0.getTime() + MIN);
    const first = delivery.job.run(undefined, ctx());
    await sending; // batch one is claimed and its send is in flight
    await delivery.job.run(undefined, ctx()); // an overlapping run
    open();
    await first;
    expect(sentBatches).toHaveLength(1);
    expect(await statuses()).toEqual(['sent', 'pending']);
    expect(h.state.queue.some((q) => q.key?.startsWith('errors.deliver:d:'))).toBe(true);
  });

  it('S6: the follow-up for more due rows carries a dedupe key', async () => {
    build({ rules: { maxBatch: 1 } });
    await alertAt(T0, 'GET /a');
    await alertAt(new Date(T0.getTime() + 1000), 'GET /b');
    h.state.clock = new Date(T0.getTime() + MIN);
    await delivery.job.run(undefined, ctx());
    const follow = h.state.queue.filter((q) => q.key?.startsWith('errors.deliver:f:'));
    expect(follow).toHaveLength(1);
  });

  it('the sweep job is a daily schedule that runs the store sweep', async () => {
    build();
    const scheduled = delivery.sweep(store);
    expect(scheduled).toMatchObject({ name: 'errors.sweep', every: '1d' });
    await expect(scheduled.job.run(undefined, ctx())).resolves.toBeUndefined();
  });

  it('holds no timer of its own when idle', async () => {
    vi.useFakeTimers();
    build();
    await alertAt(T0);
    await delivery.job.run(undefined, ctx());
    expect(vi.getTimerCount()).toBe(0);
  });
});

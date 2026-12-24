import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDbClient } from '../db/index.ts';
import { migrate } from '../db/migrate.ts';
import type { DbClient, SqlParam } from '../db/types.ts';
import { PLATFORM_MIGRATIONS } from '../platform/index.ts';
import { createJobsService, defineJob, type JobsOptions, JobsServiceError } from './service.ts';

/* The queue's new surface (docs/SERVER-PLATFORM.md J2): the stop/start generation fix,
   `prefix:*` handlers, `start(kinds)` and `idleAfterMs`. The core (claim, retry, backoff,
   schedules) is proven through the template's own jobs.test.ts, which runs on this code. */
const T0 = new Date('2026-12-16T10:00:00.000Z');

let db: DbClient;
let polls: number;
let gate: Promise<void> | undefined;
/** How many of the next "what is due" reads find nothing, as before another transaction commits. */
let blind: number;

/** The db with the queue's "what is due" read counted, and optionally held open on `gate`. */
function counting(real: DbClient): DbClient {
  return new Proxy(real, {
    get(target, prop, receiver) {
      if (prop !== 'query') return Reflect.get(target, prop, receiver);
      return async (sql: string, params?: unknown[]) => {
        if (sql.includes("FROM jobs WHERE status = 'queued'")) {
          polls += 1;
          if (gate) await gate;
          if (blind > 0) {
            blind -= 1;
            return [];
          }
        }
        return (target.query as (s: string, p?: unknown[]) => Promise<unknown>)(sql, params);
      };
    },
  });
}

const make = (over: JobsOptions = {}, wrap = false) =>
  createJobsService(wrap ? counting(db) : db, { random: () => 0.5, ...over });
const noop = (kind: string) =>
  defineJob<undefined>({ kind, parse: () => undefined, run: async () => undefined });
const enqueue = (jobs: ReturnType<typeof make>, kind: string) =>
  db.transaction((tx) => jobs.enqueue(tx, kind, {}));
const statusOf = async (kind: string) =>
  (await db.query<{ status: string }>('SELECT status FROM jobs WHERE kind = ?', [kind]))[0]?.status;

beforeEach(async () => {
  db = await createDbClient('sqlite::memory:');
  await migrate(db, [{ namespace: 'platform', migrations: PLATFORM_MIGRATIONS }]);
  polls = 0;
  gate = undefined;
  blind = 0;
});
afterEach(async () => {
  vi.useRealTimers();
  await db.close();
});

describe('stop() then start() with a poll in flight', () => {
  it('leaves one poll loop, not two', async () => {
    vi.useFakeTimers({ now: T0 });
    const jobs = make({ pollMs: 1_000 }, true);
    jobs.start();
    await vi.advanceTimersByTimeAsync(0);
    // Hold the next poll open inside the database read.
    let release = (): void => undefined;
    gate = new Promise<void>((r) => {
      release = r;
    });
    await vi.advanceTimersByTimeAsync(1_000);
    const inFlight = polls;
    await jobs.stop(0);
    jobs.start();
    gate = undefined;
    release();
    await vi.advanceTimersByTimeAsync(0);
    // From here on one loop polls once per interval. With two loops it would poll twice.
    const before = polls;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(polls - before).toBeLessThanOrEqual(5);
    expect(polls - before).toBeGreaterThanOrEqual(4);
    expect(inFlight).toBeGreaterThan(0);
    await jobs.stop(0);
  });
});

describe('prefix:* handlers', () => {
  it('runs every kind under the prefix, an exact handler first, and refuses a bad pattern', async () => {
    const seen: string[] = [];
    const jobs = make({ now: () => T0 });
    jobs.register(
      defineJob<undefined>({
        kind: 'mail:*',
        parse: () => undefined,
        run: async (_p, ctx) => void seen.push(`prefix ${ctx.kind}`),
      }),
    );
    jobs.register(
      defineJob<undefined>({
        kind: 'mail:special',
        parse: () => undefined,
        run: async (_p, ctx) => void seen.push(`exact ${ctx.kind}`),
      }),
    );
    for (const kind of ['mail:welcome', 'mail:special', 'mailer:other']) await enqueue(jobs, kind);
    await jobs.tick();
    await jobs.idle();
    expect(seen.sort()).toEqual(['exact mail:special', 'prefix mail:welcome']);
    // `mailer:other` has no handler: the prefix is `mail:`, not `mail`.
    expect(await statusOf('mailer:other')).toBe('failed');
    expect(() => jobs.register(noop('mail:*'))).toThrow(/already registered/);
    for (const bad of ['*', 'a*b:*', 'mail*', ':*', 'a:*:b'])
      expect(() => jobs.register(noop(bad))).toThrow(/not a valid kind/);
  });

  it('the longer prefix wins', async () => {
    const seen: string[] = [];
    const jobs = make({ now: () => T0 });
    for (const kind of ['a:*', 'a:b:*'])
      jobs.register(
        defineJob<undefined>({
          kind,
          parse: () => undefined,
          run: async () => void seen.push(kind),
        }),
      );
    await enqueue(jobs, 'a:b:c');
    await enqueue(jobs, 'a:x');
    await jobs.tick();
    await jobs.idle();
    expect(seen.sort()).toEqual(['a:*', 'a:b:*']);
  });
});

describe('start(kinds)', () => {
  it('runs only the named kinds and prefixes and leaves the rest queued', async () => {
    const ran: string[] = [];
    const jobs = make({ now: () => T0, pollMs: 60_000 });
    for (const kind of ['email', 'report:*', 'other'])
      jobs.register(
        defineJob<undefined>({
          kind,
          parse: () => undefined,
          run: async (_p, ctx) => void ran.push(ctx.kind),
        }),
      );
    for (const kind of ['email', 'report:daily', 'other']) await enqueue(jobs, kind);
    jobs.start(['email', 'report:*']);
    await vi.waitFor(() => expect(ran).toHaveLength(2));
    await jobs.idle();
    expect(ran.sort()).toEqual(['email', 'report:daily']);
    expect(await statusOf('other')).toBe('queued');
    await jobs.stop(0);
    // A process without a list takes the rest.
    const all = make({ now: () => T0, pollMs: 60_000 });
    all.register(noop('other'));
    await all.tick();
    await all.idle();
    expect(await statusOf('other')).toBe('succeeded');
  });

  it('enqueues only the schedules for kinds it runs', async () => {
    const jobs = make({ now: () => T0, pollMs: 60_000 });
    jobs.schedule({ name: 'mine', every: '1h', job: noop('mine') });
    jobs.schedule({ name: 'theirs', every: '1h', job: noop('theirs') });
    jobs.register(noop('mine'));
    jobs.register(noop('theirs'));
    jobs.start(['mine']);
    await vi.waitFor(async () => expect(await statusOf('mine')).toBeDefined());
    await jobs.stop(0);
    expect(await statusOf('theirs')).toBeUndefined();
  });
});

describe('idleAfterMs', () => {
  it('stops polling when idle and starts again on an enqueue or activity()', async () => {
    vi.useFakeTimers({ now: T0 });
    const jobs = make({ pollMs: 1_000, idleAfterMs: 5_000 }, true);
    jobs.register(noop('ping'));
    jobs.start();
    await vi.advanceTimersByTimeAsync(20_000);
    const afterIdle = polls;
    expect(afterIdle).toBeGreaterThan(2);
    expect(afterIdle).toBeLessThan(10);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(polls).toBe(afterIdle); // asleep: no database reads at all

    jobs.activity();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(polls).toBeGreaterThan(afterIdle);

    await vi.advanceTimersByTimeAsync(20_000); // idle again
    const second = polls;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(polls).toBe(second);

    await enqueue(jobs, 'ping'); // an enqueue wakes it and the job runs
    await vi.advanceTimersByTimeAsync(2_000);
    await jobs.idle();
    expect(await statusOf('ping')).toBe('succeeded');
    await jobs.stop(0);
  });

  it('activity() reads nothing from the database while polling is running', async () => {
    vi.useFakeTimers({ now: T0 });
    const jobs = make({ pollMs: 60_000, idleAfterMs: 120_000, wakeDelayMs: 5 }, true);
    jobs.start();
    await vi.advanceTimersByTimeAsync(1_000);
    const before = polls;
    for (let i = 0; i < 20; i++) {
      jobs.activity(); // a request
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(polls).toBe(before);
    await jobs.stop(0);
  });

  it('does not strand a retry or a later job: idle wakes itself when the next one is due', async () => {
    vi.useFakeTimers({ now: T0 });
    const jobs = make({ pollMs: 1_000, idleAfterMs: 2_000 }, true);
    let calls = 0;
    jobs.register(
      defineJob<undefined>({
        kind: 'flaky',
        parse: () => undefined,
        run: async () => {
          calls += 1;
          if (calls === 1) throw new Error('first try fails');
        },
      }),
    );
    jobs.register(noop('later'));
    jobs.start();
    await enqueue(jobs, 'flaky');
    await db.transaction((tx) =>
      jobs.enqueue(tx, 'later', {}, { runAt: new Date(T0.getTime() + 120_000) }),
    );
    // the retry is due seconds later, after idleAfterMs: polling must not sleep through it
    await vi.advanceTimersByTimeAsync(60_000);
    await jobs.idle();
    expect(await statusOf('flaky')).toBe('succeeded');
    expect(calls).toBe(2);
    // the runAt job is two minutes out: polling may pause, but wakes for it
    await vi.advanceTimersByTimeAsync(70_000);
    await jobs.idle();
    expect(await statusOf('later')).toBe('succeeded');
    await jobs.stop(0);
  });

  it('a far-off job does not hold back one enqueued after polling paused', async () => {
    vi.useFakeTimers({ now: T0 });
    const jobs = make({ idleAfterMs: 20_000 }, true);
    jobs.register(noop('far'));
    jobs.register(noop('now'));
    jobs.start();
    await db.transaction((tx) =>
      jobs.enqueue(tx, 'far', {}, { runAt: new Date(T0.getTime() + 3_600_000) }),
    );
    await vi.advanceTimersByTimeAsync(60_000); // paused, with a timer for the far job
    const asleep = polls;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(polls).toBe(asleep);
    await enqueue(jobs, 'now');
    await vi.advanceTimersByTimeAsync(100);
    await jobs.idle();
    expect(await statusOf('now')).toBe('succeeded');
    await vi.advanceTimersByTimeAsync(3_500_000); // and the far one still runs at its time
    await jobs.idle();
    expect(await statusOf('far')).toBe('succeeded');
    await jobs.stop(0);
  });

  it('does not pause over something that happened while it was reading the next due job', async () => {
    vi.useFakeTimers({ now: T0 });
    const real = db;
    let release: (() => void) | undefined;
    let hold = true;
    const slow = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop !== 'query') return Reflect.get(target, prop, receiver);
        return async (sql: string, params?: unknown[]) => {
          const rows = await target.query(sql, params as SqlParam[]);
          if (hold && sql.startsWith('SELECT run_at FROM jobs')) {
            hold = false;
            await new Promise<void>((r) => {
              release = r;
            });
          }
          return rows;
        };
      },
    });
    const jobs = createJobsService(slow, { random: () => 0.5, idleAfterMs: 20_000 });
    jobs.register(noop('now'));
    jobs.start();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(release).toBeDefined();
    jobs.activity();
    release?.();
    await db.execute(
      `INSERT INTO jobs (id, kind, payload, status, attempts, max_attempts, run_at, created_at, updated_at)
       VALUES ('j', 'now', '{}', 'queued', 0, 5, ?, ?, ?)`,
      [new Date(), new Date(), new Date()],
    );
    await vi.advanceTimersByTimeAsync(11_000); // still polling, so another process's job is found
    await jobs.idle();
    expect(await statusOf('now')).toBe('succeeded');
    await jobs.stop(0);
  });

  it('keeps polling while a job is running, however long', async () => {
    vi.useFakeTimers({ now: T0 });
    const jobs = make(
      { pollMs: 1_000, idleAfterMs: 2_000, concurrency: 2, leaseMs: 900_000 },
      true,
    );
    let release = (): void => undefined;
    jobs.register(
      defineJob<undefined>({
        kind: 'slow',
        parse: () => undefined,
        timeoutMs: 600_000,
        run: () =>
          new Promise<void>((r) => {
            release = r;
          }),
      }),
    );
    await enqueue(jobs, 'slow');
    jobs.start();
    await vi.advanceTimersByTimeAsync(30_000);
    const during = polls;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(polls).toBeGreaterThan(during);
    release();
    await jobs.stop();
  });

  it('never idles without the option', async () => {
    vi.useFakeTimers({ now: T0 });
    const jobs = make({ pollMs: 1_000 }, true);
    jobs.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(polls).toBeGreaterThanOrEqual(59);
    await jobs.stop(0);
  });
});

describe('an enqueue whose transaction commits late', () => {
  it('is found by a second look, long before the next poll', async () => {
    vi.useFakeTimers({ now: T0 });
    const jobs = make({}, true);
    jobs.register(noop('late'));
    jobs.start();
    await vi.advanceTimersByTimeAsync(500);
    blind = 1; // the pass right after the enqueue cannot see the row yet
    await enqueue(jobs, 'late');
    await vi.advanceTimersByTimeAsync(100);
    expect(await statusOf('late')).toBe('queued');
    await vi.advanceTimersByTimeAsync(1_100);
    await jobs.idle();
    expect(await statusOf('late')).toBe('succeeded');
    await jobs.stop(0);
  });
});

describe('list and retry errors', () => {
  it('throw JobsServiceError, or what createError builds', async () => {
    const jobs = make();
    await expect(jobs.list({ status: 'nope' })).rejects.toBeInstanceOf(JobsServiceError);
    await expect(jobs.retry('missing', { id: 'u', name: 'U' }, '::1')).rejects.toMatchObject({
      kind: 'not_found',
      code: 'job_not_found',
    });
    const custom = make({
      createError: (kind, code) => Object.assign(new Error('x'), { kind, code, custom: true }),
    });
    await expect(custom.list({ page: 0 })).rejects.toMatchObject({
      custom: true,
      code: 'invalid_page',
    });
  });
});

describe('a timed-out handler that ignores its signal', () => {
  it('is not run a second time while the first run is still going', async () => {
    vi.useFakeTimers({ now: T0 });
    const jobs = make({ pollMs: 1_000, leaseMs: 120_000, timeoutMs: 10_000 });
    let running = 0;
    let maxRunning = 0;
    let calls = 0;
    jobs.register(
      defineJob<undefined>({
        kind: 'stubborn',
        parse: () => undefined,
        run: async () => {
          calls += 1;
          const first = calls === 1;
          running += 1;
          maxRunning = Math.max(maxRunning, running);
          // the first run takes 25 s and never looks at ctx.signal
          if (first) await new Promise<void>((r) => setTimeout(r, 25_000));
          running -= 1;
        },
      }),
    );
    await enqueue(jobs, 'stubborn');
    jobs.start();
    await vi.advanceTimersByTimeAsync(60_000);
    await jobs.idle();
    expect(maxRunning).toBe(1);
    expect(await statusOf('stubborn')).toBe('succeeded');
    await jobs.stop(0);
  });

  it('stays running under its lease until it settles, then retries', async () => {
    vi.useFakeTimers({ now: T0 });
    const jobs = make({ pollMs: 1_000, leaseMs: 60_000, timeoutMs: 10_000 });
    let calls = 0;
    jobs.register(
      defineJob<undefined>({
        kind: 'hung',
        parse: () => undefined,
        run: async (_p, ctx) => {
          calls += 1;
          // rejects on abort, but only after 5 s of "cleaning up"
          if (calls === 1)
            await new Promise<void>((_r, reject) =>
              ctx.signal.addEventListener('abort', () =>
                setTimeout(() => reject(new Error('x')), 5_000),
              ),
            );
        },
      }),
    );
    await enqueue(jobs, 'hung');
    jobs.start();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(await statusOf('hung')).toBe('running'); // still within its lease, not claimable
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await jobs.idle();
    expect(calls).toBe(2);
    expect(await statusOf('hung')).toBe('succeeded');
    await jobs.stop(0);
  });
});

describe('timeoutMs against leaseMs', () => {
  const job = (kind: string, timeoutMs?: number) =>
    defineJob<undefined>({
      kind,
      parse: () => undefined,
      run: async () => undefined,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });

  it('refuses a definition whose timeout is not below the lease, naming the kind', () => {
    const jobs = make({ leaseMs: 60_000, timeoutMs: 10_000 });
    expect(() => jobs.register(job('equal', 60_000))).toThrow(/"equal".*timeoutMs.*leaseMs/s);
    expect(() => jobs.register(job('over', 90_000))).toThrow(/"over"/);
    expect(() => jobs.register(job('ok', 59_999))).not.toThrow();
    expect(() =>
      jobs.schedule({ name: 'nightly', every: '1h', job: job('sched', 60_000) }),
    ).toThrow(/"sched"/);
  });

  it('refuses a default timeout that is not below the lease', () => {
    expect(() => make({ leaseMs: 60_000, timeoutMs: 60_000 })).toThrow(/timeoutMs.*leaseMs/s);
    expect(() => make({ leaseMs: 30_000 })).toThrow(/timeoutMs.*leaseMs/s); // default 60 s
    expect(() => make({ leaseMs: 120_000 })).not.toThrow();
  });

  it('checks a prefix handler against the lease too', () => {
    const jobs = make({ leaseMs: 60_000, timeoutMs: 10_000 });
    expect(() => jobs.register(job('mail:*', 60_000))).toThrow(/"mail:\*"/);
  });
});

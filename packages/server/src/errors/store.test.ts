import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openTestDb, type TestDb } from '../db/test-databases.ts';
import { createLogger } from '../log/logger.ts';
import { ERROR_MIGRATIONS } from './migrations.ts';
import { createErrorStore, type ErrorStore } from './store.ts';

/* The capture queue (SQLite, fake timers): throttled per fingerprint, no timer while idle. */

const boom = (): Error => {
  const e = new Error('boom');
  e.stack = 'Error: boom\n    at load (/srv/app/server/things.ts:3:3)';
  return e;
};
const input = { source: 'http', location: 'GET /api/things/:id' } as const;

describe('error store capture queue', () => {
  let t: TestDb;
  let lines: string[];
  let store: ErrorStore;

  beforeEach(async () => {
    t = await openTestDb(
      { driver: 'sqlite', url: undefined, available: true },
      { migrations: [{ namespace: 'errors', migrations: ERROR_MIGRATIONS }] },
    );
    lines = [];
    store = createErrorStore({
      db: t.db,
      root: '/srv/app',
      rules: { maxOpenGroups: 5000 }, // the ceiling has its own test; this one is the queue's
      log: createLogger({ write: (l) => lines.push(l) }),
    });
    vi.useFakeTimers();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await t.close();
  });

  const count = async () => (await store.list())[0]?.count ?? 0;

  it('holds no timer while nothing is queued', async () => {
    expect(vi.getTimerCount()).toBe(0);
    await store.drain();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('writes the first at once, batches the rest, and leaves no timer after the burst', async () => {
    store.capture({ ...input, error: boom() });
    await vi.advanceTimersByTimeAsync(0);
    expect(await count()).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    for (let i = 0; i < 49; i += 1) store.capture({ ...input, error: boom() });
    expect(await count()).toBe(1); // throttled: one write a second
    await vi.advanceTimersByTimeAsync(1000);
    expect(await count()).toBe(50);
    await vi.advanceTimersByTimeAsync(1000); // a quiet second removes the entry
    expect(vi.getTimerCount()).toBe(0);
    store.capture({ ...input, error: boom() }); // a new second writes at once again
    await vi.advanceTimersByTimeAsync(0);
    expect(await count()).toBe(51);
  });

  it('drain writes what is pending, clears the timer and resolves', async () => {
    store.capture({ ...input, error: boom() });
    store.capture({ ...input, error: boom() });
    store.capture({ ...input, error: boom() });
    await store.drain();
    expect(await count()).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never throws: a bad input, and a write that fails is logged', async () => {
    expect(() => store.capture(undefined as never)).not.toThrow();
    expect(() => store.capture({ ...input, error: boom(), spans: null as never })).not.toThrow();
    await store.drain();
    await t.db.close();
    store.capture({ ...input, location: 'POST /x', error: boom() });
    await store.drain();
    const failed = lines.map((l) => JSON.parse(l)).filter((l) => l.msg === 'errors.capture_failed');
    expect(failed.length).toBeGreaterThan(0);
    t = await openTestDb({ driver: 'sqlite', url: undefined, available: true }); // for afterEach
  });

  it('runs a record again when the database ends it as a deadlock victim', async () => {
    vi.useRealTimers();
    let thrown = 0;
    const flaky = {
      ...t.db,
      driver: t.db.driver,
      query: t.db.query.bind(t.db),
      execute: t.db.execute.bind(t.db),
      transaction: <T>(fn: Parameters<typeof t.db.transaction>[0]) => {
        if (thrown++ === 0)
          return Promise.reject(Object.assign(new Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' }));
        return t.db.transaction(fn) as Promise<T>;
      },
    } as typeof t.db;
    const again = createErrorStore({ db: flaky, root: '/srv/app' });
    expect((await again.record({ ...input, error: boom() })).alert).toBe('new');
    expect(thrown).toBe(2);
  });

  it('keeps at most 1000 fingerprints and logs what it dropped', async () => {
    for (let i = 0; i < 1005; i += 1)
      store.capture({ ...input, location: `GET /r/${i}`, error: boom() });
    await store.drain(20_000);
    expect((await store.list({ limit: 200 })).length).toBe(200);
    const dropped = lines.map((l) => JSON.parse(l)).filter((l) => l.msg === 'errors.dropped');
    expect(dropped).toHaveLength(1);
    const [rows] = await t.db.query('SELECT COUNT(*) AS c FROM error_groups');
    expect(Number(rows?.c)).toBe(1000);
  });
});

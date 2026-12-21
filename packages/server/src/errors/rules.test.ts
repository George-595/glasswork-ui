import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openTestDb, type TestDb } from '../db/test-databases.ts';
import { ERROR_MIGRATIONS } from './migrations.ts';
import { createErrorStore, type ErrorStore } from './store.ts';
import type { ErrorAlert } from './types.ts';

/* The alert rules on a memory clock (SQLite): new, regressed, rising, the 4 h repeat, muted. */

const HOUR = 3_600_000;
const T0 = new Date('2026-12-21T10:00:00.000Z');
const boom = (): Error => {
  const e = new Error('boom 1234');
  e.stack = 'Error: boom 1234\n    at load (/srv/app/server/things.ts:3:3)';
  return e;
};
const input = { source: 'http', location: 'GET /api/things/:id' } as const;

describe('error alert rules', () => {
  let t: TestDb;
  let clock: Date;
  let store: ErrorStore;
  let alerts: ErrorAlert[];
  const step = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
  };
  const seen = async () => (await store.record({ ...input, error: boom() })).alert;

  beforeEach(async () => {
    t = await openTestDb(
      { driver: 'sqlite', url: undefined, available: true },
      { migrations: [{ namespace: 'errors', migrations: ERROR_MIGRATIONS }] },
    );
    clock = T0;
    alerts = [];
    store = createErrorStore({
      db: t.db,
      now: () => clock,
      root: '/srv/app',
      release: 'abc123',
      onAlert: async (_tx, a) => {
        alerts.push(a);
      },
    });
  });
  afterEach(() => t.close());

  const fingerprint = async () => (await store.list())[0]?.fingerprint ?? '';

  it('alerts on new, then not on a repeat', async () => {
    expect(await seen()).toBe('new');
    step(1000);
    expect(await seen()).toBeNull();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      reason: 'new',
      count: 1,
      release: 'abc123',
      location: 'GET /api/things/:id',
    });
    expect(alerts[0]?.fingerprint).toMatch(/^[0-9a-f]{32}$/);
  });

  it('resolved then seen again is regressed, once per repeat window', async () => {
    await seen();
    const fp = await fingerprint();
    expect(await store.setStatus(fp, 'open', 'resolved')).toBe(true);
    step(10_000);
    expect(await seen()).toBeNull(); // inside the 4 h repeat of the "new" alert
    expect((await store.get(fp))?.status).toBe('open');
    expect(await store.setStatus(fp, 'open', 'resolved')).toBe(true);
    step(5 * HOUR);
    expect(await seen()).toBe('regressed');
    expect((await store.get(fp))?.status).toBe('open');
  });

  it('20 in an hour is rising once, a 21st is not, and again after 4 h while still rising', async () => {
    await seen(); // new
    step(5 * HOUR); // the new alert's repeat has passed; a fresh window starts at the next sighting
    const got: (string | null)[] = [];
    for (let i = 0; i < 19; i += 1) {
      step(1000);
      got.push(await seen());
    }
    // sighting 1 of the new window resets it to 1; the 20th inside the hour is the 19th here + 1
    expect(got.filter((g) => g === 'rising')).toHaveLength(0);
    step(1000);
    expect(await seen()).toBe('rising');
    step(1000);
    expect(await seen()).toBeNull();
    step(5 * HOUR);
    for (let i = 0; i < 19; i += 1) {
      step(1000);
      await seen();
    }
    step(1000);
    expect(await seen()).toBe('rising');
    expect(alerts.map((a) => a.reason)).toEqual(['new', 'rising', 'rising']);
  });

  it('a muted group never alerts, even when regressed or rising', async () => {
    await seen();
    const fp = await fingerprint();
    await store.setStatus(fp, 'open', 'muted');
    step(5 * HOUR);
    for (let i = 0; i < 30; i += 1) expect(await seen()).toBeNull();
    expect(alerts).toHaveLength(1);
    expect((await store.get(fp))?.count).toBe(31);
  });

  it('an error thrown by onAlert rolls the record back', async () => {
    const failing = createErrorStore({
      db: t.db,
      now: () => clock,
      root: '/srv/app',
      onAlert: async () => {
        throw new Error('notify failed');
      },
    });
    await expect(failing.record({ ...input, error: boom() })).rejects.toThrow('notify failed');
    expect(await store.list()).toEqual([]);
  });
});

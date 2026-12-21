import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbClient } from '../db/index.ts';
import { openTestDb, TEST_TARGETS, type TestDb } from '../db/test-databases.ts';
import type { DbClient } from '../db/types.ts';
import { ERROR_MIGRATIONS } from './migrations.ts';
import { insertIgnoreSql } from './sql.ts';
import { createErrorStore, type ErrorStore } from './store.ts';
import { type ErrorAlert, OVERFLOW_FINGERPRINT, type SampleSpan } from './types.ts';

/* The error store on every database the environment provides: SQLite always, Postgres and MySQL
   when TEST_POSTGRES_URL / TEST_MYSQL_URL are set. Connections are opened with the drivers'
   DEFAULT flags: on MySQL that is CLIENT_FOUND_ROWS, where an `ON DUPLICATE KEY UPDATE k = k`
   would report a repeat as an insert. */

const SETS = [{ namespace: 'errors', migrations: ERROR_MIGRATIONS }];
const T0 = new Date('2026-12-21T10:00:00.000Z');
const HOUR = 3_600_000;
const boom = (message = 'boom'): Error => {
  const e = new Error(message);
  e.stack = `Error: ${message}\n    at load (/srv/app/server/things.ts:3:3)`;
  return e;
};
const input = { source: 'http', location: 'GET /api/things/:id' } as const;
const span = (i: number): SampleSpan => ({
  traceId: 'a'.repeat(32),
  spanId: i.toString(16).padStart(16, '0'),
  parentSpanId: null,
  name: 'GET /api/things/:id',
  kind: 'server',
  startTime: 1,
  endTime: 2,
  status: 'error',
  attributes: { 'http.route': '/api/things/:id', 'http.response.status_code': 500, ok: false },
});

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`error store on ${target.driver}`, () => {
    let t: TestDb;
    let clock = T0;
    let alerts: ErrorAlert[] = [];
    const make = (db: DbClient = t.db): ErrorStore =>
      createErrorStore({
        db,
        now: () => clock,
        root: '/srv/app',
        release: 'rel-1',
        onAlert: async (_tx, a) => {
          alerts.push(a);
        },
      });
    let store: ErrorStore;

    beforeAll(async () => {
      t = await openTestDb(target, { migrations: SETS });
      store = make();
    });
    afterAll(() => t.close());

    const reset = async () => {
      await t.db.execute('DELETE FROM error_alerts');
      await t.db.execute('DELETE FROM error_groups');
      clock = T0;
      alerts = [];
    };

    it('insertIgnoreSql reports 0 rows for a duplicate on every driver', async () => {
      await reset();
      const cols = [
        'fingerprint',
        'fingerprint_version',
        'source',
        'location',
        'error_type',
        'frames',
        'status',
        'seen_count',
        'window_count',
        'window_start_at',
        'first_seen_at',
        'last_seen_at',
        'status_changed_at',
        'updated_at',
      ];
      const row = [
        'f'.repeat(32),
        1,
        'http',
        'GET /x',
        'Error',
        '[]',
        'open',
        1,
        1,
        T0,
        T0,
        T0,
        T0,
        T0,
      ];
      const sql = insertIgnoreSql(t.db.driver, 'error_groups', cols);
      expect((await t.db.execute(sql, row)).rowsAffected).toBe(1);
      expect((await t.db.execute(sql, row)).rowsAffected).toBe(0);
    });

    it('records a new group, then a repeat that is never new (the FOUND_ROWS case)', async () => {
      await reset();
      expect(await store.record({ ...input, error: boom() })).toMatchObject({ alert: 'new' });
      clock = new Date(T0.getTime() + 1000);
      const again = await store.record({ ...input, error: boom('other words') });
      expect(again.alert).toBeNull();
      const [g] = await store.list();
      expect(g?.count).toBe(2);
      expect(alerts).toHaveLength(1);
      const [n] = await t.db.query('SELECT COUNT(*) AS c FROM error_alerts');
      expect(Number(n?.c)).toBe(1);
    });

    it('stores the sample, release, trace and span ids and reads them back', async () => {
      await reset();
      await store.record({
        ...input,
        error: boom(),
        traceId: 'b'.repeat(32),
        spanId: 'c'.repeat(16),
        requestId: 'req-12345678',
        spans: [span(1), span(2)],
      });
      clock = new Date(T0.getTime() + 5000);
      await store.record({
        ...input,
        error: boom(),
        traceId: 'd'.repeat(32),
        spanId: 'e'.repeat(16),
        requestId: 'req-87654321',
        spans: [span(3)],
      });
      const [g] = await store.list();
      const d = await store.get(g?.fingerprint ?? '');
      expect(d).toMatchObject({
        status: 'open',
        count: 2,
        fingerprintVersion: 1,
        source: 'http',
        errorType: 'Error',
        frames: ['load@server/things.ts'],
        firstRelease: 'rel-1',
        lastRelease: 'rel-1',
        lastTraceId: 'd'.repeat(32),
        lastSpanId: 'e'.repeat(16),
        lastRequestId: 'req-87654321',
        firstSeenAt: T0.toISOString(),
        lastSeenAt: clock.toISOString(),
      });
      expect(d?.sample).toHaveLength(1);
      expect(d?.sample[0]?.attributes).toEqual({
        'http.route': '/api/things/:id',
        'http.response.status_code': 500,
        ok: false,
      });
      expect(d?.alerts).toMatchObject([{ reason: 'new', status: 'pending', release: 'rel-1' }]);
      expect(JSON.stringify(d)).not.toContain('boom');
    });

    it('drops values that are not valid ids, and keeps the earlier sample when none is given', async () => {
      await reset();
      await store.record({ ...input, error: boom(), spans: [span(1)], traceId: 'not-a-trace' });
      await store.record({ ...input, error: boom(), requestId: 'has spaces and ada@example.test' });
      const [g] = await store.list();
      const d = await store.get(g?.fingerprint ?? '');
      expect(d?.lastTraceId).toBeNull();
      expect(d?.lastRequestId).toBeNull();
      expect(d?.sample).toHaveLength(1);
    });

    it('a window older than the hour resets to 1 (the SET order)', async () => {
      await reset();
      await store.record({ ...input, error: boom() });
      for (let i = 0; i < 4; i += 1) await store.record({ ...input, error: boom() });
      const fp = (await store.list())[0]?.fingerprint ?? '';
      const windowOf = async () =>
        (
          await t.db.query(
            'SELECT window_count AS w, window_start_at AS s FROM error_groups WHERE fingerprint = ?',
            [fp],
          )
        )[0];
      expect(Number((await windowOf())?.w)).toBe(5);
      clock = new Date(T0.getTime() + 2 * HOUR);
      await store.record({ ...input, error: boom() });
      const after = await windowOf();
      expect(Number(after?.w)).toBe(1);
      expect(String(after?.s)).toContain(clock.toISOString().slice(0, 19));
    });

    it('rising fires on the 20th in a window on every driver', async () => {
      await reset();
      await store.record({ ...input, error: boom() });
      clock = new Date(T0.getTime() + 5 * HOUR);
      const got: (string | null)[] = [];
      for (let i = 0; i < 20; i += 1)
        got.push((await store.record({ ...input, error: boom() })).alert);
      expect(got.slice(0, 19).every((g) => g === null)).toBe(true);
      expect(got[19]).toBe('rising');
    });

    it('setStatus with a stale from returns false and changes nothing', async () => {
      await reset();
      await store.record({ ...input, error: boom() });
      const fp = (await store.list())[0]?.fingerprint ?? '';
      expect(await store.setStatus(fp, 'resolved', 'open')).toBe(false);
      expect(await store.setStatus(fp, 'open', 'resolved')).toBe(true);
      expect(await store.setStatus(fp, 'open', 'muted')).toBe(false);
      expect((await store.get(fp))?.status).toBe('resolved');
      expect(await store.setStatus('0'.repeat(32), 'open', 'muted')).toBe(false);
      expect((await store.list({ status: 'resolved' })).length).toBe(1);
      expect((await store.list({ status: 'open' })).length).toBe(0);
    });

    it('two connections recording one new fingerprint give exactly one new and a count of 2', async () => {
      await reset();
      const second = await createDbClient(t.url);
      try {
        const other = make(second);
        // sqlite :memory: clients are separate databases, so there it is one store twice in sequence
        const results =
          target.driver === 'sqlite'
            ? [
                await store.record({ ...input, error: boom() }),
                await store.record({ ...input, error: boom() }),
              ]
            : await Promise.all([
                store.record({ ...input, error: boom() }),
                other.record({ ...input, error: boom() }),
              ]);
        expect(results.filter((r) => r.alert === 'new')).toHaveLength(1);
        expect(results.filter((r) => r.alert === null)).toHaveLength(1);
        const [g] = await store.list();
        expect(g?.count).toBe(2);
        expect(alerts).toHaveLength(1);
      } finally {
        await second.close();
      }
    });

    it('a burst of concurrent records across two connections loses nothing', async () => {
      await reset();
      if (target.driver === 'sqlite') return; // one connection: nothing concurrent to prove
      const second = await createDbClient(t.url);
      try {
        const other = make(second);
        const stores = [store, other];
        const results = await Promise.all(
          Array.from({ length: 12 }, (_, i) => stores[i % 2]?.record({ ...input, error: boom() })),
        );
        expect(results.filter((r) => r?.alert === 'new')).toHaveLength(1);
        expect((await store.list())[0]?.count).toBe(12);
      } finally {
        await second.close();
      }
    });

    it('sweep deletes resolved or muted groups unseen for 30 days and old finished alerts', async () => {
      await reset();
      await store.record({ ...input, location: 'GET /a', error: boom() }); // resolved, old
      await store.record({ ...input, location: 'GET /b', error: boom() }); // open, old
      await store.record({ ...input, location: 'GET /c', error: boom() }); // muted, old
      for (const g of await store.list()) {
        if (g.location === 'GET /a') await store.setStatus(g.fingerprint, 'open', 'resolved');
        if (g.location === 'GET /c') await store.setStatus(g.fingerprint, 'open', 'muted');
      }
      const old = new Date(T0.getTime() - 31 * 86_400_000);
      await t.db.execute('UPDATE error_groups SET last_seen_at = ?', [old]);
      const open = (await store.list()).find((g) => g.location === 'GET /b');
      await t.db.execute(
        "UPDATE error_alerts SET status = 'sent', finished_at = ? WHERE fingerprint = ?",
        [old, open?.fingerprint ?? ''],
      );
      const swept = await store.sweep();
      expect(swept.groups).toBe(2);
      expect(swept.alerts).toBe(1);
      expect((await store.list()).map((g) => g.location)).toEqual(['GET /b']);
      const [left] = await t.db.query('SELECT COUNT(*) AS c FROM error_alerts');
      expect(Number(left?.c)).toBe(0);
    });

    it('past maxOpenGroups new errors are counted into one `other` group with one alert', async () => {
      await reset();
      const capped = createErrorStore({
        db: t.db,
        now: () => clock,
        root: '/srv/app',
        rules: { maxOpenGroups: 3 },
        onAlert: async (_tx, a) => {
          alerts.push(a);
        },
      });
      for (let i = 0; i < 3; i += 1) {
        expect(
          await capped.record({ ...input, location: `GET /r/${i}`, error: boom() }),
        ).toMatchObject({
          alert: 'new',
        });
      }
      expect(alerts).toHaveLength(3);
      // the 4th and every later distinct error: one overflow group, one alert in all
      const first = await capped.record({ ...input, location: 'GET /r/3', error: boom() });
      expect(first).toMatchObject({ fingerprint: OVERFLOW_FINGERPRINT, alert: 'new' });
      for (let i = 4; i < 12; i += 1) {
        clock = new Date(clock.getTime() + 1000);
        const r = await capped.record({ ...input, location: `GET /r/${i}`, error: boom() });
        expect(r).toEqual({ fingerprint: OVERFLOW_FINGERPRINT, alert: null });
      }
      expect(alerts).toHaveLength(4);
      const groups = await capped.list();
      expect(groups).toHaveLength(4);
      const other = await capped.get(OVERFLOW_FINGERPRINT);
      expect(other).toMatchObject({ location: 'other', errorType: 'Overflow', count: 9 });
      // an error that already has a group still counts in its own group
      await capped.record({ ...input, location: 'GET /r/0', error: boom() });
      expect((await capped.get(OVERFLOW_FINGERPRINT))?.count).toBe(9);
      // resolving a group frees a place
      const resolved = groups.find((g) => g.location === 'GET /r/1');
      await capped.setStatus(resolved?.fingerprint ?? '', 'open', 'resolved');
      expect(
        await capped.record({ ...input, location: 'GET /fresh', error: boom() }),
      ).toMatchObject({ alert: 'new' });
      expect((await capped.list()).some((g) => g.location === 'GET /fresh')).toBe(true);
    });

    it('setStatus to the status it already has changes nothing and says so', async () => {
      await reset();
      await store.record({ ...input, error: boom() });
      const [g] = await store.list();
      const at = g?.fingerprint ?? '';
      expect(await store.setStatus(at, 'open', 'open')).toBe(false);
      expect(await store.setStatus(at, 'open', 'resolved')).toBe(true);
      expect(await store.setStatus(at, 'resolved', 'resolved')).toBe(false);
    });

    it('paging by lastSeenAt and fingerprint loses no group seen at the same instant', async () => {
      await reset();
      for (let i = 0; i < 5; i += 1) {
        await store.record({ ...input, location: `GET /t/${i}`, error: boom() }); // same clock
      }
      const seen: string[] = [];
      let page = await store.list({ limit: 2 });
      for (;;) {
        seen.push(...page.map((g) => g.fingerprint));
        const last = page.at(-1);
        if (page.length < 2 || !last) break;
        page = await store.list({
          limit: 2,
          before: last.lastSeenAt,
          beforeFingerprint: last.fingerprint,
        });
      }
      expect(seen).toHaveLength(5);
      expect(new Set(seen).size).toBe(5);
      // the old cursor, `before` alone, skips the ties
      const first = await store.list({ limit: 2 });
      expect(await store.list({ limit: 2, before: first[1]?.lastSeenAt ?? '' })).toHaveLength(0);
    });
  });
}

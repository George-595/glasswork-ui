import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrate } from '../db/migrate.ts';
import { openTestDb, TEST_TARGETS, type TestDb } from '../db/test-databases.ts';
import type { DbClient } from '../db/types.ts';
import { PLATFORM_MIGRATIONS } from '../platform/migrations.ts';
import { databaseRateStore } from './database.ts';
import { LONGEST_WINDOW_MS } from './keys.ts';

/* The database store (docs/SERVER-PLATFORM.md, J7) on every driver the environment provides. */

const NOW = new Date('2026-12-16T10:00:00.000Z');
const MIN = 60_000;

const fail = () => Promise.reject(new Error('connection refused'));
/** A client whose every statement fails, as a dropped connection does. */
const downClient = (db: DbClient): DbClient => ({ ...db, query: fail, execute: fail }) as DbClient;

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`databaseRateStore (${target.driver})`, () => {
    let t: TestDb;
    beforeAll(async () => {
      t = await openTestDb(target, {});
      await migrate(t.db, [{ namespace: 'platform', migrations: PLATFORM_MIGRATIONS }]);
    });
    afterAll(async () => {
      await t.close();
    });
    beforeEach(async () => {
      await t.db.execute('DELETE FROM rate_limit_hits');
    });

    const store = (over: Partial<Parameters<typeof databaseRateStore>[0]> = {}) =>
      databaseRateStore({ db: t.db, now: () => NOW, ...over });
    const rows = () => t.db.query<{ bucket: string }>('SELECT bucket FROM rate_limit_hits');

    it('admits up to max in the window and refuses the next', async () => {
      const s = store();
      expect(await s.hit('login', 'a', 2, MIN)).not.toBeNull();
      expect(await s.hit('login', 'a', 2, MIN)).not.toBeNull();
      expect(await s.hit('login', 'a', 2, MIN)).toBeNull();
      expect(await s.hit('login', 'b', 2, MIN)).not.toBeNull(); // another key
      expect(await s.hit('token', 'a', 2, MIN)).not.toBeNull(); // another limit
    });

    it('a refused attempt keeps nothing: hammering cannot hold a bucket shut', async () => {
      const s = store();
      await s.hit('login', 'a', 1, MIN);
      for (let i = 0; i < 10; i++) expect(await s.hit('login', 'a', 1, MIN)).toBeNull();
      expect(await rows()).toHaveLength(1);
    });

    it('counts only the window: older rows do not', async () => {
      await store({ now: () => new Date(NOW.getTime() - 2 * MIN) }).hit('login', 'a', 1, MIN);
      expect(await store().hit('login', 'a', 1, MIN)).not.toBeNull();
    });

    it('a parallel burst never admits more than max, and keeps exactly the admitted rows', async () => {
      const s = store();
      for (const max of [1, 3, 7]) {
        await t.db.execute('DELETE FROM rate_limit_hits');
        const results = await Promise.all(
          Array.from({ length: 25 }, () => s.hit('burst', 'same', max, MIN)),
        );
        const admitted = results.filter((r) => r !== null).length;
        expect(admitted).toBeLessThanOrEqual(max);
        expect(await rows()).toHaveLength(admitted);
      }
    });

    it('a burst across several store instances (hosts) shares the one budget', async () => {
      const hosts = [store(), store(), store()];
      const results = await Promise.all(
        Array.from({ length: 30 }, (_, i) => hosts[i % 3]?.hit('burst', 'k', 4, MIN)),
      );
      expect(results.filter((r) => r !== null).length).toBeLessThanOrEqual(4);
    });

    it('undo takes an attempt back; clear empties the bucket', async () => {
      const s = store();
      const h = await s.hit('login', 'a', 1, MIN);
      expect(await s.hit('login', 'a', 1, MIN)).toBeNull();
      await h?.undo();
      expect(await rows()).toHaveLength(0);
      await s.hit('login', 'a', 1, MIN);
      await s.hit('login', 'b', 1, MIN);
      await s.clear('login', 'a');
      expect((await rows()).length).toBe(1);
      expect(await s.hit('login', 'a', 1, MIN)).not.toBeNull();
    });

    it('a hit survives the caller rolling back its transaction', async () => {
      const s = store();
      // counted before the transaction opens, as the auth flow does
      await s.hit('login', 'a', 5, MIN);
      await expect(
        t.db.transaction(async (tx) => {
          await tx.execute('SELECT 1');
          throw new Error('sign-in failed');
        }),
      ).rejects.toThrow('sign-in failed');
      expect(await rows()).toHaveLength(1);
    });

    it.skipIf(target.driver === 'sqlite')(
      'a hit made while the caller is inside a transaction survives its rollback',
      async () => {
        // SQLite has one connection, so a root-client write there would wait for the transaction
        const s = store();
        await expect(
          t.db.transaction(async () => {
            expect(await s.hit('login', 'a', 5, MIN)).not.toBeNull();
            throw new Error('rolled back');
          }),
        ).rejects.toThrow('rolled back');
        expect(await rows()).toHaveLength(1);
      },
    );

    it('stores the key hashed: no email or address in a row', async () => {
      const s = store();
      await s.hit('login.email', 'ada@example.test', 5, MIN);
      await s.hit('login.ip', '203.0.113.5', 5, MIN);
      const buckets = (await rows()).map((r) => r.bucket);
      expect(buckets).toHaveLength(2);
      for (const b of buckets) {
        expect(b).toMatch(/^login\.(email|ip)\.[0-9a-f]{40}$/);
        expect(b).not.toMatch(/ada|example|203|113/);
      }
    });

    it('sweep deletes rows older than 24 hours, and again deletes nothing', async () => {
      const old = new Date(NOW.getTime() - LONGEST_WINDOW_MS - MIN);
      await store({ now: () => old }).hit('a', 'k', 9, MIN);
      await store({ now: () => old }).hit('a', 'k2', 9, MIN);
      await store().hit('a', 'k', 9, MIN);
      const s = store();
      expect(await s.sweep(NOW)).toBe(2);
      expect(await s.sweep(NOW)).toBe(0);
      expect(await rows()).toHaveLength(1);
    });

    describe('when the database is down', () => {
      it('refuses by default (closed)', async () => {
        const warn = vi.fn<(msg: string, fields?: Record<string, unknown>) => void>();
        const s = databaseRateStore({ db: downClient(t.db), now: () => NOW, log: { warn } });
        expect(await s.hit('login', 'a', 5, MIN)).toBeNull();
        expect(warn).toHaveBeenCalledWith(
          'rate_limit.unavailable',
          expect.objectContaining({ name: 'login', failOpen: false }),
        );
      });

      it('lets a failOpen name through and logs it, and still refuses the others', async () => {
        const warn = vi.fn<(msg: string, fields?: Record<string, unknown>) => void>();
        const s = databaseRateStore({
          db: downClient(t.db),
          failOpen: ['upload'],
          now: () => NOW,
          log: { warn },
        });
        const hit = await s.hit('upload', 'a', 5, MIN);
        expect(hit).not.toBeNull();
        await expect(hit?.undo()).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalledWith(
          'rate_limit.unavailable',
          expect.objectContaining({ name: 'upload', failOpen: true }),
        );
        expect(await s.hit('login', 'a', 5, MIN)).toBeNull();
        const logged = JSON.stringify(warn.mock.calls);
        expect(logged).not.toContain('"a"'); // the key is never logged
      });
    });
  });
}

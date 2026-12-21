import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDbClient } from '../db/index.ts';
import { openTestDb, TEST_TARGETS, type TestDb } from '../db/test-databases.ts';
import type { DbClient, DbExecutor } from '../db/types.ts';
import type { EnqueueOptions, JobContext } from '../jobs/service.ts';
import { errorDelivery } from './delivery.ts';
import { ERROR_MIGRATIONS } from './migrations.ts';
import { createErrorStore } from './store.ts';
import type { AlertSink, DeliveryRules, OutwardBatch } from './types.ts';

/* The delivery queries on every database the environment provides: the claim with two runners on
   two connections, the COUNT(DISTINCT batch_id) cap, and the pause query. */

const SETS = [{ namespace: 'errors', migrations: ERROR_MIGRATIONS }];
const T0 = new Date('2026-12-21T10:00:00.000Z');
const MIN = 60_000;
const boom = (): Error => {
  const e = new Error('boom');
  e.stack = 'Error: boom\n    at load (/srv/app/server/things.ts:3:3)';
  return e;
};

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`error delivery on ${target.driver}`, () => {
    let t: TestDb;
    let clock = T0;
    let sent: OutwardBatch[] = [];
    let result: 'sent' | 'failed' = 'sent';
    let pauses = 0;
    const queued: { key: string | undefined; runAt: Date | undefined }[] = [];
    const sink: AlertSink = {
      name: 'fake',
      send: async (b) => {
        sent.push(b);
        return result;
      },
    };
    const enqueue = async (_tx: DbExecutor, _k: string, _p: undefined, o: EnqueueOptions) => {
      queued.push({ key: o.dedupeKey, runAt: o.runAt });
      return true;
    };
    const delivery = (db: DbClient, rules: Partial<DeliveryRules> = {}) =>
      errorDelivery({
        db,
        app: 'a',
        sinks: [sink],
        rules,
        quietHours: async () => null,
        link: () => null,
        enqueue,
        onPaused: async () => {
          pauses += 1;
        },
        now: () => clock,
      });
    const ctx: JobContext = {
      jobId: 'j',
      kind: 'errors.deliver',
      attempt: 1,
      maxAttempts: 3,
      signal: new AbortController().signal,
      now: () => clock,
    };
    const raise = async (n: number, at = clock, from = 0) => {
      const store = createErrorStore({ db: t.db, now: () => at, root: '/srv/app' });
      for (let i = 0; i < n; i += 1)
        await store.record({ source: 'http', location: `GET /r/${from + i}`, error: boom() });
    };
    const statuses = async () =>
      Object.fromEntries(
        (await t.db.query('SELECT status, COUNT(*) AS c FROM error_alerts GROUP BY status')).map(
          (r) => [String(r.status), Number(r.c)],
        ),
      );

    beforeAll(async () => {
      t = await openTestDb(target, { migrations: SETS });
    });
    afterAll(() => t.close());
    beforeEach(async () => {
      await t.db.execute('DELETE FROM error_alerts');
      await t.db.execute('DELETE FROM error_groups');
      clock = T0;
      sent = [];
      result = 'sent';
      pauses = 0;
      queued.length = 0;
    });

    it('two runners on two connections: every alert has exactly one owner', async () => {
      await raise(8);
      clock = new Date(T0.getTime() + MIN);
      const second = await createDbClient(t.url);
      try {
        const a = delivery(t.db, { maxBatch: 5 });
        const b = delivery(target.driver === 'sqlite' ? t.db : second, { maxBatch: 5 });
        await Promise.all([a.job.run(undefined, ctx), b.job.run(undefined, ctx)]);
        await Promise.all([a.job.run(undefined, ctx), b.job.run(undefined, ctx)]);
        const ids = sent.flatMap((s) => s.alerts.map((x) => x.id));
        expect(ids).toHaveLength(8);
        expect(new Set(ids).size).toBe(8);
        expect(await statuses()).toEqual({ sent: 8 });
        const batches = await t.db.query('SELECT COUNT(DISTINCT batch_id) AS c FROM error_alerts');
        expect(Number(batches[0]?.c)).toBe(sent.length);
      } finally {
        await second.close();
      }
    });

    it('the cap counts distinct batches, not rows', async () => {
      await raise(4);
      const d = delivery(t.db, { dailyMessageCap: 2 });
      clock = new Date(T0.getTime() + MIN);
      await d.job.run(undefined, ctx); // one batch of 4 rows
      await raise(1, clock, 100);
      clock = new Date(clock.getTime() + MIN);
      await d.job.run(undefined, ctx); // a second batch
      expect(sent.map((s) => s.alerts.length)).toEqual([4, 1]);
      expect(sent.map((s) => s.lastOfDay)).toEqual([false, true]);
      await raise(1, clock, 200);
      clock = new Date(clock.getTime() + MIN);
      await d.job.run(undefined, ctx);
      expect(sent).toHaveLength(2);
      expect(await statuses()).toEqual({ sent: 5, pending: 1 });
      const held = await t.db.query("SELECT due_at FROM error_alerts WHERE status = 'pending'");
      expect(String(held[0]?.due_at)).toContain('2026-12-22T00:00:00');
      expect(queued.at(-1)?.key).toBe('errors.deliver:d:2026-12-22T00:00:00.000Z');
    });

    it('the pause query: two failed batches pause, and the notice is given once', async () => {
      result = 'failed';
      const d = delivery(t.db);
      for (let i = 0; i < 3; i += 1) {
        await raise(1, clock, i);
        clock = new Date(clock.getTime() + MIN);
        await d.job.run(undefined, ctx);
      }
      expect(sent).toHaveLength(2); // the third alert was held in-app by the pause
      expect(pauses).toBe(1);
      expect(await statuses()).toEqual({ failed: 2, in_app: 1 });
      // a day later one probe is allowed, and a success lifts the pause
      result = 'sent';
      clock = new Date(clock.getTime() + 25 * 60 * MIN);
      await raise(1, clock, 50);
      clock = new Date(clock.getTime() + MIN);
      await d.job.run(undefined, ctx);
      expect(sent).toHaveLength(3);
      await raise(1, clock, 60);
      clock = new Date(clock.getTime() + MIN);
      await d.job.run(undefined, ctx);
      expect(sent).toHaveLength(4);
    });

    it('S6: two runs on two connections never exceed the cap, even while a send is in flight', async () => {
      await raise(2);
      clock = new Date(T0.getTime() + MIN);
      let release: () => void = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      let started: () => void = () => {};
      const inFlight = new Promise<void>((r) => {
        started = r;
      });
      const slow: AlertSink = {
        name: 'slow',
        send: async (b) => {
          sent.push(b);
          started();
          await gate;
          return 'sent';
        },
      };
      const make = (db: DbClient) =>
        errorDelivery({
          db,
          app: 'a',
          sinks: [slow],
          rules: { dailyMessageCap: 1, maxBatch: 1 },
          quietHours: async () => null,
          link: () => null,
          enqueue,
          now: () => clock,
        });
      const second = await createDbClient(t.url);
      try {
        const a = make(t.db);
        const b = make(target.driver === 'sqlite' ? t.db : second);
        const first = a.job.run(undefined, ctx);
        await inFlight;
        await b.job.run(undefined, ctx); // starts while A's batch is `sending`
        release();
        await first;
        expect(sent).toHaveLength(1);
        expect(await statuses()).toEqual({ sent: 1, pending: 1 });
        // and two runs that start together: at most one message, whoever wins
        await t.db.execute(
          "UPDATE error_alerts SET status = 'pending', batch_id = NULL, claimed_at = NULL, finished_at = NULL",
        );
        sent = [];
        const quick: AlertSink = { name: 'q', send: async (x) => (sent.push(x), 'sent') };
        const mk = (db: DbClient) =>
          errorDelivery({
            db,
            app: 'a',
            sinks: [quick],
            rules: { dailyMessageCap: 1, maxBatch: 1 },
            quietHours: async () => null,
            link: () => null,
            enqueue,
            now: () => clock,
          });
        await Promise.all([
          mk(t.db).job.run(undefined, ctx),
          mk(target.driver === 'sqlite' ? t.db : second).job.run(undefined, ctx),
        ]);
        expect(sent.length).toBeLessThanOrEqual(1);
        // if both saw each other and backed off, their retry sends it: never zero for good
        for (let i = 0; i < 5 && sent.length === 0; i++) {
          clock = new Date(clock.getTime() + 10_000);
          await mk(t.db).job.run(undefined, ctx);
        }
        expect(sent).toHaveLength(1);
        expect(await statuses()).toEqual({ sent: 1, pending: 1 });
      } finally {
        await second.close();
      }
    });

    it('a stale sending row is failed on every database', async () => {
      await raise(1);
      await t.db.execute(
        "UPDATE error_alerts SET status = 'sending', batch_id = ?, claimed_at = ?",
        ['b'.repeat(36), new Date(T0.getTime() - 10 * MIN)],
      );
      await delivery(t.db).job.run(undefined, ctx);
      expect(await statuses()).toEqual({ failed: 1 });
      expect(sent).toHaveLength(0);
    });
  });
}

import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createDbClient } from './index.ts';
import type { DbClient } from './types.ts';

/* Cancelling a transaction with an AbortSignal, on all three databases. SQLite always runs;
   Postgres and MySQL run when TEST_POSTGRES_URL / TEST_MYSQL_URL are set (npm run test:db). */

function runSuite(label: string, url: string | undefined): void {
  describe.skipIf(!url)(`transaction signal on ${label}`, () => {
    const table = `ab_${randomUUID().replaceAll('-', '')}`;
    let db: DbClient | undefined;
    const client = async (): Promise<DbClient> => {
      if (!db) {
        db = await createDbClient(url ?? '');
        await db.execute(`CREATE TABLE ${table} (id INT PRIMARY KEY, name VARCHAR(50) NOT NULL)`);
      }
      return db;
    };
    const count = async (c: DbClient, id: number) =>
      (await c.query(`SELECT id FROM ${table} WHERE id = ?`, [id])).length;
    const insert = (tx: { execute: DbClient['execute'] }, id: number) =>
      tx.execute(`INSERT INTO ${table} (id, name) VALUES (?, ?)`, [id, 'x']);

    afterAll(async () => {
      if (!db) return;
      await db.execute(`DROP TABLE IF EXISTS ${table}`);
      await db.close();
    });

    it('throws the reason of an already-aborted signal and runs nothing', async () => {
      const c = await client();
      const reason = new Error('stop');
      const ctl = new AbortController();
      ctl.abort(reason);
      let ran = false;
      await expect(
        c.transaction(
          async () => {
            ran = true;
          },
          { signal: ctl.signal },
        ),
      ).rejects.toBe(reason);
      expect(ran).toBe(false);
    });

    it('rolls back when aborted mid-transaction and refuses later statements', async () => {
      const c = await client();
      const reason = new Error('power stop');
      const ctl = new AbortController();
      let late: unknown;
      let finished: Promise<void> = Promise.resolve();
      await expect(
        c.transaction(
          async (tx) => {
            await insert(tx, 100);
            ctl.abort(reason);
            finished = (async () => {
              await new Promise((r) => setTimeout(r, 20));
              late = await insert(tx, 101).catch((e: unknown) => e);
            })();
            await finished;
          },
          { signal: ctl.signal },
        ),
      ).rejects.toBe(reason);
      await finished;
      expect(late).toBe(reason);
      expect(await count(c, 100)).toBe(0);
      expect(await count(c, 101)).toBe(0);
      // the connection is usable again
      await c.transaction(async (tx) => {
        await insert(tx, 102);
      });
      expect(await count(c, 102)).toBe(1);
    });

    it('does not wait for a callback that ignores the abort', async () => {
      const c = await client();
      const ctl = new AbortController();
      const started = Date.now();
      const pending = c.transaction(
        async (tx) => {
          await insert(tx, 110);
          await new Promise((r) => setTimeout(r, 300));
        },
        { signal: ctl.signal },
      );
      setTimeout(() => ctl.abort(new Error('enough')), 30);
      await expect(pending).rejects.toThrow('enough');
      expect(Date.now() - started).toBeLessThan(250);
      expect(await count(c, 110)).toBe(0);
    });

    it('rolls back when the callback aborts synchronously before waiting', async () => {
      const c = await client();
      const ctl = new AbortController();
      const reason = new Error('synchronous abort');
      let finish = () => {};
      const callback = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const tx = c.transaction(
        async () => {
          ctl.abort(reason);
          await callback;
        },
        { signal: ctl.signal },
      );
      try {
        const outcome = await Promise.race([
          tx.catch((err: unknown) => err),
          new Promise((resolve) => setTimeout(resolve, 500, 'still pending')),
        ]);
        expect(outcome).toBe(reason);
        expect(await count(c, 115)).toBe(0);
      } finally {
        finish();
        await tx.catch(() => undefined);
      }
    });

    it('commits normally when the signal never aborts, and refuses tx after the end', async () => {
      const c = await client();
      const ctl = new AbortController();
      let kept: Parameters<Parameters<DbClient['transaction']>[0]>[0] | undefined;
      await c.transaction(
        async (tx) => {
          kept = tx;
          await insert(tx, 120);
        },
        { signal: ctl.signal },
      );
      expect(await count(c, 120)).toBe(1);
      await expect(kept?.query('SELECT 1')).rejects.toThrow('transaction is over');
    });
  });
}

runSuite('sqlite', 'sqlite::memory:');
runSuite('postgres', process.env.TEST_POSTGRES_URL);
runSuite('mysql', process.env.TEST_MYSQL_URL);

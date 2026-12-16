import type { DbClient, DbExecutor, SqlParam } from '../../src/db/types.ts';

/* Test-only. Wraps a client so every statement it (or a transaction of it) runs is kept, in
   order, with its parameters: how a test proves a run executed no DDL, no write but a ledger
   row, or no statement at all. Everything else passes straight through. */
export interface Recorded {
  sql: string;
  params: readonly SqlParam[];
}

export function recordingDb(db: DbClient): { db: DbClient; statements: Recorded[] } {
  const statements: Recorded[] = [];
  const wrap = (e: DbExecutor): DbExecutor => ({
    driver: e.driver,
    query: (sql, params = []) => {
      statements.push({ sql, params });
      return e.query(sql, params);
    },
    execute: (sql, params = []) => {
      statements.push({ sql, params });
      return e.execute(sql, params);
    },
  });
  const client: DbClient = {
    ...wrap(db),
    transaction: (fn) => db.transaction((tx) => fn(wrap(tx))),
    ping: () => db.ping(),
    close: () => db.close(),
  };
  return { db: client, statements };
}

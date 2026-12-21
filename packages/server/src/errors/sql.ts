import type { DbDriver, SqlParam } from '../db/types.ts';

/* The statements the three databases spell differently, behind `db.driver` (never a caught
   duplicate). */

/** An insert that ignores a duplicate fingerprint: MySQL `INSERT IGNORE INTO`, Postgres and SQLite
    `INSERT ... ON CONFLICT (fingerprint) DO NOTHING`. All three report 0 rows for an ignored
    duplicate, whatever the connection's `CLIENT_FOUND_ROWS` flag says.

    Not `upsertSql` with no update columns: on MySQL that emits `ON DUPLICATE KEY UPDATE k = k`,
    which mysql2's default flags report as 1 affected row for a duplicate.

    `INSERT IGNORE` also turns some other MySQL errors (a value too long, a bad value) into
    warnings, so the caller validates and cuts every value before the insert. */
export function insertIgnoreSql(
  driver: DbDriver,
  table: string,
  columns: readonly string[],
  key = 'fingerprint',
): string {
  const values = `(${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  return driver === 'mysql'
    ? `INSERT IGNORE INTO ${table} ${values}`
    : `INSERT INTO ${table} ${values} ON CONFLICT (${key}) DO NOTHING`;
}

export const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
export const isoOrNull = (v: unknown): string | null =>
  v === null || v === undefined ? null : iso(v);

export type Params = readonly SqlParam[];

/** A `?, ?, ?` list for an `IN (...)`. */
export const marks = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

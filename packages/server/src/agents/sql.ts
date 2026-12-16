import type { DbDriver, SqlParam } from '../db/types.ts';

/* The few statements the three databases spell differently: an insert that updates or ignores a
   duplicate key. Behind `db.driver`, as the repo rules ask, never a caught duplicate. */

/** `INSERT ... ON CONFLICT (keys) DO UPDATE SET c = new c` (MySQL: `ON DUPLICATE KEY UPDATE`).
    With no `update` columns a duplicate is ignored. */
export function upsertSql(
  driver: DbDriver,
  table: string,
  columns: readonly string[],
  keys: readonly string[],
  update: readonly string[],
): string {
  const head = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  if (driver === 'mysql') {
    const set =
      update.length > 0 ? update.map((c) => `${c} = VALUES(${c})`) : [`${keys[0]} = ${keys[0]}`];
    return `${head} ON DUPLICATE KEY UPDATE ${set.join(', ')}`;
  }
  if (update.length === 0) return `${head} ON CONFLICT (${keys.join(', ')}) DO NOTHING`;
  return `${head} ON CONFLICT (${keys.join(', ')}) DO UPDATE SET ${update.map((c) => `${c} = excluded.${c}`).join(', ')}`;
}

/** Adds one call to a window's counter, inserting it at 1 when it is the first. */
export function bumpRateSql(driver: DbDriver): string {
  const head = 'INSERT INTO agent_rate (connection_id, window_start, calls) VALUES (?, ?, 1)';
  return driver === 'mysql'
    ? `${head} ON DUPLICATE KEY UPDATE calls = calls + 1`
    : `${head} ON CONFLICT (connection_id, window_start) DO UPDATE SET calls = agent_rate.calls + 1`;
}

export const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
export const isoOrNull = (v: unknown): string | null =>
  v === null || v === undefined ? null : iso(v);

export type Params = readonly SqlParam[];

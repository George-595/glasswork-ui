import type { DbExecutor } from '../db/types.ts';

/* SQL for `rate_limit_hits`, one row per counted attempt. Rows are written and counted through
   whatever executor the caller gives; the database store gives it the root client so a hit is its
   own autocommit statement, never part of a caller's transaction. */
export function rateLimitHitsRepository(db: DbExecutor) {
  return {
    async insert(id: string, bucket: string, at: Date): Promise<void> {
      await db.execute('INSERT INTO rate_limit_hits (id, bucket, created_at) VALUES (?, ?, ?)', [
        id,
        bucket,
        at,
      ]);
    },
    /** Rows of a bucket newer than `since`. */
    async countSince(bucket: string, since: Date): Promise<number> {
      const rows = await db.query<{ n: number | string | bigint }>(
        'SELECT COUNT(*) AS n FROM rate_limit_hits WHERE bucket = ? AND created_at > ?',
        [bucket, since],
      );
      return Number(rows[0]?.n ?? 0);
    },
    async deleteById(id: string): Promise<void> {
      await db.execute('DELETE FROM rate_limit_hits WHERE id = ?', [id]);
    },
    async deleteBucket(bucket: string): Promise<void> {
      await db.execute('DELETE FROM rate_limit_hits WHERE bucket = ?', [bucket]);
    },
    /** The sweep: rows made before `cutoff`. */
    async deleteBefore(cutoff: Date): Promise<number> {
      const r = await db.execute('DELETE FROM rate_limit_hits WHERE created_at < ?', [cutoff]);
      return r.rowsAffected;
    },
  };
}
export type RateLimitHitsRepository = ReturnType<typeof rateLimitHitsRepository>;

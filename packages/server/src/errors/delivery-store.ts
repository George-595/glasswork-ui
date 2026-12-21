import type { DbExecutor } from '../db/types.ts';
import { iso, marks } from './sql.ts';
import type { AlertReason, ErrorAlert, ErrorSource } from './types.ts';

/* The outbox's statements, for delivery.ts (SQL lives in the data layer). Every status change is
   `UPDATE ... WHERE <from-state>`. The claim does not act on `rowsAffected` (MySQL's default
   CLIENT_FOUND_ROWS counts matched rows): it reads back by `batch_id` what it owns. */

/** A `sending` claim older than `before` may have been sent: it is failed, never resent. */
export async function expireStale(db: DbExecutor, now: Date, before: Date): Promise<number> {
  const r = await db.execute(
    `UPDATE error_alerts SET status = 'failed', finished_at = ?, updated_at = ?
     WHERE status = 'sending' AND claimed_at < ?`,
    [now, now, before],
  );
  return r.rowsAffected;
}

/** Due pending rows become `in_app`: the in-app notification was the delivery. */
export async function dueToInApp(db: DbExecutor, now: Date): Promise<void> {
  await db.execute(
    `UPDATE error_alerts SET status = 'in_app', finished_at = ?, updated_at = ?
     WHERE status = 'pending' AND due_at <= ?`,
    [now, now, now],
  );
}

/** Due pending rows wait until `to`. */
export async function holdDue(db: DbExecutor, now: Date, to: Date): Promise<void> {
  await db.execute(
    `UPDATE error_alerts SET due_at = ?, updated_at = ?
     WHERE status = 'pending' AND due_at <= ? AND due_at < ?`,
    [to, now, now, to],
  );
}

/** The newest outward batches (a batch's rows share one status), newest first. */
export async function recentBatches(
  db: DbExecutor,
  limit: number,
): Promise<{ failed: boolean; at: string }[]> {
  const rows = await db.query(
    `SELECT batch_id, MIN(status) AS s, MAX(finished_at) AS f FROM error_alerts
     WHERE batch_id IS NOT NULL AND status IN ('sent', 'failed')
     GROUP BY batch_id ORDER BY MAX(finished_at) DESC, batch_id DESC LIMIT ${Math.trunc(limit)}`,
  );
  return rows.map((r) => ({ failed: r.s === 'failed', at: iso(r.f) }));
}

/** Messages claimed since `start`: distinct batches `sending`, `sent` or `failed`, other than
    `except` (the caller's own claim). A batch counts from the moment it is claimed, so two runs
    that overlap each see the other. */
export async function messagesSince(
  db: DbExecutor,
  start: Date,
  except: string | null = null,
): Promise<number> {
  const [row] = await db.query(
    `SELECT COUNT(DISTINCT batch_id) AS c FROM error_alerts
     WHERE status IN ('sending', 'sent', 'failed') AND batch_id IS NOT NULL AND claimed_at >= ?
       ${except === null ? '' : 'AND batch_id <> ?'}`,
    except === null ? [start] : [start, except],
  );
  return Number(row?.c ?? 0);
}

/** Gives a claim back, only while it is still `sending` and nothing was sent: the rows are
    pending again and not counted as an attempt. */
export async function release(db: DbExecutor, batchId: string, now: Date): Promise<void> {
  await db.execute(
    `UPDATE error_alerts SET status = 'pending', batch_id = NULL, claimed_at = NULL,
       attempts = attempts - 1, updated_at = ?
     WHERE batch_id = ? AND status = 'sending'`,
    [now, batchId],
  );
}

export async function dueIds(db: DbExecutor, now: Date, limit: number): Promise<string[]> {
  const rows = await db.query(
    `SELECT id FROM error_alerts WHERE status = 'pending' AND due_at <= ?
     ORDER BY due_at, id LIMIT ${Math.trunc(limit)}`,
    [now],
  );
  return rows.map((r) => String(r.id));
}

export async function anyDue(db: DbExecutor, now: Date): Promise<boolean> {
  const rows = await db.query(
    `SELECT id FROM error_alerts WHERE status = 'pending' AND due_at <= ? LIMIT 1`,
    [now],
  );
  return rows.length > 0;
}

/** Claims `ids` for `batchId`; only rows still pending change. */
export async function claim(
  db: DbExecutor,
  ids: readonly string[],
  batchId: string,
  now: Date,
): Promise<void> {
  await db.execute(
    `UPDATE error_alerts SET status = 'sending', batch_id = ?, claimed_at = ?,
       attempts = attempts + 1, updated_at = ?
     WHERE id IN (${marks(ids.length)}) AND status = 'pending'`,
    [batchId, now, now, ...ids],
  );
}

/** Exactly what the run with `batchId` owns, with its group. */
export async function claimed(
  db: DbExecutor,
  batchId: string,
): Promise<{ alerts: ErrorAlert[]; since: string }> {
  const rows = await db.query(
    `SELECT a.id, a.reason, a.release_name, a.created_at, g.fingerprint, g.source, g.location,
       g.error_type, g.seen_count, g.first_seen_at, g.last_seen_at
     FROM error_alerts a JOIN error_groups g ON g.fingerprint = a.fingerprint
     WHERE a.batch_id = ? ORDER BY a.created_at, a.id`,
    [batchId],
  );
  return {
    since: iso(rows[0]?.created_at),
    alerts: rows.map((r) => ({
      id: String(r.id),
      reason: String(r.reason) as AlertReason,
      fingerprint: String(r.fingerprint),
      source: String(r.source) as ErrorSource,
      location: String(r.location),
      errorType: String(r.error_type),
      count: Number(r.seen_count),
      firstSeenAt: iso(r.first_seen_at),
      lastSeenAt: iso(r.last_seen_at),
      release: (r.release_name as string | null) ?? null,
    })),
  };
}

export async function finish(
  db: DbExecutor,
  batchId: string,
  status: 'sent' | 'failed',
  now: Date,
): Promise<void> {
  await db.execute(
    `UPDATE error_alerts SET status = ?, finished_at = ?, updated_at = ?
     WHERE batch_id = ? AND status = 'sending'`,
    [status, now, now, batchId],
  );
}

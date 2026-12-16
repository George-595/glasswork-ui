import type { DbExecutor } from '../db/types.ts';
import type { AuditEvent } from './types.ts';

/* SQL for the audit log: append, list newest first, and the retention delete. What is audited
   and when is the services'. Timestamps go in as Date and come back as ISO-8601 UTC strings. */
type AuditRow = {
  id: string;
  occurred_at: string;
  actor_label: string;
  action: string;
  target: string;
  ip: string | null;
  outcome: string;
};

/** What the audit log records beyond the wire event: who (when they have an account) and why. */
export interface AuditInsert extends AuditEvent {
  actorUserId?: string | null;
  detail?: string | null;
}

export function auditRepository(db: DbExecutor) {
  return {
    async list(): Promise<AuditEvent[]> {
      const rows = await db.query<AuditRow>(
        'SELECT id, occurred_at, actor_label, action, target, ip, outcome FROM audit_events ORDER BY occurred_at DESC, id DESC',
      );
      return rows.map((r) => ({
        id: r.id,
        at: r.occurred_at,
        actor: r.actor_label,
        action: r.action as AuditEvent['action'],
        target: r.target,
        ip: r.ip ?? '',
        outcome: r.outcome as AuditEvent['outcome'],
      }));
    },
    /** Retention: deletes events that happened before `before`. */
    async deleteOccurredBefore(before: Date): Promise<number> {
      const r = await db.execute('DELETE FROM audit_events WHERE occurred_at < ?', [before]);
      return r.rowsAffected;
    },
    async insert(e: AuditInsert): Promise<void> {
      await db.execute(
        `INSERT INTO audit_events
           (id, occurred_at, actor_user_id, actor_label, action, target, ip, outcome, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          e.id,
          new Date(e.at),
          e.actorUserId ?? null,
          e.actor,
          e.action,
          e.target,
          e.ip === '' ? null : e.ip,
          e.outcome,
          e.detail ?? null,
        ],
      );
    },
  };
}
export type AuditRepository = ReturnType<typeof auditRepository>;

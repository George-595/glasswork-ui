import type { DbClient } from '../db/types.ts';
import type { Principal } from '../http/types.ts';
import { newId } from '../ids.ts';
import type {
  AgentApprovals,
  AgentAudit,
  AgentGrants,
  AgentSession,
  AuditStart,
} from '../mcp/door.ts';
import type { AppRole } from '../register.ts';
import { sha256Hex } from './hash.ts';
import { bumpRateSql, iso, isoOrNull, upsertSql } from './sql.ts';

/* What the app and its pages use from the package's agent tables (docs/AGENT-ACCESS.md, section
   4): the door's grants, audit and limit, the sign-in check, and connection management.

   - Every call to `authenticate` checks the token is live (not expired, not revoked), the
     connection is live, and the person is still there and active; the role is read again.
   - A person revokes their own connections; an admin may revoke anyone's. The caller says which
     (`isAdmin`): the package does not know the app's roles. Only the owner of a connection widens
     or narrows its writes.
   - Status changes are `UPDATE ... WHERE id AND <from-state>`, acting on `rowsAffected`.
   - The `users` table is the app's: nothing here references it. When the app deletes a person it
     calls `forgetUser(userId)`. */

export const DAY_MS = 86_400_000;
export const AUDIT_KEEP_DAYS = 90;
const REVOKED_KEEP_MS = 7 * DAY_MS;
const RATE_WINDOW_MS = 60_000;

export interface AgentStoreOptions {
  db: DbClient;
  /** The person behind a token, with their role as it is now, or null when they are gone or not
      active. Called on every authenticated request. */
  loadUser(userId: string): Promise<Principal | null>;
  /** Calls a connection may make per minute (default 60). */
  callsPerMinute?: number;
  /** The audience a token must have been issued for (the MCP URL). Required: every token is
      compared to it, so a token issued for another audience (or none) never signs in. */
  resource: string;
  now?(): Date;
}

/** How long an approval request lives, and the one a person approved stays usable. */
export const APPROVAL_HOURS = 24;
export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'used' | 'expired';
export interface ApprovalSummary {
  id: string;
  connectionId: string;
  /** The connection's label, as the person named it. */
  connectionLabel: string;
  action: string;
  /** The audit row's redaction of the input: what is being approved. Never a secret. */
  summary: string;
  status: ApprovalStatus;
  createdAt: string;
  decidedAt: string | null;
  expiresAt: string;
}

export type ConnectionState = 'active' | 'revoked' | 'expired';
export interface ConnectionSummary {
  id: string;
  userId: string;
  clientId: string;
  clientName: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
  /** The highest role this connection's agent runs with; null: the app's default cap. */
  roleCap: string | null;
  state: ConnectionState;
}
export interface GrantSummary {
  action: string;
  grantedBy: string;
  grantedAt: string;
}
export interface AuditEntry {
  id: string;
  connectionId: string;
  userId: string;
  action: string;
  effect: string;
  input: string;
  outcome: string | null;
  code: string | null;
  durationMs: number | null;
  at: string;
}
/** Who is asking: the signed-in person, and whether the app says they are an admin. */
export interface Actor {
  userId: string;
  isAdmin?: boolean;
}
export interface SweepResult {
  requests: number;
  codes: number;
  tokens: number;
  connections: number;
  audit: number;
  rate: number;
  approvals: number;
}

type Row = Record<string, unknown>;
const toConnection = (r: Row, now: Date): ConnectionSummary => {
  const revokedAt = isoOrNull(r.revoked_at);
  const expiresAt = iso(r.expires_at);
  return {
    id: String(r.id),
    userId: String(r.user_id),
    clientId: String(r.client_id),
    clientName: String(r.client_name),
    label: String(r.label),
    createdAt: iso(r.created_at),
    lastUsedAt: isoOrNull(r.last_used_at),
    expiresAt,
    revokedAt,
    revokedReason: r.revoked_reason === null ? null : String(r.revoked_reason),
    roleCap: r.role_cap === null || r.role_cap === undefined ? null : String(r.role_cap),
    state:
      revokedAt !== null
        ? 'revoked'
        : Date.parse(expiresAt) <= now.getTime()
          ? 'expired'
          : 'active',
  };
};
const CONNECTION_COLUMNS =
  'id, user_id, client_id, client_name, label, created_at, last_used_at, expires_at, revoked_at, revoked_reason, role_cap';

export function createAgentStore(options: AgentStoreOptions) {
  const { db } = options;
  const now = options.now ?? (() => new Date());
  const perMinute = options.callsPerMinute ?? 60;
  // the audience check fails closed: a store without one would accept any token's audience
  if (typeof options.resource !== 'string' || options.resource === '') {
    throw new Error('createAgentStore: `resource` (the MCP URL) is required');
  }

  const grants: AgentGrants = {
    async allows(connectionId, action) {
      const rows = await db.query(
        'SELECT id FROM agent_write_grants WHERE connection_id = ? AND action = ?',
        [connectionId, action],
      );
      return rows.length > 0;
    },
  };

  const audit: AgentAudit = {
    async start(e: AuditStart) {
      const id = newId();
      await db.execute(
        `INSERT INTO agent_audit (id, connection_id, user_id, action, effect, input, outcome, code, duration_ms, at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
        [id, e.connectionId, e.userId, e.action.slice(0, 100), e.effect, e.input, e.at],
      );
      return id;
    },
    async finish(id, outcome, durationMs, code) {
      await db.execute(
        'UPDATE agent_audit SET outcome = ?, duration_ms = ?, code = ? WHERE id = ? AND outcome IS NULL',
        [outcome, Math.round(durationMs), code === undefined ? null : code.slice(0, 64), id],
      );
    },
  };

  /** Counts one call under a key in this minute's window and says whether it is within `max`.
      The counter is shared by every instance through the database. */
  async function hit(key: string, max: number): Promise<boolean> {
    const window = Math.floor(now().getTime() / RATE_WINDOW_MS);
    await db.execute(bumpRateSql(db.driver), [key, window]);
    const [row] = await db.query(
      'SELECT calls FROM agent_rate WHERE connection_id = ? AND window_start = ?',
      [key, window],
    );
    return Number(row?.calls ?? 0) <= max;
  }

  /** The door's limit: false once this connection is over its calls per minute. */
  const limit = (connectionId: string): Promise<boolean> => hit(connectionId, perMinute);

  /* Approval links for `confirm` actions. A request reuses an unexpired pending row for the same
     (connection, action, input), so an agent that asks twice is one question to the person. */
  const approvals: AgentApprovals = {
    async consume(connectionId, action, digest) {
      const at = now();
      const [row] = await db.query(
        `SELECT id FROM agent_approvals
          WHERE connection_id = ? AND action = ? AND input_digest = ? AND status = 'approved' AND expires_at > ?
          ORDER BY decided_at, id LIMIT 1`,
        [connectionId, action.slice(0, 120), digest, at],
      );
      if (!row) return false;
      const done = await db.execute(
        "UPDATE agent_approvals SET status = 'used' WHERE id = ? AND status = 'approved'",
        [String(row.id)],
      );
      return done.rowsAffected === 1;
    },
    async request(e) {
      const [open] = await db.query(
        `SELECT id FROM agent_approvals
          WHERE connection_id = ? AND action = ? AND input_digest = ? AND status = 'pending' AND expires_at > ?
          ORDER BY created_at, id LIMIT 1`,
        [e.connectionId, e.action.slice(0, 120), e.digest, e.at],
      );
      if (open) return String(open.id);
      const id = newId();
      await db.execute(
        `INSERT INTO agent_approvals (id, connection_id, action, input_digest, input_summary, status, created_at, decided_at, expires_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, NULL, ?)`,
        [
          id,
          e.connectionId,
          e.action.slice(0, 120),
          e.digest,
          e.summary,
          e.at,
          new Date(e.at.getTime() + APPROVAL_HOURS * 3_600_000),
        ],
      );
      return id;
    },
  };

  /** What waits for this person (pending and not yet expired), oldest first, with the connection
      it came from. Only the person's own connections. */
  async function listApprovals(userId: string): Promise<ApprovalSummary[]> {
    const rows = await db.query(
      `SELECT a.id, a.connection_id, c.label, a.action, a.input_summary, a.status, a.created_at, a.decided_at, a.expires_at
         FROM agent_approvals a
         JOIN agent_connections c ON c.id = a.connection_id
        WHERE c.user_id = ? AND c.revoked_at IS NULL AND a.status = 'pending' AND a.expires_at > ?
        ORDER BY a.created_at, a.id`,
      [userId, now()],
    );
    return rows.map((r) => ({
      id: String(r.id),
      connectionId: String(r.connection_id),
      connectionLabel: String(r.label),
      action: String(r.action),
      summary: String(r.input_summary),
      status: r.status as ApprovalStatus,
      createdAt: iso(r.created_at),
      decidedAt: isoOrNull(r.decided_at),
      expiresAt: iso(r.expires_at),
    }));
  }

  /** The person approves or denies a pending request on their own live connection. False when it
      is not theirs, is already decided or has lapsed: `UPDATE ... WHERE id AND from-state`, acting
      on rowsAffected. */
  async function decideApproval(id: string, approve: boolean, by: Actor): Promise<boolean> {
    const at = now();
    const done = await db.execute(
      `UPDATE agent_approvals SET status = ?, decided_at = ?
        WHERE id = ? AND status = 'pending' AND expires_at > ?
          AND connection_id IN (
            SELECT id FROM agent_connections WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?)`,
      [approve ? 'approved' : 'denied', at, id, at, by.userId, at],
    );
    return done.rowsAffected === 1;
  }

  /** The session behind an access token, or null. Everything is checked again, every call. */
  async function authenticate(accessToken: string): Promise<AgentSession | null> {
    if (accessToken === '' || accessToken.length > 512) return null;
    const at = now();
    const [row] = await db.query(
      `SELECT t.user_id, t.resource, c.id AS connection_id, c.label, c.role_cap
         FROM agent_tokens t
         JOIN agent_connections c ON c.id = t.connection_id AND c.user_id = t.user_id
        WHERE t.token_hash = ? AND t.kind = 'access' AND t.revoked_at IS NULL AND t.expires_at > ?
          AND c.revoked_at IS NULL AND c.expires_at > ?`,
      [sha256Hex(accessToken), at, at],
    );
    if (!row) return null;
    if (row.resource !== options.resource) return null;
    const principal = await options.loadUser(String(row.user_id));
    if (!principal || principal.id !== String(row.user_id)) return null;
    const connectionId = String(row.connection_id);
    // at most once a minute: "last used" is for people, not for security
    await db.execute(
      'UPDATE agent_connections SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)',
      [at, connectionId, new Date(at.getTime() - 60_000)],
    );
    const roleCap =
      row.role_cap === null || row.role_cap === undefined ? null : String(row.role_cap);
    return {
      principal,
      connection: {
        id: connectionId,
        clientName: String(row.label),
        roleCap: roleCap as AppRole | null,
      },
    };
  }

  async function listConnections(userId: string): Promise<ConnectionSummary[]> {
    const rows = await db.query(
      `SELECT ${CONNECTION_COLUMNS} FROM agent_connections WHERE user_id = ? ORDER BY created_at DESC, id DESC`,
      [userId],
    );
    const at = now();
    return rows.map((r) => toConnection(r, at));
  }

  async function connection(id: string): Promise<ConnectionSummary | null> {
    const [row] = await db.query(
      `SELECT ${CONNECTION_COLUMNS} FROM agent_connections WHERE id = ?`,
      [id],
    );
    return row ? toConnection(row, now()) : null;
  }

  /** Ends a connection and every token of it. A person may end their own; an admin anyone's. */
  async function revokeConnection(id: string, by: Actor, reason?: string): Promise<boolean> {
    const at = now();
    return db.transaction(async (tx) => {
      const why = reason ?? (by.isAdmin ? 'admin' : 'person');
      const done = by.isAdmin
        ? await tx.execute(
            'UPDATE agent_connections SET revoked_at = ?, revoked_reason = ? WHERE id = ? AND revoked_at IS NULL',
            [at, why, id],
          )
        : await tx.execute(
            'UPDATE agent_connections SET revoked_at = ?, revoked_reason = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
            [at, why, id, by.userId],
          );
      if (done.rowsAffected !== 1) return false;
      await tx.execute(
        'UPDATE agent_tokens SET revoked_at = ? WHERE connection_id = ? AND revoked_at IS NULL',
        [at, id],
      );
      return true;
    });
  }

  /** Password change, "sign out everywhere", a suspended account: every live connection of the
      person ends. Returns how many. */
  async function revokeAllForUser(userId: string, reason: string): Promise<number> {
    const at = now();
    return db.transaction(async (tx) => {
      const done = await tx.execute(
        'UPDATE agent_connections SET revoked_at = ?, revoked_reason = ? WHERE user_id = ? AND revoked_at IS NULL',
        [at, reason.slice(0, 40), userId],
      );
      await tx.execute(
        'UPDATE agent_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
        [at, userId],
      );
      return done.rowsAffected;
    });
  }

  /** Allows one write action for a connection of the person's own. False when it is not theirs
      or is no longer live. An admin does not widen another person's connection. */
  async function grantWrite(connectionId: string, action: string, by: Actor): Promise<boolean> {
    const at = now();
    return db.transaction(async (tx) => {
      const rows = await tx.query(
        'SELECT id FROM agent_connections WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?',
        [connectionId, by.userId, at],
      );
      if (rows.length === 0) return false;
      await tx.execute(
        upsertSql(
          tx.driver,
          'agent_write_grants',
          ['id', 'connection_id', 'action', 'granted_by', 'granted_at'],
          ['connection_id', 'action'],
          [],
        ),
        [newId(), connectionId, action.slice(0, 100), by.userId, at],
      );
      return true;
    });
  }

  /** Sets how high one connection's agent may act: `null` is the app's default. Only the
      connection's own person (no one sets another's cap, admins included), and only while it is
      live. With `expiresAt` the connection's end becomes the earlier of its own and that one, so
      raising a cap can shorten a connection and never lengthen it. True when it was set. */
  async function setRoleCap(input: {
    connectionId: string;
    userId: string;
    roleCap: string | null;
    expiresAt?: Date;
  }): Promise<boolean> {
    const at = now();
    return db.transaction(async (tx) => {
      const [row] = await tx.query(
        'SELECT expires_at FROM agent_connections WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?',
        [input.connectionId, input.userId, at],
      );
      if (!row) return false;
      const current = new Date(iso(row.expires_at));
      const ends =
        input.expiresAt !== undefined && input.expiresAt.getTime() < current.getTime()
          ? input.expiresAt
          : null;
      const done =
        ends === null
          ? await tx.execute(
              'UPDATE agent_connections SET role_cap = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
              [
                input.roleCap === null ? null : input.roleCap.slice(0, 40),
                input.connectionId,
                input.userId,
              ],
            )
          : await tx.execute(
              'UPDATE agent_connections SET role_cap = ?, expires_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
              [
                input.roleCap === null ? null : input.roleCap.slice(0, 40),
                ends,
                input.connectionId,
                input.userId,
              ],
            );
      return done.rowsAffected === 1;
    });
  }

  async function revokeWrite(connectionId: string, action: string, by: Actor): Promise<boolean> {
    return db.transaction(async (tx) => {
      const rows = await tx.query('SELECT id FROM agent_connections WHERE id = ? AND user_id = ?', [
        connectionId,
        by.userId,
      ]);
      if (rows.length === 0) return false;
      const done = await tx.execute(
        'DELETE FROM agent_write_grants WHERE connection_id = ? AND action = ?',
        [connectionId, action],
      );
      return done.rowsAffected === 1;
    });
  }

  async function listGrants(connectionId: string): Promise<GrantSummary[]> {
    const rows = await db.query(
      'SELECT action, granted_by, granted_at FROM agent_write_grants WHERE connection_id = ? ORDER BY action',
      [connectionId],
    );
    return rows.map((r) => ({
      action: String(r.action),
      grantedBy: String(r.granted_by),
      grantedAt: iso(r.granted_at),
    }));
  }

  async function recentAudit(userId: string, limitRows = 50): Promise<AuditEntry[]> {
    const rows = await db.query(
      `SELECT id, connection_id, user_id, action, effect, input, outcome, code, duration_ms, at
         FROM agent_audit WHERE user_id = ? ORDER BY at DESC, id DESC LIMIT ?`,
      [userId, Math.max(1, Math.min(500, Math.trunc(limitRows)))],
    );
    return rows.map((r) => ({
      id: String(r.id),
      connectionId: String(r.connection_id),
      userId: String(r.user_id),
      action: String(r.action),
      effect: String(r.effect),
      input: String(r.input),
      outcome: r.outcome === null ? null : String(r.outcome),
      code: r.code === null ? null : String(r.code),
      durationMs: r.duration_ms === null ? null : Number(r.duration_ms),
      at: iso(r.at),
    }));
  }

  /* A request or an approval nobody used lapses at its expiry; any row is deleted a week after it
     left `pending` (decided, or lapsed). */
  async function sweepApprovals(at: Date, weekAgo: Date): Promise<number> {
    await db.execute(
      "UPDATE agent_approvals SET status = 'expired' WHERE status IN ('pending', 'approved') AND expires_at < ?",
      [at],
    );
    return (
      await db.execute(
        "DELETE FROM agent_approvals WHERE status <> 'pending' AND ((decided_at IS NOT NULL AND decided_at < ?) OR (decided_at IS NULL AND expires_at < ?))",
        [weekAgo, weekAgo],
      )
    ).rowsAffected;
  }

  /** Deletes what is past its time: requests, codes, tokens, rate windows, approvals a week after they
      left pending, connections that ended a week ago, and audit rows older than 90 days. Run it daily from the app's jobs. */
  async function sweep(at: Date = now()): Promise<SweepResult> {
    const del = async (sql: string, ...params: (Date | number)[]) =>
      (await db.execute(sql, params)).rowsAffected;
    const dayAgo = new Date(at.getTime() - DAY_MS);
    const weekAgo = new Date(at.getTime() - REVOKED_KEEP_MS);
    return {
      // a request outlives its expiry by a day, so a late code can still be exchanged
      requests: await del('DELETE FROM agent_auth_requests WHERE expires_at < ?', dayAgo),
      codes: await del('DELETE FROM agent_codes WHERE expires_at < ?', at),
      tokens: await del('DELETE FROM agent_tokens WHERE expires_at < ?', at),
      rate: await del(
        'DELETE FROM agent_rate WHERE window_start < ?',
        Math.floor((at.getTime() - 3_600_000) / RATE_WINDOW_MS),
      ),
      connections: await del(
        'DELETE FROM agent_connections WHERE expires_at < ? OR revoked_at < ?',
        weekAgo,
        weekAgo,
      ),
      audit: await del(
        'DELETE FROM agent_audit WHERE at < ?',
        new Date(at.getTime() - AUDIT_KEEP_DAYS * DAY_MS),
      ),
      approvals: await sweepApprovals(at, weekAgo),
    };
  }

  /** The app deleted this person: their connections (and with them grants, codes and tokens),
      pending requests and audit rows go too. */
  async function forgetUser(userId: string): Promise<void> {
    await db.transaction(async (tx) => {
      await tx.execute('DELETE FROM agent_connections WHERE user_id = ?', [userId]);
      await tx.execute('DELETE FROM agent_auth_requests WHERE user_id = ?', [userId]);
      await tx.execute('DELETE FROM agent_audit WHERE user_id = ?', [userId]);
    });
  }

  return {
    grants,
    audit,
    approvals,
    listApprovals,
    decideApproval,
    limit,
    hit,
    authenticate,
    listConnections,
    connection,
    revokeConnection,
    revokeAllForUser,
    grantWrite,
    setRoleCap,
    revokeWrite,
    listGrants,
    recentAudit,
    sweep,
    forgetUser,
  };
}
export type AgentStore = ReturnType<typeof createAgentStore>;

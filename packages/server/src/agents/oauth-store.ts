import type { DbExecutor } from '../db/types.ts';
import { iso, isoOrNull, upsertSql } from './sql.ts';

/* SQL for the sign-in's tables: clients fetched, the authorization request a person approves, the
   one-time code and the tokens, and creating a connection. Rules (who may, how long) are the
   oauth folder's; this file is SQL only.

   A code and a token are kept only as the SHA-256 hex the caller passes in. Every change of state
   is a guarded UPDATE whose `rowsAffected` is the answer, so two requests racing for one code or
   one refresh token have exactly one winner. */

export type RequestStatus = 'pending' | 'granted' | 'denied';
export type TokenKind = 'access' | 'refresh';

export interface StoredClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  expiresAt: string;
}
export interface StoredRequest {
  id: string;
  userId: string | null;
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  resource: string | null;
  status: RequestStatus;
  connectionId: string | null;
  expiresAt: string;
}
export interface StoredCode {
  id: string;
  codeHash: string;
  requestId: string;
  connectionId: string;
  userId: string;
  expiresAt: string;
  usedAt: string | null;
}
export interface StoredToken {
  id: string;
  tokenHash: string;
  kind: TokenKind;
  familyId: string;
  codeId: string;
  connectionId: string;
  userId: string;
  clientId: string;
  resource: string;
  expiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
}
export interface NewConnection {
  id: string;
  userId: string;
  clientId: string;
  clientName: string;
  label: string;
  expiresAt: Date;
}

type Row = Record<string, unknown>;
const s = (v: unknown): string => String(v);
const sOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

function uris(text: unknown): string[] {
  try {
    const v: unknown = JSON.parse(s(text));
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

const toRequest = (r: Row): StoredRequest => ({
  id: s(r.id),
  userId: sOrNull(r.user_id),
  clientId: s(r.client_id),
  clientName: s(r.client_name),
  redirectUri: s(r.redirect_uri),
  state: sOrNull(r.state),
  codeChallenge: s(r.code_challenge),
  resource: sOrNull(r.resource),
  status: s(r.status) as RequestStatus,
  connectionId: sOrNull(r.connection_id),
  expiresAt: iso(r.expires_at),
});
const toCode = (r: Row): StoredCode => ({
  id: s(r.id),
  codeHash: s(r.code_hash),
  requestId: s(r.request_id),
  connectionId: s(r.connection_id),
  userId: s(r.user_id),
  expiresAt: iso(r.expires_at),
  usedAt: isoOrNull(r.used_at),
});
const toToken = (r: Row): StoredToken => ({
  id: s(r.id),
  tokenHash: s(r.token_hash),
  kind: s(r.kind) as TokenKind,
  familyId: s(r.family_id),
  codeId: s(r.code_id),
  connectionId: s(r.connection_id),
  userId: s(r.user_id),
  clientId: s(r.client_id),
  resource: s(r.resource),
  expiresAt: iso(r.expires_at),
  usedAt: isoOrNull(r.used_at),
  revokedAt: isoOrNull(r.revoked_at),
});

const REQUEST_COLUMNS =
  'id, user_id, client_id, client_name, redirect_uri, state, code_challenge, resource, status, connection_id, expires_at';
const CODE_COLUMNS = 'id, code_hash, request_id, connection_id, user_id, expires_at, used_at';
const TOKEN_COLUMNS =
  'id, token_hash, kind, family_id, code_id, connection_id, user_id, client_id, resource, expires_at, used_at, revoked_at';

export function oauthStore(db: DbExecutor) {
  return {
    async client(clientId: string): Promise<StoredClient | null> {
      const [r] = await db.query(
        'SELECT client_id, client_name, redirect_uris, expires_at FROM agent_clients WHERE client_id = ?',
        [clientId],
      );
      return r
        ? {
            clientId: s(r.client_id),
            clientName: s(r.client_name),
            redirectUris: uris(r.redirect_uris),
            expiresAt: iso(r.expires_at),
          }
        : null;
    },
    async upsertClient(c: Omit<StoredClient, 'expiresAt'> & { expiresAt: Date }, at: Date) {
      await db.execute(
        upsertSql(
          db.driver,
          'agent_clients',
          ['client_id', 'client_name', 'redirect_uris', 'fetched_at', 'expires_at'],
          ['client_id'],
          ['client_name', 'redirect_uris', 'fetched_at', 'expires_at'],
        ),
        [c.clientId, c.clientName, JSON.stringify(c.redirectUris), at, c.expiresAt],
      );
    },

    async insertRequest(
      r: {
        id: string;
        clientId: string;
        clientName: string;
        redirectUri: string;
        state: string | null;
        codeChallenge: string;
        resource: string | null;
        expiresAt: Date;
      },
      at: Date,
    ) {
      await db.execute(
        `INSERT INTO agent_auth_requests
           (id, user_id, client_id, client_name, redirect_uri, state, code_challenge, resource, status, connection_id, expires_at, created_at, updated_at)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, ?)`,
        [
          r.id,
          r.clientId,
          r.clientName,
          r.redirectUri,
          r.state,
          r.codeChallenge,
          r.resource,
          r.expiresAt,
          at,
          at,
        ],
      );
    },
    async request(id: string): Promise<StoredRequest | null> {
      const [r] = await db.query(
        `SELECT ${REQUEST_COLUMNS} FROM agent_auth_requests WHERE id = ?`,
        [id],
      );
      return r ? toRequest(r) : null;
    },
    /** Binds a pending request to the first person who reads it. False when it is bound already. */
    async bindUser(id: string, userId: string, at: Date): Promise<boolean> {
      const r = await db.execute(
        "UPDATE agent_auth_requests SET user_id = ?, updated_at = ? WHERE id = ? AND status = 'pending' AND user_id IS NULL",
        [userId, at, id],
      );
      return r.rowsAffected === 1;
    },
    async markGranted(
      id: string,
      userId: string,
      connectionId: string,
      at: Date,
    ): Promise<boolean> {
      const r = await db.execute(
        "UPDATE agent_auth_requests SET status = 'granted', connection_id = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'pending' AND expires_at > ?",
        [connectionId, at, id, userId, at],
      );
      return r.rowsAffected === 1;
    },
    async markDenied(id: string, userId: string, at: Date): Promise<boolean> {
      const r = await db.execute(
        "UPDATE agent_auth_requests SET status = 'denied', updated_at = ? WHERE id = ? AND user_id = ? AND status = 'pending' AND expires_at > ?",
        [at, id, userId, at],
      );
      return r.rowsAffected === 1;
    },

    async insertConnection(c: NewConnection, at: Date) {
      await db.execute(
        `INSERT INTO agent_connections (id, user_id, client_id, client_name, label, created_at, last_used_at, expires_at, revoked_at, revoked_reason)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL)`,
        [c.id, c.userId, c.clientId, c.clientName, c.label, at, c.expiresAt],
      );
    },
    /** The connection's own end and state, for the token endpoint. */
    async liveConnection(
      id: string,
      userId: string,
      now: Date,
    ): Promise<{ id: string; expiresAt: string } | null> {
      const [r] = await db.query(
        'SELECT id, expires_at FROM agent_connections WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?',
        [id, userId, now],
      );
      return r ? { id: s(r.id), expiresAt: iso(r.expires_at) } : null;
    },

    async insertCode(
      c: {
        id: string;
        codeHash: string;
        requestId: string;
        connectionId: string;
        userId: string;
        expiresAt: Date;
      },
      at: Date,
    ) {
      await db.execute(
        `INSERT INTO agent_codes (id, code_hash, request_id, connection_id, user_id, expires_at, used_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
        [c.id, c.codeHash, c.requestId, c.connectionId, c.userId, c.expiresAt, at],
      );
    },
    async codeByHash(hash: string): Promise<StoredCode | null> {
      const [r] = await db.query(`SELECT ${CODE_COLUMNS} FROM agent_codes WHERE code_hash = ?`, [
        hash,
      ]);
      return r ? toCode(r) : null;
    },
    async markCodeUsed(id: string, at: Date): Promise<boolean> {
      const r = await db.execute(
        'UPDATE agent_codes SET used_at = ? WHERE id = ? AND used_at IS NULL',
        [at, id],
      );
      return r.rowsAffected === 1;
    },

    async insertToken(
      t: {
        id: string;
        tokenHash: string;
        kind: TokenKind;
        familyId: string;
        codeId: string;
        connectionId: string;
        userId: string;
        clientId: string;
        resource: string;
        expiresAt: Date;
      },
      at: Date,
    ) {
      await db.execute(
        `INSERT INTO agent_tokens (id, token_hash, kind, family_id, code_id, connection_id, user_id, client_id, resource, expires_at, used_at, revoked_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
        [
          t.id,
          t.tokenHash,
          t.kind,
          t.familyId,
          t.codeId,
          t.connectionId,
          t.userId,
          t.clientId,
          t.resource,
          t.expiresAt,
          at,
        ],
      );
    },
    async tokenByHash(hash: string): Promise<StoredToken | null> {
      const [r] = await db.query(`SELECT ${TOKEN_COLUMNS} FROM agent_tokens WHERE token_hash = ?`, [
        hash,
      ]);
      return r ? toToken(r) : null;
    },
    /** Marks a refresh token spent; false when someone else already did (a replay or a race). */
    async markRefreshUsed(id: string, at: Date): Promise<boolean> {
      const r = await db.execute(
        "UPDATE agent_tokens SET used_at = ? WHERE id = ? AND kind = 'refresh' AND used_at IS NULL AND revoked_at IS NULL",
        [at, id],
      );
      return r.rowsAffected === 1;
    },
    async revokeFamily(familyId: string, at: Date) {
      await db.execute(
        'UPDATE agent_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL',
        [at, familyId],
      );
    },
    /** Everything issued from a code that was shown twice (RFC 6749 4.1.2): its tokens. */
    async revokeByCode(codeId: string, at: Date) {
      await db.execute(
        'UPDATE agent_tokens SET revoked_at = ? WHERE code_id = ? AND revoked_at IS NULL',
        [at, codeId],
      );
    },
  };
}
export type OAuthStore = ReturnType<typeof oauthStore>;

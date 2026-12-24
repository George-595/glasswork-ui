import { constantTimeEqual, randomToken, sha256Base64url, sha256Hex } from '../agents/hash.ts';
import { type OAuthStore, oauthStore } from '../agents/oauth-store.ts';
import { type HttpAnswer, json, NO_CACHE } from './answer.ts';
import type { OAuthCore } from './core.ts';

/* `POST /oauth/token`, form-encoded, never cached, no cookie read anywhere. Rate limited by
   address and by client and address, in the shared counter. Two grants:

   - `authorization_code`: the code unused, unexpired (60 s) and its request's client and
     redirect equal; the verifier's SHA-256 equal to the challenge in constant time; `resource`
     absent or this door's; the connection live; the code marked used in ONE guarded update. A
     code presented twice revokes every token issued from it. A wrong verifier burns the code, on purpose
     (a thief who has the code but not the verifier must not be able to keep trying; the honest
     client simply starts again).
   - `refresh_token`: unused, unrevoked, unexpired, the client equal; marked used in one guarded
     update; a new pair in the same family, never outliving the connection. A used refresh token
     shown again is a replay: the whole family is revoked.

   Errors are RFC 6749's: `invalid_grant` for any dead code or token, `invalid_client` for an
   unknown client. A token is stored only as its SHA-256; its audience is stored with it. */

export const TOKEN_LIMIT_PER_CLIENT = 30;
export const TOKEN_LIMIT_PER_ADDRESS = 60;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const SINGLE = [
  'grant_type',
  'code',
  'refresh_token',
  'client_id',
  'redirect_uri',
  'code_verifier',
  'resource',
];

const oauthError = (status: number, error: string, description: string): HttpAnswer =>
  json(status, { error, error_description: description }, NO_CACHE);
const invalidGrant = (): HttpAnswer =>
  oauthError(400, 'invalid_grant', 'The code or token is not valid.');

/** A short fixed-length key for the shared counter (its column is an id's width). */
export const limitKey = (...parts: string[]): string =>
  `o${sha256Hex(parts.join('|')).slice(0, 35)}`;

/** The limit the token and revoke endpoints share: the 429 answer, or null to go on. Counted by
    address alone as well, so a caller cannot dodge it by varying `client_id`. */
export async function tooMany(
  core: OAuthCore,
  clientId: string,
  address: string,
): Promise<HttpAnswer | null> {
  if (
    (await core.hit(limitKey('token-address', address), TOKEN_LIMIT_PER_ADDRESS)) &&
    (await core.hit(limitKey('token', clientId, address), TOKEN_LIMIT_PER_CLIENT))
  )
    return null;
  return json(
    429,
    { error: 'temporarily_unavailable', error_description: 'Too many requests. Wait a minute.' },
    { ...NO_CACHE, 'retry-after': '60' },
  );
}

export function createToken(core: OAuthCore) {
  const { db, urls } = core;

  /** A new access and refresh token for one family (stored hashed), as the answer body. */
  async function issue(
    t: OAuthStore,
    i: {
      familyId: string;
      codeId: string;
      connectionId: string;
      userId: string;
      clientId: string;
      connectionExpiresAt: string;
    },
    at: Date,
  ): Promise<Record<string, unknown>> {
    const access = core.token.accessPrefix + randomToken(32);
    const refresh = core.token.refreshPrefix + randomToken(32);
    const accessExpiresAt = Math.min(
      at.getTime() + core.token.accessTtlSeconds * 1000,
      Date.parse(i.connectionExpiresAt),
    );
    const base = {
      familyId: i.familyId,
      codeId: i.codeId,
      connectionId: i.connectionId,
      userId: i.userId,
      clientId: i.clientId,
      resource: urls.resource,
    };
    await t.insertToken(
      {
        ...base,
        id: core.newId(),
        tokenHash: sha256Hex(access),
        kind: 'access',
        expiresAt: new Date(accessExpiresAt),
      },
      at,
    );
    await t.insertToken(
      {
        ...base,
        id: core.newId(),
        tokenHash: sha256Hex(refresh),
        kind: 'refresh',
        // never past the connection's own end
        expiresAt: new Date(
          Math.min(at.getTime() + core.token.refreshTtlMs, Date.parse(i.connectionExpiresAt)),
        ),
      },
      at,
    );
    return {
      access_token: access,
      token_type: 'Bearer',
      expires_in: Math.max(0, Math.floor((accessExpiresAt - at.getTime()) / 1000)),
      refresh_token: refresh,
      scope: core.scope,
    };
  }

  async function codeGrant(f: URLSearchParams): Promise<HttpAnswer> {
    const code = f.get('code') ?? '';
    const redirectUri = f.get('redirect_uri') ?? '';
    const clientId = f.get('client_id') ?? '';
    const verifier = f.get('code_verifier') ?? '';
    if (code === '' || redirectUri === '' || clientId === '' || verifier === '') {
      return oauthError(
        400,
        'invalid_request',
        'code, redirect_uri, client_id and code_verifier are required.',
      );
    }
    const resource = f.get('resource');
    if (resource !== null && resource !== urls.resource) {
      return oauthError(400, 'invalid_target', 'resource is not this server.');
    }
    const repo = oauthStore(db);
    const at = core.now();
    const stored = await repo.codeByHash(sha256Hex(code));
    if (!stored) return invalidGrant();
    if (stored.usedAt !== null) {
      // a code shown twice: whatever came of the first time is cut off
      await repo.revokeByCode(stored.id, at);
      return invalidGrant();
    }
    if (Date.parse(stored.expiresAt) <= at.getTime()) return invalidGrant();
    const request = await repo.request(stored.requestId);
    if (!request || request.clientId !== clientId || request.redirectUri !== redirectUri) {
      return invalidGrant();
    }
    const verified =
      VERIFIER.test(verifier) &&
      constantTimeEqual(sha256Base64url(verifier), request.codeChallenge);
    const connection = verified
      ? await repo.liveConnection(stored.connectionId, stored.userId, at)
      : null;
    if (!verified || !connection) {
      // a wrong verifier burns the code; a connection that is not live is no reason to keep one
      await repo.markCodeUsed(stored.id, at);
      return invalidGrant();
    }
    const body = await db.transaction(async (tx) => {
      const t = oauthStore(tx);
      if (!(await t.markCodeUsed(stored.id, at))) return null; // lost the race: it was used
      return issue(
        t,
        {
          familyId: core.newId(),
          codeId: stored.id,
          connectionId: stored.connectionId,
          userId: stored.userId,
          clientId,
          connectionExpiresAt: connection.expiresAt,
        },
        at,
      );
    });
    if (!body) {
      await repo.revokeByCode(stored.id, at);
      return invalidGrant();
    }
    return json(200, body, NO_CACHE);
  }

  async function refreshGrant(f: URLSearchParams): Promise<HttpAnswer> {
    const presented = f.get('refresh_token') ?? '';
    const clientId = f.get('client_id') ?? '';
    if (presented === '' || clientId === '') {
      return oauthError(400, 'invalid_request', 'refresh_token and client_id are required.');
    }
    const resource = f.get('resource');
    if (resource !== null && resource !== urls.resource) {
      return oauthError(400, 'invalid_target', 'resource is not this server.');
    }
    const repo = oauthStore(db);
    const at = core.now();
    const row = await repo.tokenByHash(sha256Hex(presented));
    if (row?.kind !== 'refresh' || row.clientId !== clientId) return invalidGrant();
    if (row.resource !== urls.resource) return invalidGrant();
    if (row.revokedAt !== null || Date.parse(row.expiresAt) <= at.getTime()) return invalidGrant();

    const replay = async (): Promise<HttpAnswer> => {
      await repo.revokeFamily(row.familyId, at);
      return invalidGrant();
    };
    if (row.usedAt !== null) return replay();

    const connection = await repo.liveConnection(row.connectionId, row.userId, at);
    if (!connection) {
      await repo.revokeFamily(row.familyId, at);
      return invalidGrant();
    }
    const body = await db.transaction(async (tx) => {
      const t = oauthStore(tx);
      if (!(await t.markRefreshUsed(row.id, at))) return null; // someone else rotated it first
      return issue(
        t,
        {
          familyId: row.familyId,
          codeId: row.codeId,
          connectionId: row.connectionId,
          userId: row.userId,
          clientId,
          connectionExpiresAt: connection.expiresAt,
        },
        at,
      );
    });
    if (!body) return replay();
    return json(200, body, NO_CACHE);
  }

  return {
    async handle(form: URLSearchParams, address: string): Promise<HttpAnswer> {
      const clientId = form.get('client_id') ?? '';
      const limited = await tooMany(core, clientId, address);
      if (limited) return limited;
      for (const k of SINGLE) {
        if (form.getAll(k).length > 1)
          return oauthError(400, 'invalid_request', `${k} was sent twice.`);
      }
      if (clientId === '' || !(await core.clients.resolve(clientId))) {
        return oauthError(401, 'invalid_client', 'This client is not known.');
      }
      switch (form.get('grant_type')) {
        case 'authorization_code':
          return codeGrant(form);
        case 'refresh_token':
          return refreshGrant(form);
        case null:
          return oauthError(400, 'invalid_request', 'grant_type is required.');
        default:
          return oauthError(
            400,
            'unsupported_grant_type',
            'Use authorization_code or refresh_token.',
          );
      }
    },
  };
}
export type Token = ReturnType<typeof createToken>;

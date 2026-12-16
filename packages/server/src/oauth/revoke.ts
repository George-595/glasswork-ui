import { sha256Hex } from '../agents/hash.ts';
import { oauthStore } from '../agents/oauth-store.ts';
import { type HttpAnswer, json, NO_CACHE } from './answer.ts';
import type { OAuthCore } from './core.ts';
import { limitKey, TOKEN_LIMIT_PER_ADDRESS, TOKEN_LIMIT_PER_CLIENT } from './token.ts';

/* `POST /oauth/revoke` (RFC 7009): the token's whole family is revoked, and the answer is `200`
   whatever the token was (a stranger learns nothing about which tokens exist). A `client_id`
   that is sent must be the token's own. Cookies are never read; the limits are the token
   endpoint's, address and client, in the same counters. The connection itself stays: the person ends it in the app. */

export function createRevoke(core: OAuthCore) {
  return {
    async handle(form: URLSearchParams, address: string): Promise<HttpAnswer> {
      const clientId = form.get('client_id') ?? '';
      // by address alone as well, so varying `client_id` does not dodge the limit
      if (
        !(await core.hit(limitKey('token-address', address), TOKEN_LIMIT_PER_ADDRESS)) ||
        !(await core.hit(limitKey('token', clientId, address), TOKEN_LIMIT_PER_CLIENT))
      ) {
        return json(
          429,
          {
            error: 'temporarily_unavailable',
            error_description: 'Too many requests. Wait a minute.',
          },
          { ...NO_CACHE, 'retry-after': '60' },
        );
      }
      const presented = form.get('token') ?? '';
      if (presented !== '') {
        const repo = oauthStore(core.db);
        const row = await repo.tokenByHash(sha256Hex(presented));
        if (row && (clientId === '' || clientId === row.clientId)) {
          await repo.revokeFamily(row.familyId, core.now());
        }
      }
      return { status: 200, headers: { ...NO_CACHE, 'content-length': '0' }, body: null };
    },
  };
}

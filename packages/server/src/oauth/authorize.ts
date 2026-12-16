import { oauthStore } from '../agents/oauth-store.ts';
import { type HttpAnswer, page, redirect } from './answer.ts';
import { isLoopbackRedirect, redirectHostOf, redirectOk } from './clients.ts';
import type { OAuthCore } from './core.ts';
import { limitKey } from './token.ts';

/* `GET /oauth/authorize`. In order:

     1. the client and the redirect. A failure here is a PAGE, never a redirect: an unknown client
        or a redirect off the list must never be sent anywhere;
     2. from here on every error goes back to the redirect with `error`, `state` and `iss`
        (RFC 9207): a wrong `response_type`, a method that is not `S256`, a challenge that is not
        43 base64url characters, a doubled parameter or a `state` that is too long is
        `invalid_request`; a `resource` that is not this door's is `invalid_target`;
     3. a pending request is made (10 minutes) and the person goes to the app's consent page,
        where a sign-in gate runs first when there is no session.

   The route takes no session, so before anything is fetched or stored it is limited per address
   and per client and address (the token endpoint's own counters' shape): a client document
   fetch and a stored request cost something. Nothing of a request is logged. The page text is
   fixed. */

export const REQUEST_TTL_MS = 10 * 60_000;
export const AUTHORIZE_LIMIT_PER_CLIENT = 30;
export const AUTHORIZE_LIMIT_PER_ADDRESS = 60;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const STATE_MAX = 512;
const SINGLE = [
  'response_type',
  'client_id',
  'redirect_uri',
  'code_challenge',
  'code_challenge_method',
  'state',
  'scope',
  'resource',
] as const;

export const notAllowedPage = (): HttpAnswer =>
  page(400, 'Not allowed', 'This app is not allowed to connect.');

/** `redirect_uri` with the answer's parameters, `iss` always (RFC 9207). */
export function redirectWith(
  uri: string,
  issuer: string,
  params: Record<string, string | null>,
): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== null) u.searchParams.set(k, v);
  u.searchParams.set('iss', issuer);
  return u.toString();
}

/** What the consent page is told about a redirect: its host, and whether it leads back to the
    person's own computer. */
export function redirectFacts(redirectUri: string): { host: string; loopback: boolean } {
  return { host: redirectHostOf(redirectUri), loopback: isLoopbackRedirect(redirectUri) };
}

export function createAuthorize(core: OAuthCore) {
  return {
    async handle(query: URLSearchParams, address: string): Promise<HttpAnswer> {
      const asked = query.get('client_id') ?? '';
      if (
        !(await core.hit(limitKey('authorize-address', address), AUTHORIZE_LIMIT_PER_ADDRESS)) ||
        !(await core.hit(limitKey('authorize', asked, address), AUTHORIZE_LIMIT_PER_CLIENT))
      ) {
        return page(429, 'Too many requests', 'Too many requests. Wait a minute.', {
          'retry-after': '60',
        });
      }
      // a parameter given twice is ambiguous: no client or redirect is trusted from it
      for (const k of SINGLE) if (query.getAll(k).length > 1) return notAllowedPage();
      const clientId = query.get('client_id') ?? '';
      const redirectUri = query.get('redirect_uri') ?? '';
      const client = clientId === '' ? null : await core.clients.resolve(clientId);
      if (!client || redirectUri === '' || !redirectOk(client, redirectUri, core.redirectHosts)) {
        return notAllowedPage();
      }

      const state = query.get('state');
      const fail = (error: string, description: string): HttpAnswer =>
        redirect(
          redirectWith(redirectUri, core.urls.issuer, {
            error,
            error_description: description,
            state: state !== null && state.length <= STATE_MAX ? state : null,
          }),
        );

      if (query.get('response_type') !== 'code') {
        return fail('invalid_request', 'response_type must be code.');
      }
      if (query.get('code_challenge_method') !== 'S256') {
        return fail('invalid_request', 'code_challenge_method must be S256.');
      }
      const challenge = query.get('code_challenge') ?? '';
      if (!CHALLENGE.test(challenge)) {
        return fail('invalid_request', 'code_challenge must be 43 base64url characters.');
      }
      if (state !== null && state.length > STATE_MAX) {
        return fail('invalid_request', 'state is too long.');
      }
      const resource = query.get('resource');
      if (resource !== null && resource !== core.urls.resource) {
        return fail('invalid_target', 'resource is not this server.');
      }

      const at = core.now();
      const id = core.newId();
      await oauthStore(core.db).insertRequest(
        {
          id,
          clientId: client.clientId,
          clientName: client.clientName,
          redirectUri,
          state,
          codeChallenge: challenge,
          resource,
          expiresAt: new Date(at.getTime() + REQUEST_TTL_MS),
        },
        at,
      );
      const sep = core.urls.consent.includes('?') ? '&' : '?';
      return redirect(`${core.urls.consent}${sep}req=${encodeURIComponent(id)}`);
    },
  };
}

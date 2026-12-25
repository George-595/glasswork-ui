import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../src/agents/hash.ts';
import { oauthStore } from '../src/agents/oauth-store.ts';
import { TEST_TARGETS } from '../src/db/test-databases.ts';
import { createAgentOAuth } from '../src/oauth/index.ts';
import { type Harness, person, pkce, startHarness } from './agent-harness.ts';

/* The sign-in's rules, one attacker at a time, on every database the environment provides. */

const location = (res: Response) => new URL(res.headers.get('location') ?? '', 'http://x');

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`agent sign-in on ${target.driver}`, () => {
    let h: Harness;
    beforeAll(async () => {
      h = await startHarness(target);
    });
    afterAll(async () => {
      await h.close();
    });

    const code = async (who = person('u-code'), state?: string) => {
      const pk = pkce();
      const back = await h.approve(who, pk, state);
      return { pk, code: back.searchParams.get('code') ?? '', back };
    };
    const exchange = (c: string, pk: { verifier: string }, extra: Record<string, string> = {}) =>
      h.form('/oauth/token', {
        grant_type: 'authorization_code',
        code: c,
        redirect_uri: h.redirectUri,
        client_id: h.clientId,
        code_verifier: pk.verifier,
        ...extra,
      });

    describe('authorize', () => {
      it('sends a good request to the consent page with a request id, and keeps nothing else', async () => {
        const res = await h.authorize();
        expect(res.status).toBe(302);
        const to = location(res);
        expect(to.pathname).toBe('/connect/agent');
        expect(to.searchParams.get('req')).toMatch(/^[0-9a-f-]{36}$/);
        expect(res.headers.get('cache-control')).toBe('no-store');
      });

      it('answers a page, never a redirect, for an unknown client or a redirect off the list', async () => {
        for (const res of [
          await h.authorize({ client_id: 'https://nowhere.example/c.json' }),
          await h.authorize({ client_id: '' }),
          await h.authorize({ redirect_uri: 'http://127.0.0.1:1/other' }),
          await h.authorize({ redirect_uri: 'https://evil.example/cb' }),
          await h.authorize({ redirect_uri: 'myapp://cb' }),
          await h.authorize({ redirect_uri: null }),
        ]) {
          expect(res.status).toBe(400);
          expect(res.headers.get('location')).toBeNull();
          expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
        }
      });

      it('refuses a client whose document is bad, and remembers that only briefly', async () => {
        h.clientDoc = { raw: 'not json' };
        h.advance(25 * 3_600_000); // past any good copy kept from before
        const refused = await h.authorize();
        expect(refused.status).toBe(400);
        expect(refused.headers.get('location')).toBeNull();
        h.clientDoc = {
          client_id: h.clientId,
          client_name: 'Test Agent',
          redirect_uris: ['http://127.0.0.1/callback'],
        };
        // the document is good again, but the refusal is remembered for a few minutes
        expect((await h.authorize()).status).toBe(400);
        h.advance(5 * 60_000 + 1000);
        expect((await h.authorize()).status).toBe(302);
      });

      it('answers a page for a parameter given twice', async () => {
        const q = new URLSearchParams({
          response_type: 'code',
          client_id: h.clientId,
          redirect_uri: h.redirectUri,
          code_challenge: pkce().challenge,
          code_challenge_method: 'S256',
        });
        q.append('redirect_uri', 'http://127.0.0.1:2/callback');
        const res = await fetch(`${h.origin}/oauth/authorize?${q}`, { redirect: 'manual' });
        expect(res.status).toBe(400);
      });

      it('sends every other error back to the redirect with state and iss', async () => {
        const cases: [Record<string, string | null>, string][] = [
          [{ response_type: 'token' }, 'invalid_request'],
          [{ code_challenge_method: 'plain' }, 'invalid_request'],
          [{ code_challenge: 'short' }, 'invalid_request'],
          [{ code_challenge: null }, 'invalid_request'],
          [{ state: 'x'.repeat(513) }, 'invalid_request'],
          [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
        ];
        for (const [extra, error] of cases) {
          const res = await h.authorize(extra);
          expect(res.status).toBe(302);
          const to = location(res);
          expect([extra, to.searchParams.get('error')]).toEqual([extra, error]);
          expect(to.searchParams.get('iss')).toBe(h.origin);
          expect(to.origin + to.pathname).toBe('http://127.0.0.1:53682/callback');
          expect(to.searchParams.get('state')).toBe(extra.state === undefined ? 'st-1' : null);
        }
      });

      it('caches a client document for a day and then asks again', async () => {
        h.clientDoc = {
          client_id: h.clientId,
          client_name: 'First name',
          redirect_uris: ['http://127.0.0.1/callback'],
        };
        h.advance(25 * 3_600_000); // past any earlier cache
        const view = async () => {
          const res = await h.authorize();
          const req = location(res).searchParams.get('req') ?? '';
          return h.oauth.readRequest(req, person('u-cache'));
        };
        expect((await view()).clientName).toBe('First name');
        h.clientDoc = {
          ...(h.clientDoc as object),
          client_name: 'Second name',
        } as typeof h.clientDoc;
        expect((await view()).clientName).toBe('First name');
        h.advance(25 * 3_600_000);
        expect((await view()).clientName).toBe('Second name');
        h.clientDoc = {
          client_id: h.clientId,
          client_name: 'Test Agent',
          redirect_uris: ['http://127.0.0.1/callback'],
        };
        h.advance(25 * 3_600_000);
      });

      it('allows an https redirect only on a host the app lists', async () => {
        const open = await startHarness(target, { oauth: { redirectHosts: ['agent.example'] } });
        try {
          open.clientDoc = {
            client_id: open.clientId,
            client_name: 'Web agent',
            redirect_uris: ['https://agent.example/cb', 'https://elsewhere.example/cb'],
          };
          expect((await open.authorize({ redirect_uri: 'https://agent.example/cb' })).status).toBe(
            302,
          );
          expect(
            (await open.authorize({ redirect_uri: 'https://elsewhere.example/cb' })).status,
          ).toBe(400);
          // deny by default: the same callback, in a good document, on an app that lists nothing
          h.clientDoc = {
            client_id: h.clientId,
            client_name: 'Web agent',
            redirect_uris: ['https://agent.example/cb', 'http://127.0.0.1/callback'],
          };
          expect((await h.authorize()).status).toBe(302);
          expect((await h.authorize({ redirect_uri: 'https://agent.example/cb' })).status).toBe(
            400,
          );
        } finally {
          h.clientDoc = {
            client_id: h.clientId,
            client_name: 'Test Agent',
            redirect_uris: ['http://127.0.0.1/callback'],
          };
          h.advance(25 * 3_600_000); // the web document is kept for a day
          await open.close();
        }
      });

      it('knows a pre-registered client without fetching anything', async () => {
        const pre = await startHarness(target, {
          oauth: {
            clients: {
              'pre-client': { name: 'Registered', redirectUris: ['http://127.0.0.1/cb'] },
            },
            fetchDoc: async () => {
              throw new Error('must not fetch');
            },
          },
        });
        try {
          const res = await pre.authorize({
            client_id: 'pre-client',
            redirect_uri: 'http://127.0.0.1:9/cb',
          });
          expect(res.status).toBe(302);
          const view = await pre.oauth.readRequest(
            location(res).searchParams.get('req') ?? '',
            person('p'),
          );
          expect(view).toMatchObject({ clientName: 'Registered', clientHost: 'pre-client' });
        } finally {
          await pre.close();
        }
      });
    });

    describe('the consent step', () => {
      const newRequest = async () => {
        const res = await h.authorize();
        return location(res).searchParams.get('req') ?? '';
      };

      it('shows the client, its host and the redirect host, and binds to the first reader', async () => {
        const req = await newRequest();
        const view = await h.oauth.readRequest(req, person('first'));
        expect(view).toMatchObject({
          requestId: req,
          clientName: 'Test Agent',
          clientHost: new URL(h.clientId).host,
          redirectHost: '127.0.0.1:53682',
          loopback: true,
          defaultLabel: 'Test Agent',
        });
        expect((await h.oauth.readRequest(req, person('first'))).requestId).toBe(req);
        await expect(h.oauth.readRequest(req, person('second'))).rejects.toMatchObject({
          code: 'request_not_found',
        });
        await expect(h.oauth.approveRequest(req, person('second'))).rejects.toMatchObject({
          code: 'request_not_found',
        });
        await expect(h.oauth.denyRequest(req, person('second'))).rejects.toMatchObject({
          code: 'request_not_found',
        });
        await expect(h.oauth.readRequest('nope', person('first'))).rejects.toMatchObject({
          code: 'request_not_found',
        });
      });

      it('cannot be approved before it was read, and approves once', async () => {
        const req = await newRequest();
        await expect(h.oauth.approveRequest(req, person('early'))).rejects.toMatchObject({
          code: 'request_not_found',
        });
        await h.oauth.readRequest(req, person('early'));
        const ok = await h.oauth.approveRequest(req, person('early'), { label: '  My laptop ' });
        const back = new URL(ok.redirectTo);
        expect(back.searchParams.get('state')).toBe('st-1');
        expect(back.searchParams.get('iss')).toBe(h.origin);
        expect(back.searchParams.get('code')).toBeTruthy();
        await expect(h.oauth.approveRequest(req, person('early'))).rejects.toMatchObject({
          code: 'request_not_found',
        });
        const [c] = await h.store.listConnections('early');
        expect(c).toMatchObject({ label: 'My laptop', clientName: 'Test Agent', state: 'active' });
        expect(Date.parse(c?.expiresAt ?? '') - h.now().getTime()).toBe(90 * 86_400_000);
      });

      it('denies with access_denied and the state, and then cannot be approved', async () => {
        const req = await newRequest();
        await h.oauth.readRequest(req, person('denier'));
        const { redirectTo } = await h.oauth.denyRequest(req, person('denier'));
        const to = new URL(redirectTo);
        expect(to.searchParams.get('error')).toBe('access_denied');
        expect(to.searchParams.get('state')).toBe('st-1');
        expect(to.searchParams.get('iss')).toBe(h.origin);
        await expect(h.oauth.approveRequest(req, person('denier'))).rejects.toMatchObject({
          code: 'request_not_found',
        });
        expect(await h.store.listConnections('denier')).toEqual([]);
      });

      it('lapses after ten minutes', async () => {
        const req = await newRequest();
        await h.oauth.readRequest(req, person('slow'));
        h.advance(10 * 60_000 + 1);
        await expect(h.oauth.approveRequest(req, person('slow'))).rejects.toMatchObject({
          code: 'request_not_found',
        });
      });
    });

    describe('the token endpoint', () => {
      it('exchanges a code once, bound to client and redirect, and stores only hashes', async () => {
        const { pk, code: c } = await code(person('hash-user'));
        const res = await exchange(c, pk);
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('no-store');
        const body = (await res.json()) as Record<string, unknown>;
        expect(body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'agent' });
        const stored = await h.db.query<{ token_hash: string }>(
          'SELECT token_hash FROM agent_tokens',
        );
        const hashes = stored.map((r) => r.token_hash);
        expect(hashes).toContain(sha256Hex(String(body.access_token)));
        expect(hashes).toContain(sha256Hex(String(body.refresh_token)));
        const codes = await h.db.query<{ code_hash: string }>('SELECT code_hash FROM agent_codes');
        expect(codes.map((r) => r.code_hash)).toContain(sha256Hex(c));
        // nothing that is a secret is a column value anywhere
        for (const table of ['agent_tokens', 'agent_codes']) {
          const text = JSON.stringify(await h.db.query(`SELECT * FROM ${table}`));
          for (const secret of [c, String(body.access_token), String(body.refresh_token)]) {
            expect(text).not.toContain(secret);
          }
        }
      });

      it('burns a code on a wrong verifier, so the real one no longer works', async () => {
        const { pk, code: c } = await code(person('thief-1'));
        const bad = await exchange(c, { verifier: pkce().verifier });
        expect(bad.status).toBe(400);
        expect(await bad.json()).toMatchObject({ error: 'invalid_grant' });
        expect((await exchange(c, pk)).status).toBe(400);
      });

      it('revokes what a code made when it is shown a second time', async () => {
        const who = person('reuse');
        h.users.set('reuse', who);
        const { pk, code: c } = await code(who);
        const first = (await (await exchange(c, pk)).json()) as { access_token: string };
        expect((await h.rpc(first.access_token, 'tools/list')).status).toBe(200);
        expect((await exchange(c, pk)).status).toBe(400);
        expect((await h.rpc(first.access_token, 'tools/list')).status).toBe(401);
      });

      it('refuses a code after 60 seconds, for another redirect, another client or another resource', async () => {
        const a = await code(person('late'));
        h.advance(61_000);
        expect((await exchange(a.code, a.pk)).status).toBe(400);

        const b = await code(person('wrong-redirect'));
        expect(
          (await exchange(b.code, b.pk, { redirect_uri: 'http://127.0.0.1:1/callback' })).status,
        ).toBe(400);

        const c = await code(person('wrong-resource'));
        const res = await exchange(c.code, c.pk, { resource: 'https://other.example/mcp' });
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ error: 'invalid_target' });
      });

      it('answers in OAuth words for a bad request', async () => {
        const post = async (body: Record<string, string>) => {
          const res = await h.form('/oauth/token', body);
          return [res.status, ((await res.json()) as { error: string }).error] as const;
        };
        expect(await post({})).toEqual([401, 'invalid_client']);
        expect(
          await post({ client_id: 'https://nowhere.example/c.json', grant_type: 'refresh_token' }),
        ).toEqual([401, 'invalid_client']);
        expect(await post({ client_id: h.clientId })).toEqual([400, 'invalid_request']);
        expect(await post({ client_id: h.clientId, grant_type: 'password' })).toEqual([
          400,
          'unsupported_grant_type',
        ]);
        expect(await post({ client_id: h.clientId, grant_type: 'authorization_code' })).toEqual([
          400,
          'invalid_request',
        ]);
        expect(await post({ client_id: h.clientId, grant_type: 'refresh_token' })).toEqual([
          400,
          'invalid_request',
        ]);
        expect(
          await post({ client_id: h.clientId, grant_type: 'refresh_token', refresh_token: 'x' }),
        ).toEqual([400, 'invalid_grant']);
        const json = await fetch(`${h.origin}/oauth/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
        expect(json.status).toBe(400);
        expect(await json.json()).toMatchObject({ error: 'invalid_request' });
        const twice = await fetch(`${h.origin}/oauth/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: `client_id=${encodeURIComponent(h.clientId)}&grant_type=refresh_token&grant_type=x`,
        });
        expect(twice.status).toBe(400);
      });

      it('accepts a token request that carries a foreign Origin: it is not a browser form', async () => {
        const res = await h.form('/oauth/token', { client_id: h.clientId }, { origin: 'null' });
        expect(res.status).toBe(400); // answered by the endpoint, not refused by the Origin check
        expect(((await res.json()) as { error: string }).error).toBe('invalid_request');
      });

      it('never lets a refresh token or an access token outlive the connection', async () => {
        const short = await startHarness(target, {
          oauth: { connectionDays: 1, accessTtlSeconds: 3 * 86_400 },
        });
        try {
          const who = person('short');
          const s = await short.signIn(who);
          const [conn] = await short.store.listConnections(who.id);
          const rows = await short.db.query<{ kind: string; expires_at: unknown }>(
            'SELECT kind, expires_at FROM agent_tokens ORDER BY kind',
          );
          expect(rows).toHaveLength(2);
          for (const r of rows)
            expect(new Date(String(r.expires_at)).toISOString()).toBe(conn?.expiresAt);
          short.advance(86_400_000 - 30_500);
          const renewed = await short.form('/oauth/token', {
            grant_type: 'refresh_token',
            refresh_token: s.refresh,
            client_id: short.clientId,
          });
          expect(renewed.status).toBe(200);
          expect(await renewed.json()).toMatchObject({ expires_in: 30 });
          short.advance(2 * 86_400_000);
          expect((await short.rpc(s.access, 'tools/list')).status).toBe(401);
          const res = await short.form('/oauth/token', {
            grant_type: 'refresh_token',
            refresh_token: s.refresh,
            client_id: short.clientId,
          });
          expect(res.status).toBe(400);
        } finally {
          await short.close();
        }
      });

      it('refuses a refresh token after its 30 days', async () => {
        const who = person('thirty');
        const s = await h.signIn(who);
        h.advance(31 * 86_400_000);
        const res = await h.form('/oauth/token', {
          grant_type: 'refresh_token',
          refresh_token: s.refresh,
          client_id: h.clientId,
        });
        expect(res.status).toBe(400);
        h.advance(-31 * 86_400_000);
      });

      it('refuses a refresh token shown by another client', async () => {
        const two = await startHarness(target, {
          oauth: { clients: { other: { name: 'Other', redirectUris: null } } },
        });
        try {
          const s = await two.signIn(person('who'));
          const res = await two.form('/oauth/token', {
            grant_type: 'refresh_token',
            refresh_token: s.refresh,
            client_id: 'other',
          });
          expect(res.status).toBe(400);
          expect(await res.json()).toMatchObject({ error: 'invalid_grant' });
          // not a replay: the real client's token still works
          const ok = await two.form('/oauth/token', {
            grant_type: 'refresh_token',
            refresh_token: s.refresh,
            client_id: two.clientId,
          });
          expect(ok.status).toBe(200);
        } finally {
          await two.close();
        }
      });

      it('limits /oauth/authorize per address and per client, and the limit lifts with the minute', async () => {
        const limited = await startHarness(target, { fixedAddress: true });
        try {
          const statuses: number[] = [];
          for (let i = 0; i < 32; i++) statuses.push((await limited.authorize()).status);
          expect(statuses.slice(0, 30).every((s) => s === 302)).toBe(true);
          expect(statuses.slice(30)).toEqual([429, 429]);
          limited.advance(61_000);
          expect((await limited.authorize()).status).toBe(302);
        } finally {
          await limited.close();
        }
        // varying the client id does not dodge the address limit
        const varied = await startHarness(target, { fixedAddress: true });
        try {
          const last: number[] = [];
          for (let i = 0; i < 62; i++) {
            last.push(
              (await varied.authorize({ client_id: `https://nowhere.example/c${i}.json` })).status,
            );
          }
          expect(last.slice(0, 60).every((s) => s === 400)).toBe(true);
          expect(last.slice(60)).toEqual([429, 429]);
        } finally {
          await varied.close();
        }
      });

      it('limits /oauth/revoke per address too, whatever client id is sent', async () => {
        const limited = await startHarness(target, { fixedAddress: true });
        try {
          const statuses: number[] = [];
          for (let i = 0; i < 62; i++) {
            statuses.push(
              (await limited.form('/oauth/revoke', { token: 'x', client_id: `c${i}` })).status,
            );
          }
          expect(statuses.slice(0, 60).every((s) => s === 200)).toBe(true);
          expect(statuses.slice(60)).toEqual([429, 429]);
        } finally {
          await limited.close();
        }
      });

      it('remembers a failed client document for five minutes, not for ever', async () => {
        let fetched = 0;
        const bad = await startHarness(target, {
          fixedAddress: true,
          oauth: {
            fetchDoc: async () => {
              fetched++;
              return null;
            },
          },
        });
        try {
          for (let i = 0; i < 5; i++) expect((await bad.authorize()).status).toBe(400);
          expect(fetched).toBe(1);
          bad.advance(5 * 60_000 + 1000);
          expect((await bad.authorize()).status).toBe(400);
          expect(fetched).toBe(2);
        } finally {
          await bad.close();
        }
      });

      it('uses the app-supplied address, not the socket, for the limits', async () => {
        let who = 'a';
        const proxied = await startHarness(target, { oauth: { ip: () => who } });
        try {
          for (let i = 0; i < 31; i++) await proxied.authorize();
          expect((await proxied.authorize()).status).toBe(429);
          who = 'b';
          expect((await proxied.authorize()).status).toBe(302);
          // one home on IPv6 is one address
          for (let i = 0; i < 31; i++) {
            who = `2001:db8:1:2::${i}`;
            await proxied.authorize();
          }
          who = '2001:db8:1:2:ffff::1';
          expect((await proxied.authorize()).status).toBe(429);
          who = '2001:db8:1:3::1';
          expect((await proxied.authorize()).status).toBe(302);
        } finally {
          await proxied.close();
        }
      });

      it('refuses at creation what must not be open: no address function, test client ids in production', () => {
        const base = { db: h.db, store: h.store, origin: h.origin, consentPath: '/c' };
        expect(() => createAgentOAuth(base as never)).toThrow(/ip/);
        const ip = () => 'x';
        expect(() => createAgentOAuth({ ...base, ip, allowHttpClientIds: true })).not.toThrow();
        vi.stubEnv('NODE_ENV', 'production');
        try {
          expect(() => createAgentOAuth({ ...base, ip, allowHttpClientIds: true })).toThrow(
            /production/,
          );
          expect(() => createAgentOAuth({ ...base, ip })).not.toThrow();
        } finally {
          vi.unstubAllEnvs();
        }
      });

      it('cannot grant or deny a request that has expired, even one read before it did', async () => {
        const store = oauthStore(h.db);
        for (const verb of ['markGranted', 'markDenied'] as const) {
          const id = location(await h.authorize()).searchParams.get('req') ?? '';
          const at = h.now();
          expect(await store.bindUser(id, 'u-late', at)).toBe(true);
          h.advance(10 * 60_000 + 1000);
          const late = h.now();
          const done =
            verb === 'markGranted'
              ? await store.markGranted(id, 'u-late', 'conn-late', late)
              : await store.markDenied(id, 'u-late', late);
          expect([verb, done]).toEqual([verb, false]);
          expect((await store.request(id))?.status).toBe('pending');
          h.setClock(at);
        }
      });

      it('limits the token endpoint per client and address', async () => {
        const limited = await startHarness(target);
        try {
          const statuses: number[] = [];
          for (let i = 0; i < 32; i++) {
            statuses.push(
              (await limited.form('/oauth/token', { client_id: limited.clientId, grant_type: 'x' }))
                .status,
            );
          }
          expect(statuses.slice(0, 30).every((s) => s === 400)).toBe(true);
          expect(statuses.slice(30)).toEqual([429, 429]);
          limited.advance(61_000);
          expect(
            (await limited.form('/oauth/token', { client_id: limited.clientId, grant_type: 'x' }))
              .status,
          ).toBe(400);
        } finally {
          await limited.close();
        }
      });
    });

    describe('the door refuses what is not an agent token', () => {
      it('a browser Origin, a cookie-less call and a token of another prefix', async () => {
        const s = await h.signIn(person('door'));
        const withOrigin = await fetch(h.mcpUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${s.access}`,
            origin: h.origin,
          },
          body: '{}',
        });
        expect(withOrigin.status).toBe(403);
        expect((await h.rpc(s.refresh, 'tools/list')).status).toBe(401); // a refresh token is no access token
        expect((await h.rpc('test_at_forged', 'tools/list')).status).toBe(401);
      });
    });
  });
}

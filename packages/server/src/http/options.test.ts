/* The options and fixes reconciled from the apps that copied this layer (docs/SERVER-PACKAGE.md,
   section 4): each row of that table is proved here or beside its module. */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Logger, silentLogger } from '../log/logger.ts';
import { standardPolicy } from './authorize.ts';
import { HttpError } from './errors.ts';
import { createInternalGet } from './internal.ts';
import { sendJson } from './json.ts';
import { matchPath } from './router.ts';
import {
  contentSecurityPolicy,
  HSTS,
  HSTS_SUBDOMAINS,
  inlineScriptHashes,
  relayConnectSources,
  securityHeaders,
} from './security-headers.ts';
import { createApiServer, isRouted } from './server.ts';
import type { ApiDeps, AuthorizePolicy, Principal, Route } from './types.ts';

const admin: Principal = { id: 'u1', name: 'A', email: 'a@example.test', role: 'admin' };
const viewer: Principal = { id: 'u2', name: 'V', email: 'v@example.test', role: 'viewer' };

let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

async function start(deps: Partial<ApiDeps> & { routes: Route[] }): Promise<string> {
  const made = createApiServer({
    settings: { allowedOrigins: ['https://app.example.test'], publicHosts: [] },
    authenticate: async (cookie) => (cookie?.includes('admin') ? admin : cookie ? viewer : null),
    log: silentLogger,
    ...deps,
  });
  server = made;
  await new Promise<void>((r) => made.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(made.address() as AddressInfo).port}`;
}

const echo = (path: string, extra: Partial<Route> = {}): Route => ({
  method: 'GET',
  path,
  auth: 'public',
  handler: async (ctx) => sendJson(ctx.res, 200, { ok: true, params: ctx.params }),
  ...extra,
});

describe('router', () => {
  it('a splat segment captures the rest of the path, decoded, at least one segment', () => {
    expect(matchPath('/api/files/raw/*path', '/api/files/raw/a/b%20c.txt')).toEqual({
      path: 'a/b c.txt',
    });
    expect(matchPath('/api/v/:id/*rest', '/api/v/7/x/y')).toEqual({ id: '7', rest: 'x/y' });
    expect(matchPath('/api/files/raw/*path', '/api/files/raw')).toBeNull();
    expect(matchPath('/api/files/raw/*path', '/api/files/raw/a//b')).toBeNull();
    expect(matchPath('/api/files/raw/*path', '/api/files/raw/%zz')).toBeNull();
    expect(matchPath('/api/x', '/api/x')).toEqual({});
  });

  it('refuses a foreign Origin on a POST unless the route says anyOrigin', async () => {
    const base = await start({
      routes: [
        echo('/api/strict', { method: 'POST' }),
        echo('/api/open', { method: 'POST', anyOrigin: true }),
      ],
    });
    const post = (p: string, origin: string) =>
      fetch(`${base}${p}`, { method: 'POST', headers: { origin } });
    expect((await post('/api/strict', 'https://evil.example')).status).toBe(403);
    expect((await post('/api/strict', 'https://app.example.test')).status).toBe(200);
    expect((await post('/api/open', 'null')).status).toBe(200);
  });

  it('asks the authorize policy, standard by default', async () => {
    const base = await start({
      routes: [echo('/api/me', { auth: 'user' }), echo('/api/admin', { auth: 'admin' })],
    });
    const get = (p: string, cookie?: string) =>
      fetch(`${base}${p}`, cookie ? { headers: { cookie } } : {});
    expect((await get('/api/me')).status).toBe(401);
    expect((await get('/api/me', 'sid=viewer')).status).toBe(200);
    expect((await get('/api/admin', 'sid=viewer')).status).toBe(403);
    expect((await get('/api/admin', 'sid=admin')).status).toBe(200);
  });

  it('an app policy can add a level and a gate; it sees the route and the principal', async () => {
    const seen: string[] = [];
    const policy: AuthorizePolicy = (route, principal) => {
      seen.push(`${String(route.auth)}:${principal?.role ?? '-'}`);
      if ((route.auth as string) !== 'manager') return standardPolicy(route, principal);
      if (principal?.role !== 'admin') throw new HttpError(403, 'forbidden', 'Managers only.');
    };
    const base = await start({
      authorize: policy,
      routes: [echo('/api/stock', { auth: 'manager' as Route['auth'] })],
    });
    expect((await fetch(`${base}/api/stock`, { headers: { cookie: 'v' } })).status).toBe(403);
    expect((await fetch(`${base}/api/stock`, { headers: { cookie: 'admin' } })).status).toBe(200);
    expect(seen).toEqual(['manager:viewer', 'manager:admin']);
  });

  it('the standard policy fails closed on a level it does not know', () => {
    const route = echo('/x', { auth: 'manager' as Route['auth'] });
    expect(() => standardPolicy(route, admin)).toThrow(HttpError);
    expect(() => standardPolicy(route, null)).toThrow(/Sign in/);
  });
});

describe('server', () => {
  it('routes /api and the app prefixes, never other paths', () => {
    expect(isRouted('/api')).toBe(true);
    expect(isRouted('/api/x')).toBe(true);
    expect(isRouted('/apix')).toBe(false);
    expect(isRouted('/s/abc')).toBe(false);
    expect(isRouted('/s/abc', ['/s/'])).toBe(true);
    expect(isRouted('/s', ['/s/'])).toBe(true);
    expect(isRouted('/.well-known/oauth-authorization-server', ['/.well-known/oauth-'])).toBe(true);
    expect(isRouted('/.well-known/security.txt', ['/.well-known/oauth-'])).toBe(false);
  });

  it('answers a routed prefix from the routes, not the static handler', async () => {
    let staticAsked = 0;
    const base = await start({
      routedPrefixes: ['/s/'],
      routes: [echo('/s/:slug')],
      serveStatic: async () => {
        staticAsked += 1;
        return false;
      },
    });
    const res = await fetch(`${base}/s/hello`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, params: { slug: 'hello' } });
    expect(staticAsked).toBe(0);
  });
});

describe('security headers', () => {
  it('needs no hash for a JSON data block, only for a script that runs', () => {
    const html = '<script type="application/ld+json">{"@type":"Person"}</script><script>1</script>';
    expect(inlineScriptHashes(html)).toHaveLength(1);
  });

  it('names worker-src and the extra connect sources', () => {
    const csp = contentSecurityPolicy([], { connect: ['wss://relay.example.test'] });
    expect(csp).toContain("worker-src 'self'");
    expect(csp).toContain("connect-src 'self' wss://relay.example.test");
    expect(relayConnectSources('https://relay.example.test/x')).toEqual([
      'wss://relay.example.test',
    ]);
    expect(relayConnectSources('http://localhost:9000')).toEqual(['ws://localhost:9000']);
    expect(relayConnectSources('not a url')).toEqual([]);
  });

  it('HSTS for subdomains only when asked', () => {
    expect(securityHeaders({ hsts: true })['strict-transport-security']).toBe(HSTS);
    expect(
      securityHeaders({ hsts: { includeSubDomains: true } })['strict-transport-security'],
    ).toBe(HSTS_SUBDOMAINS);
    expect(securityHeaders({})['strict-transport-security']).toBeUndefined();
  });
});

describe('internal GET', () => {
  const cookieRoute: Route = {
    method: 'GET',
    path: '/api/cookie',
    auth: 'public',
    handler: async (ctx) => sendJson(ctx.res, 200, { cookie: ctx.req.headers.cookie ?? null }),
  };
  const deps = { routes: [cookieRoute], settings: { allowedOrigins: [], publicHosts: [] } };
  const context = { requestId: 'r', log: silentLogger, startedAt: 0 };

  it("forwards the signed-in caller's cookie, never a signed-out one's", async () => {
    const real = { headers: { cookie: 'sid=abc' }, socket: undefined } as never;
    const signedIn = await createInternalGet(deps, real, admin, context)('/api/cookie');
    expect(signedIn.body).toEqual({ cookie: 'sid=abc' });
    const signedOut = await createInternalGet(deps, real, null, context)('/api/cookie');
    expect(signedOut.body).toEqual({ cookie: null });
  });

  it("runs the app's own authorize policy, as the browser's call would", async () => {
    const userRoute: Route = {
      method: 'GET',
      path: '/api/mine',
      auth: 'user',
      handler: async (ctx) => sendJson(ctx.res, 200, { ok: true }),
    };
    // a must-change-password style gate: refuses every user route to this caller
    const refuseViewers: AuthorizePolicy = (route, principal) => {
      standardPolicy(route, principal);
      if (principal?.role === 'viewer' && route.auth !== 'public')
        throw new HttpError(403, 'forbidden', 'Change your password first.');
    };
    const real = { headers: {}, socket: undefined } as never;
    const withPolicy = { ...deps, routes: [userRoute], authorize: refuseViewers };
    expect((await createInternalGet(withPolicy, real, viewer, context)('/api/mine')).status).toBe(
      403,
    );
    expect((await createInternalGet(withPolicy, real, admin, context)('/api/mine')).status).toBe(
      200,
    );
  });
});

describe('the request line', () => {
  it('a built file that was sent is a debug line; a missing one and a page are info', async () => {
    const seen: string[] = [];
    const write = (level: string) => (msg: string, fields?: Record<string, unknown>) => {
      if (msg === 'request') seen.push(`${level} ${fields?.path}`);
    };
    const log: Logger = {
      ...silentLogger,
      debug: write('debug'),
      info: write('info'),
      child: () => log,
    };
    const base = await start({
      log,
      routes: [echo('/api/x')],
      serveStatic: async (req, res) => {
        if (req.url !== '/assets/a.js') return false;
        res.end('1');
        return true;
      },
    });
    for (const path of ['/assets/a.js', '/assets/gone.js', '/api/x'])
      await (await fetch(base + path)).text();
    await vi.waitFor(() =>
      expect(seen).toEqual(['debug /assets/a.js', 'info /assets/gone.js', 'info /api/x']),
    );
  });
});

/* `securityDefaults`: the security headers on every response, not only the page, one test per kind of
   response. Off unless an app turns it on. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { type IncomingHttpHeaders, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { silentLogger } from '../log/logger.ts';
import { sendJson } from './json.ts';
import { HSTS, HSTS_SUBDOMAINS, PERMISSIONS_POLICY } from './security-headers.ts';
import { createApiServer } from './server.ts';
import { openSse } from './sse.ts';
import { createStaticHandler } from './static.ts';
import type { ApiDeps, Route } from './types.ts';

const MINIMAL = "default-src 'none'; frame-ancestors 'none'";
const OWN_CSP = "default-src 'none'; sandbox";

const route = (path: string, handler: Route['handler'], extra: Partial<Route> = {}): Route => ({
  method: 'GET',
  path,
  auth: 'public',
  handler,
  ...extra,
});

const routes: Route[] = [
  route('/api/json', async (ctx) => sendJson(ctx.res, 200, { ok: true })),
  route('/api/me', async (ctx) => sendJson(ctx.res, 200, { ok: true }), { auth: 'user' }),
  route('/api/write', async (ctx) => sendJson(ctx.res, 200, { ok: true }), {
    method: 'POST',
    input: { none: true },
  }),
  route('/api/boom', async () => {
    throw new Error('boom');
  }),
  route('/api/away', async (ctx) => {
    ctx.res.writeHead(302, { location: '/elsewhere' });
    ctx.res.end();
  }),
  route('/api/empty', async (ctx) => {
    ctx.res.statusCode = 204;
    ctx.res.end();
  }),
  route('/api/file', async (ctx) => {
    ctx.res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Security-Policy': OWN_CSP,
      'Referrer-Policy': 'same-origin',
    });
    ctx.res.end('a file');
  }),
  route('/api/flat', async (ctx) => {
    ctx.res.writeHead(200, ['content-type', 'application/json', 'x-frame-options', 'SAMEORIGIN']);
    ctx.res.end('{}');
  }),
  route('/api/events', async (ctx) => openSse(ctx.req, ctx.res).close()),
];

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
}

let root: string;
const servers: Server[] = [];

async function start(extra: Partial<ApiDeps> = {}) {
  const server = createApiServer({
    settings: { allowedOrigins: ['https://app.example.test'], publicHosts: [] },
    routes,
    authenticate: async () => null,
    log: silentLogger,
    serveStatic: createStaticHandler({ root }),
    ...extra,
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return (path: string, opts: { method?: string; headers?: Record<string, string> } = {}) =>
    new Promise<Reply>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, ...opts }, (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
      });
      req.on('error', reject);
      req.end();
    });
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'security-defaults-'));
  await writeFile(join(root, 'index.html'), '<!doctype html><title>x</title>');
  await writeFile(join(root, 'sw.js'), 'self.onfetch = () => {};');
  await writeFile(join(root, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
});
afterAll(async () => {
  for (const s of servers) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
  await rm(root, { recursive: true, force: true });
});

function expectDefaults(headers: IncomingHttpHeaders): void {
  expect(headers['strict-transport-security']).toBe(HSTS);
  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['referrer-policy']).toBe('no-referrer');
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['permissions-policy']).toBe(PERMISSIONS_POLICY);
}

describe('securityDefaults', () => {
  let ask: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    ask = await start({ securityDefaults: { hsts: true } });
  });

  it.each([
    ['JSON', 200, '/api/json', {}],
    ['401', 401, '/api/me', {}],
    ['403, a host not listed', 403, '/api/json', { headers: { host: 'x.example.org' } }],
    [
      '403, another origin',
      403,
      '/api/write',
      { method: 'POST', headers: { origin: 'https://x.example.org' } },
    ],
    ['404', 404, '/api/nothing', {}],
    ['405', 405, '/api/write', {}],
    ['500', 500, '/api/boom', {}],
    ['a redirect', 302, '/api/away', {}],
    ['a 204 with no head written by hand', 204, '/api/empty', {}],
    ['a missing static file', 404, '/nothing.js', {}],
    ['a refused static path', 400, '/%00', {}],
    ['a request target the server cannot parse', 400, '//', {}],
  ] as const)(
    '%s (%i): every header, and the minimal policy',
    async (_name, status, path, opts) => {
      const res = await ask(path, opts);
      expect(res.status).toBe(status);
      expectDefaults(res.headers);
      expect(res.headers['content-security-policy']).toBe(MINIMAL);
    },
  );

  it('a script, an image, an event stream and a 304 get no policy', async () => {
    // a service worker is governed by the policy of its own response
    const script = await ask('/sw.js');
    const again = await ask('/sw.js', {
      headers: { 'if-none-match': String(script.headers.etag) },
    });
    expect(again.status).toBe(304);
    for (const res of [script, again, await ask('/icon.svg'), await ask('/api/events')]) {
      expectDefaults(res.headers);
      expect(res.headers['content-security-policy']).toBeUndefined();
    }
  });

  it('the page keeps its own policy', async () => {
    const res = await ask('/');
    expectDefaults(res.headers);
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
  });

  it('a header the response sets itself wins, however it is written', async () => {
    const file = await ask('/api/file');
    expect(file.headers['content-security-policy']).toBe(OWN_CSP);
    expect(file.headers['referrer-policy']).toBe('same-origin');
    expect(file.headers['x-frame-options']).toBe('DENY');
    const flat = await ask('/api/flat');
    expect(flat.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(flat.headers['content-security-policy']).toBe(MINIMAL);
  });

  it('covers what the shield answers', async () => {
    const shielded = await start({
      securityDefaults: { hsts: true },
      shield: (_req, res) => {
        res.writeHead(429, { 'content-type': 'text/plain' });
        res.end('slow down');
        return true;
      },
    });
    const res = await shielded('/anything');
    expectDefaults(res.headers);
    expect(res.headers['content-security-policy']).toBe(MINIMAL);
  });

  it('sends HSTS only when asked, for subdomains only when asked', async () => {
    const plain = await start({ securityDefaults: { hsts: false } });
    const res = await plain('/api/json');
    expect(res.headers['strict-transport-security']).toBeUndefined();
    expect(res.headers['x-frame-options']).toBe('DENY');
    const wide = await start({ securityDefaults: { hsts: { includeSubDomains: true } } });
    expect((await wide('/api/json')).headers['strict-transport-security']).toBe(HSTS_SUBDOMAINS);
  });

  it('is off unless asked for', async () => {
    const off = await start();
    const res = await off('/api/json');
    for (const name of [
      'strict-transport-security',
      'x-frame-options',
      'referrer-policy',
      'permissions-policy',
      'content-security-policy',
    ]) {
      expect(res.headers[name]).toBeUndefined();
    }
  });
});

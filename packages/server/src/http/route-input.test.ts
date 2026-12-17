import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger } from '../log/logger.ts';
import { sendJson } from './json.ts';
import { assertRouteInputs, defineRoute } from './route-input.ts';
import { createApiServer } from './server.ts';
import type { Route } from './types.ts';

const noop = async () => {};

describe('assertRouteInputs', () => {
  it('passes a GET with no input and every declared form on a mutating route', () => {
    expect(() =>
      assertRouteInputs([
        { method: 'GET', path: '/a', auth: 'public', handler: noop },
        { method: 'POST', path: '/b', auth: 'user', input: { none: true }, handler: noop },
        {
          method: 'PUT',
          path: '/c',
          auth: 'user',
          input: { json: { type: 'object' } },
          handler: noop,
        },
        {
          method: 'PATCH',
          path: '/d',
          auth: 'user',
          input: { custom: 'a raw upload read by the handler' },
          handler: noop,
        },
      ]),
    ).not.toThrow();
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)(
    'throws for a %s with no input',
    (method) => {
      expect(() =>
        assertRouteInputs([{ method, path: '/x', auth: 'user', handler: noop }]),
      ).toThrow(new RegExp(`${method} /x: declare input`));
    },
  );

  it('throws for a custom reason under 12 characters, and lists every problem', () => {
    const routes: Route[] = [
      {
        method: 'POST',
        path: '/short',
        auth: 'user',
        input: { custom: 'raw body' },
        handler: noop,
      },
      { method: 'DELETE', path: '/none', auth: 'user', handler: noop },
    ];
    expect(() => assertRouteInputs(routes)).toThrow(/POST \/short: custom input needs a reason/);
    expect(() => assertRouteInputs(routes)).toThrow(/DELETE \/none: declare input/);
  });
});

let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

async function start(routes: Route[]): Promise<string> {
  const made = createApiServer({
    settings: { allowedOrigins: [], publicHosts: [] },
    authenticate: async (cookie) =>
      cookie ? { id: 'u', name: 'U', email: 'u@example.test', role: 'viewer' } : null,
    log: silentLogger,
    routes,
  });
  server = made;
  await new Promise<void>((r) => made.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(made.address() as AddressInfo).port}`;
}

const post = (url: string, body: string, headers: Record<string, string> = {}) =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: 'sid=1', ...headers },
    body,
  });

describe('Route.input in the router', () => {
  const schema = {
    type: 'object',
    properties: { name: { type: 'string', maxLength: 5 }, n: { type: 'integer' } },
    required: ['name'],
  } as const;
  const routes: Route[] = [
    defineRoute({
      method: 'POST',
      path: '/api/json',
      auth: 'user',
      input: { json: schema },
      handler: async (ctx) => {
        const name: string = ctx.body.name; // typed from the schema
        sendJson(ctx.res, 200, { ok: true, name, body: ctx.body });
      },
    }),
    defineRoute({
      method: 'POST',
      path: '/api/small',
      auth: 'user',
      input: { json: schema, maxBytes: 20 },
      handler: async (ctx) => sendJson(ctx.res, 200, { ok: true }),
    }),
    defineRoute({
      method: 'POST',
      path: '/api/none',
      auth: 'user',
      input: { none: true },
      handler: async (ctx) => sendJson(ctx.res, 200, { ok: true, body: ctx.body ?? null }),
    }),
  ];

  it('validates a JSON body and passes the checked value as ctx.body', async () => {
    const base = await start(routes);
    const res = await post(`${base}/api/json`, '{"name":"ann","extra":1}');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, name: 'ann', body: { name: 'ann' } });
  });

  it('answers 400 invalid_body with the validation message', async () => {
    const base = await start(routes);
    const missing = await post(`${base}/api/json`, '{}');
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({
      error: { code: 'invalid_body', message: 'name: is required' },
    });
    const long = await post(`${base}/api/json`, '{"name":"toolong"}');
    expect(await long.json()).toMatchObject({
      error: { code: 'invalid_body', message: 'name: must be at most 5 characters' },
    });
    const notObject = await post(`${base}/api/json`, '[1]');
    expect(await notObject.json()).toMatchObject({
      error: { code: 'invalid_body', message: 'input: must be an object' },
    });
  });

  it('refuses before reading: 401 first, and the default and custom limits apply', async () => {
    const base = await start(routes);
    const anon = await fetch(`${base}/api/json`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not json',
    });
    expect(anon.status).toBe(401);
    const big = await post(`${base}/api/small`, JSON.stringify({ name: 'a', pad: 'x'.repeat(40) }));
    expect(big.status).toBe(413);
    const wrongType = await post(`${base}/api/json`, '{"name":"a"}', {
      'content-type': 'text/plain',
    });
    expect(wrongType.status).toBe(415);
  });

  it('never reads a body for { none: true }', async () => {
    const base = await start(routes);
    const res = await post(`${base}/api/none`, 'not json at all');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, body: null });
  });
});

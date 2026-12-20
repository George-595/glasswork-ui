import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { fileResult } from '../http/file.ts';
import { createApiServer } from '../http/server.ts';
import type { Principal } from '../http/types.ts';
import { silentLogger } from '../log/logger.ts';
import { dateTime } from '../schema.ts';
import { type Action, defineAction, fileOutput } from './define.ts';
import { actionRoutes } from './http.ts';
import { createActionRegistry, type RegistryOptions } from './registry.ts';

/* The web reply by the output's form (docs/CONTRACT.md 1b), the output check, and the query
   refusals at define time. */

const roleRank = { viewer: 0, editor: 1, admin: 2 } as Record<string, number>;
const viewer: Principal = { id: 'u1', name: 'V', email: 'v@example.test', role: 'viewer' };

const base = { effect: 'read', role: 'viewer', input: { type: 'object' } } as const;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const objectForm = defineAction({
  ...base,
  name: 'object_form',
  title: 'Object form',
  description: 'An object output whose result also carries ok: false.',
  http: { method: 'GET', path: '/api/object' },
  output: {
    type: 'object',
    properties: { count: { type: 'integer' }, at: dateTime() },
    required: ['count'],
  },
  // `ok` is not declared, so the type allows it only as an extra the runtime must not trust
  run: async () => ({ count: 2, ok: false }) as { count: number; at?: string },
});
const unionForm = defineAction({
  ...base,
  name: 'union_form',
  title: 'Union form',
  description: 'An anyOf of two objects.',
  http: { method: 'GET', path: '/api/union' },
  output: {
    anyOf: [
      {
        type: 'object',
        properties: { items: { type: 'array', items: { type: 'string' } } },
        required: ['items'],
      },
      { type: 'object', properties: { total: { type: 'integer' } }, required: ['total'] },
    ],
  },
  run: async () => ({ total: 3 }),
});
const valueForm = defineAction({
  ...base,
  name: 'value_form',
  title: 'Value form',
  description: 'An array.',
  http: { method: 'GET', path: '/api/value' },
  output: { type: 'array', items: { type: 'string' } },
  run: async () => ['a', 'b'],
});
const nullForm = defineAction({
  ...base,
  name: 'null_form',
  title: 'Null form',
  description: 'A nullable string.',
  http: { method: 'GET', path: '/api/null' },
  output: { anyOf: [{ type: 'string' }, { type: 'null' }] },
  run: async () => null,
});
const noOutputUndefined = defineAction({
  ...base,
  name: 'none_undefined',
  title: 'None',
  description: 'No output, no result.',
  http: { method: 'GET', path: '/api/none' },
  run: async () => undefined,
});
const noOutputOk = defineAction({
  ...base,
  name: 'none_ok_false',
  title: 'None ok',
  description: 'No output; the result has its own ok.',
  http: { method: 'GET', path: '/api/none-ok' },
  run: async () => ({ ok: false, x: 1 }),
});
const noOutputValue = defineAction({
  ...base,
  name: 'none_value',
  title: 'None value',
  description: 'No output; a bare value.',
  http: { method: 'GET', path: '/api/none-value' },
  run: async () => [1, 2],
});
const declaredButUndefined = defineAction({
  ...base,
  name: 'declared_undefined',
  title: 'Declared',
  description: 'Declares an object and returns nothing.',
  http: { method: 'GET', path: '/api/declared-undefined' },
  output: { type: 'object', properties: { a: { type: 'string' } } },
  run: async () => undefined as unknown as { a?: string },
});
const wrongShape = defineAction({
  ...base,
  name: 'wrong_shape',
  title: 'Wrong',
  description: 'Declares a count and returns a string.',
  http: { method: 'GET', path: '/api/wrong' },
  output: { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'] },
  run: async () => ({ count: 'many', extra: 'kept on the web' }) as unknown as { count: number },
});
const fileForm = defineAction({
  ...base,
  name: 'file_form',
  title: 'File form',
  description: 'A file.',
  http: { method: 'GET', path: '/api/file' },
  output: fileOutput(['image/png']),
  run: async () =>
    fileResult({
      open: async () =>
        (async function* () {
          yield PNG;
        })(),
      name: 'a.png',
      type: 'image/png',
      size: PNG.length,
      sha256: createHash('sha256').update(PNG).digest('hex'),
    }),
});

const all: Action[] = [
  objectForm,
  unionForm,
  valueForm,
  nullForm,
  noOutputUndefined,
  noOutputOk,
  noOutputValue,
  declaredButUndefined,
  wrongShape,
  fileForm,
];

describe('the web reply by output form', () => {
  let server: Server | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });
  async function start(options: Partial<RegistryOptions> = {}): Promise<string> {
    const registry = createActionRegistry(all, { roleRank, ...options });
    const made = createApiServer({
      routes: actionRoutes(registry, { ip: () => '127.0.0.1' }),
      settings: { allowedOrigins: [], publicHosts: [] },
      authenticate: async () => viewer,
      log: silentLogger,
    });
    server = made;
    await new Promise<void>((r) => made.listen(0, '127.0.0.1', () => r()));
    return `http://127.0.0.1:${(made.address() as AddressInfo).port}`;
  }
  const get = async (url: string, path: string) => {
    const res = await fetch(`${url}${path}`, { headers: { cookie: 'sid=v' } });
    return { status: res.status, res, body: (await res.text()) as string };
  };

  it('object form: the result with ok: true last, even when the result says ok: false', async () => {
    const url = await start();
    const r = await get(url, '/api/object');
    expect(JSON.parse(r.body)).toEqual({ count: 2, ok: true });
    expect(JSON.parse((await get(url, '/api/union')).body)).toEqual({ total: 3, ok: true });
  });
  it('value form: { ok: true, result }, null included', async () => {
    const url = await start();
    expect(JSON.parse((await get(url, '/api/value')).body)).toEqual({
      ok: true,
      result: ['a', 'b'],
    });
    expect(JSON.parse((await get(url, '/api/null')).body)).toEqual({ ok: true, result: null });
  });
  it('no output: chosen by the value as before, with ok: true last', async () => {
    const url = await start();
    expect(JSON.parse((await get(url, '/api/none')).body)).toEqual({ ok: true });
    expect(JSON.parse((await get(url, '/api/none-ok')).body)).toEqual({ ok: true, x: 1 });
    expect(JSON.parse((await get(url, '/api/none-value')).body)).toEqual({
      ok: true,
      result: [1, 2],
    });
  });
  it('a file output answers with the file', async () => {
    const url = await start({ outputCheck: 'throw' });
    const r = await fetch(`${url}/api/file`, { headers: { cookie: 'sid=v' } });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(PNG);
  });

  it("outputCheck 'off' (the default) does nothing; the reply is the result unchanged", async () => {
    const url = await start();
    const wrong = await get(url, '/api/wrong');
    expect(wrong.status).toBe(200);
    expect(JSON.parse(wrong.body)).toEqual({ count: 'many', extra: 'kept on the web', ok: true });
    expect(JSON.parse((await get(url, '/api/declared-undefined')).body)).toEqual({ ok: true });
  });
  it("outputCheck 'throw' fails a bad result, and a declared output with an undefined result", async () => {
    const url = await start({ outputCheck: 'throw' });
    expect((await get(url, '/api/wrong')).status).toBe(500);
    expect((await get(url, '/api/declared-undefined')).status).toBe(500);
    // a good result is still the result unchanged, not a stripped copy
    expect(JSON.parse((await get(url, '/api/object')).body)).toEqual({ count: 2, ok: true });
  });
  it("outputCheck 'log' reports the mismatch and still replies", async () => {
    const seen: [string, string][] = [];
    const url = await start({ outputCheck: 'log', onOutputMismatch: (a, e) => seen.push([a, e]) });
    const wrong = await get(url, '/api/wrong');
    expect(wrong.status).toBe(200);
    expect(seen).toEqual([['wrong_shape', 'count: must be a number']]);
  });
});

describe('defineAction refuses, when the app starts', () => {
  const get = (input: object, extra: object = {}) =>
    defineAction({
      ...base,
      name: 'query_x',
      title: 'Q',
      description: 'q',
      http: { method: 'GET', path: '/api/q' },
      input: { type: 'object', properties: input },
      run: async () => ({}),
      ...extra,
    } as never);

  it('a GET or DELETE query field a query string cannot carry', () => {
    for (const [what, field] of [
      ['an object', { type: 'object', properties: { a: { type: 'string' } } }],
      ['a list of objects', { type: 'array', items: { type: 'object' } }],
      ['an anyOf', { anyOf: [{ type: 'string' }, { type: 'integer' }] }],
      ['null', { type: 'null' }],
      ['a list of nulls', { type: 'array', items: { type: 'null' } }],
      [
        'a list of anyOf values',
        { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'null' }] } },
      ],
    ] as const) {
      expect(() => get({ f: field })).toThrow(new RegExp(`query field "f" is ${what}`));
    }
    expect(() =>
      defineAction({
        ...base,
        name: 'delete_x',
        title: 'D',
        description: 'd',
        http: { method: 'DELETE', path: '/api/d' },
        input: { type: 'object', properties: { f: { type: 'object' } } },
        run: async () => ({}),
      } as never),
    ).toThrow(/DELETE query string/);
  });
  it('allows what a query string can say, and any shape in a POST body', () => {
    expect(() =>
      get({
        s: { type: 'string' },
        n: { type: 'integer' },
        b: { type: 'boolean' },
        l: { type: 'array', items: { type: 'string' } },
      }),
    ).not.toThrow();
    expect(() =>
      defineAction({
        ...base,
        name: 'post_x',
        title: 'P',
        description: 'p',
        http: { method: 'POST', path: '/api/p' },
        input: { type: 'object', properties: { f: { type: 'object' }, g: { type: 'null' } } },
        run: async () => ({}),
      } as never),
    ).not.toThrow();
  });
  it('an output anyOf that mixes object and non-object branches, a nullable object included', () => {
    const mixed = { anyOf: [{ type: 'object' }, { type: 'string' }] };
    const nullable = {
      anyOf: [{ type: 'object', properties: { a: { type: 'string' } } }, { type: 'null' }],
    };
    expect(() => get({}, { output: mixed })).toThrow(/mixes object and non-object/);
    expect(() => get({}, { output: nullable })).toThrow(/return an object with a nullable field/);
    expect(() => get({}, { output: { anyOf: [nullable, { type: 'integer' }] } })).toThrow(/mixes/);
    // the allowed way to say it
    expect(() =>
      get({}, { output: { type: 'object', properties: { item: nullable } } }),
    ).not.toThrow();
    expect(() =>
      get({}, { output: { anyOf: [{ type: 'string' }, { type: 'null' }] } }),
    ).not.toThrow();
  });
  it('an object-form output with an ok property in any branch', () => {
    const ok = { type: 'object', properties: { ok: { type: 'boolean' } } };
    expect(() => get({}, { output: ok })).toThrow(/may not have an "ok" property/);
    expect(() => get({}, { output: { anyOf: [{ type: 'object' }, ok] } })).toThrow(/"ok"/);
    // a value form may hold an object with ok inside
    expect(() => get({}, { output: { type: 'array', items: ok } })).not.toThrow();
  });
  it('a date-time without the exact pattern, in an input or an output', () => {
    const bare = { type: 'string', format: 'date-time' };
    expect(() => get({}, { output: { type: 'object', properties: { at: bare } } })).toThrow(
      /date-time output must be made with dateTime/,
    );
    expect(() =>
      get({}, { output: { type: 'array', items: { anyOf: [bare, { type: 'null' }] } } }),
    ).toThrow(/dateTime/);
    expect(() => get({ at: bare })).toThrow(/date-time input/);
    expect(() => get({ at: { ...bare, pattern: '^.*$' } })).toThrow(/date-time input/);
    expect(() =>
      get({ at: dateTime() }, { output: { type: 'object', properties: { at: dateTime() } } }),
    ).not.toThrow();
  });
});

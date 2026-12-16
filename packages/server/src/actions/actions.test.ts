import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiServer } from '../http/server.ts';
import type { Principal } from '../http/types.ts';
import { silentLogger } from '../log/logger.ts';
import { defineAction } from './define.ts';
import { actionRoutes } from './http.ts';
import { ActionError, createActionRegistry } from './registry.ts';

const roleRank = { viewer: 0, editor: 1, admin: 2 } as Record<string, number>;
const viewer: Principal = { id: 'u1', name: 'V', email: 'v@example.test', role: 'viewer' };
const editor: Principal = { id: 'u2', name: 'E', email: 'e@example.test', role: 'editor' };

const listNotes = defineAction({
  name: 'list_notes',
  title: 'List notes',
  description: 'Lists notes.',
  effect: 'read',
  role: 'viewer',
  http: { method: 'GET', path: '/api/notes' },
  input: {
    type: 'object',
    properties: {
      limit: { type: 'integer', minimum: 1, maximum: 50 },
      unread: { type: 'boolean' },
      tag: { type: 'array', items: { type: 'string' } },
    },
  },
  run: async (_ctx, input) => ({ notes: [], input }),
});
const renameNote = defineAction({
  name: 'rename_note',
  title: 'Rename a note',
  description: 'Renames a note.',
  effect: 'write',
  role: 'editor',
  http: { method: 'PATCH', path: '/api/notes/:id', status: 200, bodyLimitBytes: 2048 },
  input: {
    type: 'object',
    properties: { id: { type: 'string' }, title: { type: 'string', minLength: 1 } },
    required: ['id', 'title'],
    additionalProperties: false,
  },
  run: async (ctx, input) => ({ note: { id: input.id, title: input.title, by: ctx.user.id } }),
});
const whoAmI = defineAction({
  name: 'session_of',
  title: 'This session',
  description: 'Echoes the session token the page sent.',
  effect: 'read',
  role: 'viewer',
  http: { method: 'GET', path: '/api/session' },
  input: { type: 'object', properties: {}, additionalProperties: false },
  run: async (ctx) => ({ token: ctx.sessionToken ?? null }),
});
const count = defineAction({
  name: 'count_notes',
  title: 'Count',
  description: 'Counts.',
  effect: 'read',
  role: 'viewer',
  input: { type: 'object' },
  run: async () => 3,
});

describe('defineAction', () => {
  it('refuses contradictions when the app starts', () => {
    expect(() => defineAction({ ...count, name: 'Bad Name', run: async () => 1 } as never)).toThrow(
      /Bad action name/,
    );
    expect(() => defineAction({ ...count, confirm: true, run: async () => 1 } as never)).toThrow(
      /only a write/,
    );
    expect(() =>
      defineAction({
        ...count,
        http: { method: 'GET', path: '/api/x/:missing' },
        run: async () => 1,
      } as never),
    ).toThrow(/:missing is not an input property/);
  });
  it('defaults the agent flags to the safe side', () => {
    expect(count.agent).toBe(true);
    expect(count.sensitive).toBe(false);
    expect(defineAction({ ...count, agent: false, run: async () => 1 } as never).agent).toBe(false);
  });
});

describe('registry', () => {
  const registry = createActionRegistry([listNotes, renameNote, count], { roleRank });
  it('answers an action above the role as unknown', async () => {
    await expect(
      registry.run(
        { user: viewer, ip: '', now: new Date(), actor: { kind: 'person' } },
        'rename_note',
        {},
      ),
    ).rejects.toMatchObject({ kind: 'not_found' });
    expect(registry.list(viewer).map((a) => a.name)).toEqual(['list_notes', 'count_notes']);
  });
  it('refuses a bad input with the field named', async () => {
    const err = await registry
      .run({ user: editor, ip: '', now: new Date(), actor: { kind: 'person' } }, 'rename_note', {
        id: 'n1',
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ActionError);
    expect((err as ActionError).message).toMatch(/title/);
  });
  it('refuses two actions on one route, an unknown role and a duplicate name', () => {
    expect(() =>
      createActionRegistry([renameNote, { ...renameNote, name: 'other' }], { roleRank }),
    ).toThrow(/bound twice/);
    expect(() => createActionRegistry([{ ...count, role: 'owner' }], { roleRank })).toThrow(
      /unknown role/,
    );
    expect(() => createActionRegistry([count, count], { roleRank })).toThrow(/defined twice/);
  });
});

describe('REST binding', () => {
  let server: Server | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });
  async function start(options: Partial<Parameters<typeof actionRoutes>[1]> = {}): Promise<string> {
    const registry = createActionRegistry([listNotes, renameNote, whoAmI, count], { roleRank });
    const made = createApiServer({
      routes: actionRoutes(registry, { ip: () => '127.0.0.1', ...options }),
      settings: { allowedOrigins: [], publicHosts: [] },
      authenticate: async (cookie) =>
        cookie === 'sid=e' ? editor : cookie === 'sid=v' ? viewer : null,
      log: silentLogger,
    });
    server = made;
    await new Promise<void>((r) => made.listen(0, '127.0.0.1', () => r()));
    return `http://127.0.0.1:${(made.address() as AddressInfo).port}`;
  }
  const as = (who: string) => ({ cookie: `sid=${who}` });

  it('fills the input from the query, typed by the schema', async () => {
    const base = await start();
    const res = await fetch(`${base}/api/notes?limit=5&unread=true&tag=a&tag=b`, {
      headers: as('v'),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      notes: [],
      input: { limit: 5, unread: true, tag: ['a', 'b'] },
    });
    expect((await fetch(`${base}/api/notes?limit=x`, { headers: as('v') })).status).toBe(400);
  });
  it('ignores a body "__proto__" and keeps each action\'s own body limit', async () => {
    const base = await start();
    const proto = await fetch(`${base}/api/notes/n1`, {
      method: 'PATCH',
      headers: { ...as('e'), 'content-type': 'application/json' },
      body: '{"__proto__":{"title":"from proto"}}',
    });
    expect(proto.status).toBe(400);
    const big = await fetch(`${base}/api/notes/n1`, {
      method: 'PATCH',
      headers: { ...as('e'), 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'x'.repeat(3000) }),
    });
    expect(big.status).toBe(413);
  });
  it('takes the path segment over the body, and checks the role', async () => {
    const base = await start();
    const send = (who: string) =>
      fetch(`${base}/api/notes/n1`, {
        method: 'PATCH',
        headers: { ...as(who), 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'New' }),
      });
    const ok = await send('e');
    expect(await ok.json()).toEqual({ ok: true, note: { id: 'n1', title: 'New', by: 'u2' } });
    expect((await send('v')).status).toBe(404);
    expect((await send('nobody')).status).toBe(401);
    const sneaky = await fetch(`${base}/api/notes/n1`, {
      method: 'PATCH',
      headers: { ...as('e'), 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'n2', title: 'X' }),
    });
    expect(((await sneaky.json()) as { note: { id: string } }).note.id).toBe('n1');
  });
  it("takes each route's auth level from the app, so the router refuses a role too low", async () => {
    const base = await start({ auth: (a) => (a.role === 'editor' ? 'admin' : 'user') });
    const res = await fetch(`${base}/api/notes/n1`, {
      method: 'PATCH',
      headers: { ...as('v'), 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'New' }),
    });
    expect(res.status).toBe(403);
    expect((await fetch(`${base}/api/notes`, { headers: as('v') })).status).toBe(200);
  });
  it('hands the session token to an action when the app supplies it', async () => {
    const base = await start({
      sessionToken: (ctx) => /sid=([^;]+)/.exec(ctx.req.headers.cookie ?? '')?.[1],
    });
    const res = await fetch(`${base}/api/session`, { headers: as('v') });
    expect(await res.json()).toEqual({ ok: true, token: 'v' });
    const plain = await start();
    expect(await (await fetch(`${plain}/api/session`, { headers: as('v') })).json()).toEqual({
      ok: true,
      token: null,
    });
  });
});

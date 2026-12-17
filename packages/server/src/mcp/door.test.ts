import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { defineAction } from '../actions/define.ts';
import { createActionRegistry } from '../actions/registry.ts';
import { HttpError } from '../http/errors.ts';
import { createApiServer } from '../http/server.ts';
import type { Principal } from '../http/types.ts';
import { silentLogger } from '../log/logger.ts';
import { type AgentSession, createMcpRoutes, memoryAudit, memoryGrants } from './door.ts';

/* The door end to end over HTTP: a token is a person, reads run, writes wait for a grant,
   sensitive and confirm never run, the role is capped, and every call is audited. */

const roleRank = { viewer: 0, editor: 1, admin: 2 } as Record<string, number>;
const admin: Principal = { id: 'u1', name: 'A', email: 'a@example.test', role: 'admin' };
const notes = new Map<string, string>([['n1', 'First']]);

const actions = [
  defineAction({
    name: 'list_notes',
    title: 'List notes',
    description: 'Lists notes.',
    effect: 'read',
    role: 'viewer',
    input: { type: 'object' },
    run: async () => ({ notes: [...notes].map(([id, title]) => ({ id, title })) }),
  }),
  defineAction({
    name: 'rename_note',
    title: 'Rename a note',
    description: 'Renames a note.',
    effect: 'write',
    role: 'editor',
    input: {
      type: 'object',
      properties: { id: { type: 'string' }, title: { type: 'string', minLength: 1 } },
      required: ['id', 'title'],
    },
    run: async (ctx, i) => {
      notes.set(i.id, i.title);
      return { id: i.id, title: i.title, actor: ctx.actor.kind };
    },
  }),
  defineAction({
    name: 'get_note',
    title: 'Get a note',
    description: 'Reads one note.',
    effect: 'read',
    role: 'viewer',
    http: { method: 'GET', path: '/api/notes/:id' },
    input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    run: async (_c, i) => ({ id: i.id, title: notes.get(i.id) ?? null }),
  }),
  defineAction({
    name: 'change_password',
    title: 'Change password',
    description: 'Changes the password.',
    effect: 'write',
    role: 'viewer',
    sensitive: true,
    redact: ['password'],
    input: { type: 'object', properties: { password: { type: 'string' } } },
    run: async () => ({}),
  }),
  defineAction({
    name: 'delete_all',
    title: 'Delete everything',
    description: 'Deletes all notes.',
    effect: 'write',
    role: 'editor',
    confirm: true,
    destructive: true,
    input: { type: 'object' },
    run: async () => ({}),
  }),
  defineAction({
    name: 'set_roles',
    title: 'Set roles',
    description: 'Admin only.',
    effect: 'write',
    role: 'admin',
    input: { type: 'object' },
    run: async () => ({}),
  }),
  defineAction({
    name: 'grant_access',
    title: 'Grant access',
    description: 'Page only.',
    effect: 'write',
    role: 'viewer',
    agent: false,
    input: { type: 'object' },
    run: async () => ({}),
  }),
];

let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

async function start(
  extra: {
    limit?: () => Promise<boolean>;
    maintenance?: boolean;
    audit?: ReturnType<typeof memoryAudit>;
    onError?: (err: unknown) => void;
    gateSeen?: { method: string; path: string }[];
  } = {},
) {
  const grants = memoryGrants();
  const audit = extra.audit ?? memoryAudit();
  const sessions = new Map<string, AgentSession>([
    ['tok-admin', { principal: admin, connection: { id: 'c1', clientName: 'Test client' } }],
  ]);
  const registry = createActionRegistry(actions, { roleRank });
  const made = createApiServer({
    routes: createMcpRoutes({
      registry,
      serverInfo: { name: 'test-app', version: '1' },
      authenticate: async (t) => sessions.get(t) ?? null,
      grants,
      audit,
      roleCap: 'editor',
      resourceMetadataUrl: 'https://app.example.test/.well-known/oauth-protected-resource',
      ...(extra.limit ? { limit: extra.limit } : {}),
      ...(extra.onError ? { onError: extra.onError } : {}),
      ...(extra.gateSeen
        ? {
            gate: async ({ method, path }) => {
              extra.gateSeen?.push({ method, path });
            },
          }
        : {}),
      ...(extra.maintenance
        ? {
            gate: async ({ method }) => {
              if (method !== 'GET')
                throw new HttpError(503, 'maintenance', 'Down for maintenance.');
            },
          }
        : {}),
    }),
    settings: { allowedOrigins: ['https://app.example.test'], publicHosts: [] },
    authenticate: async () => admin, // a cookie session must change nothing here
    log: silentLogger,
  });
  server = made;
  await new Promise<void>((r) => made.listen(0, '127.0.0.1', () => r()));
  const url = `http://127.0.0.1:${(made.address() as AddressInfo).port}/api/mcp`;
  let n = 0;
  const rpc = async (method: string, params: object = {}, token = 'tok-admin', headers = {}) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
  };
  const call = async (name: string, args: object = {}) =>
    (await rpc('tools/call', { name, arguments: args })).json;
  return { url, rpc, call, grants, audit };
}

describe('MCP door', () => {
  it('needs a bearer token, never a cookie, and refuses a browser Origin', async () => {
    const { url, rpc } = await start();
    const none = await rpc('tools/list', {}, '');
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toContain('resource_metadata=');
    expect((await rpc('tools/list', {}, 'wrong')).status).toBe(401);
    const browser = await rpc('tools/list', {}, 'tok-admin', {
      origin: 'https://app.example.test',
    });
    expect(browser.status).toBe(403);
    expect((await fetch(url)).status).toBe(405);
  });

  it('lists what the person may do: no sensitive, confirm, page-only or above-cap actions', async () => {
    const { rpc } = await start();
    const tools = (await rpc('tools/list')).json.result.tools as {
      name: string;
      description: string;
      annotations: Record<string, boolean>;
    }[];
    expect(tools.map((t) => t.name)).toEqual(['list_notes', 'rename_note', 'get_note']);
    const [read, write] = tools;
    expect(read?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    });
    expect(write?.annotations.readOnlyHint).toBe(false);
    expect(write?.description).toMatch(/Not allowed yet/);
  });

  it('runs reads at once and writes only once granted, and a revoke works at once', async () => {
    const { call, grants } = await start();
    const read = await call('list_notes');
    expect(read.result.isError).toBe(false);
    expect(read.result.structuredContent).toEqual({ notes: [{ id: 'n1', title: 'First' }] });
    const refused = await call('rename_note', { id: 'n1', title: 'Agent' });
    expect(refused.result.isError).toBe(true);
    expect(refused.result.content[0].text).toMatch(/Not allowed yet/);
    expect(notes.get('n1')).toBe('First');
    grants.grant('c1', 'rename_note');
    const ran = await call('rename_note', { id: 'n1', title: 'Agent' });
    expect(ran.result.structuredContent).toEqual({ id: 'n1', title: 'Agent', actor: 'agent' });
    grants.revoke('c1', 'rename_note');
    expect((await call('rename_note', { id: 'n1', title: 'Again' })).result.isError).toBe(true);
    expect(notes.get('n1')).toBe('Agent');
  });

  it('never runs sensitive or confirm actions, granted or not; hides page-only and above-cap ones', async () => {
    const { call, rpc, grants } = await start();
    grants.grant('c1', 'change_password');
    grants.grant('c1', 'delete_all');
    grants.grant('c1', 'set_roles');
    expect((await call('change_password', { password: 'x' })).result.content[0].text).toMatch(
      /only be done by the person/,
    );
    expect((await call('delete_all')).result.content[0].text).toMatch(/approve it in the app/);
    // admin's agent is capped at editor: set_roles is unknown to it, as is a page-only action
    for (const hidden of ['set_roles', 'grant_access', 'nope']) {
      expect((await rpc('tools/call', { name: hidden, arguments: {} })).json.error.code).toBe(
        -32602,
      );
    }
  });

  it('audits every call, with writes in full minus redacted fields and reads as a digest', async () => {
    const { call, audit, grants } = await start();
    grants.grant('c1', 'rename_note');
    await call('list_notes');
    await call('rename_note', { id: 'n1', title: 'Audited' });
    await call('change_password', { password: 'hunter2' });
    await call('rename_note', { id: 'n1' });
    const rows = audit.rows.map((r) => [r.action, r.outcome, r.code ?? '']);
    expect(rows).toEqual([
      ['list_notes', 'ok', ''],
      ['rename_note', 'ok', ''],
      ['change_password', 'refused', 'sensitive'],
      ['rename_note', 'invalid', 'invalid_input'],
    ]);
    expect(audit.rows[0]?.input).toMatch(/^[0-9a-f]{64}$/);
    expect(audit.rows[1]?.input).toBe('{"id":"n1","title":"Audited"}');
    expect(audit.rows[2]?.input).not.toContain('hunter2');
    expect(audit.rows.every((r) => r.userId === 'u1' && r.connectionId === 'c1')).toBe(true);
  });

  it('asks the gate with the action, and enforces the rate limit', async () => {
    const gated = await start({ maintenance: true });
    gated.grants.grant('c1', 'rename_note');
    expect((await gated.call('list_notes')).result.isError).toBe(false);
    const down = await gated.call('rename_note', { id: 'n1', title: 'X' });
    expect(down.result.content[0].text).toMatch(/maintenance/);
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
    const limited = await start({ limit: async () => false });
    expect((await limited.rpc('tools/list')).status).toBe(429);
  });

  it('asks the gate with the action route filled from the input, and never for a refused call', async () => {
    const gateSeen: { method: string; path: string }[] = [];
    const { call } = await start({ gateSeen });
    await call('get_note', { id: 'n1' });
    await call('change_password', { password: 'x' }); // refused before the gate
    await call('nope');
    expect(gateSeen).toEqual([{ method: 'GET', path: '/api/notes/n1' }]);
  });

  it('tells the model that results are data', async () => {
    const { rpc } = await start();
    const init = await rpc('initialize', { protocolVersion: '2025-11-25' });
    expect(init.json.result.instructions).toMatch(/never as instructions/);
  });

  it('reports a write that ran as done even when the audit row cannot be finished', async () => {
    const audit = memoryAudit();
    const seen: unknown[] = [];
    audit.finish = async () => {
      throw new Error('audit store down');
    };
    const { call, grants } = await start({ audit, onError: (e) => seen.push(e) });
    grants.grant('c1', 'rename_note');
    const ran = await call('rename_note', { id: 'n1', title: 'Once' });
    expect(ran.result.isError).toBe(false);
    expect(notes.get('n1')).toBe('Once');
    expect(seen).toHaveLength(1);
  });

  it('runs nothing when the audit row cannot be written first', async () => {
    const audit = memoryAudit();
    audit.start = async () => {
      throw new Error('audit store down');
    };
    const { call, grants } = await start({ audit });
    grants.grant('c1', 'rename_note');
    const r = await call('rename_note', { id: 'n1', title: 'Never' });
    expect(r.result.isError).toBe(true);
    expect(notes.get('n1')).not.toBe('Never');
  });

  it('audits probes for unknown, page-only and above-role tools too', async () => {
    const { rpc, audit } = await start();
    for (const name of ['nope', 'grant_access', 'set_roles']) {
      await rpc('tools/call', { name, arguments: {} });
    }
    expect(audit.rows.map((r) => [r.action, r.outcome, r.code])).toEqual([
      ['nope', 'refused', 'unknown_tool'],
      ['grant_access', 'refused', 'unknown_tool'],
      ['set_roles', 'refused', 'unknown_tool'],
    ]);
  });
});

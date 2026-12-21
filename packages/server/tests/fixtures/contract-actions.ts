import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { defineAction, fileOutput } from '../../src/actions/define.ts';
import { createActionRegistry } from '../../src/actions/registry.ts';
import type { ActionRoutes } from '../../src/client/index.ts';
import { fileResult } from '../../src/http/file.ts';
import { createApiServer } from '../../src/http/server.ts';
import type { Principal, Route } from '../../src/http/types.ts';
import { silentLogger } from '../../src/log/logger.ts';
import { createMcpRoutes, memoryAudit, memoryGrants } from '../../src/mcp/door.ts';
import type { McpToolDef } from '../../src/mcp/protocol.ts';
import { dateTime, fileInput } from '../../src/schema.ts';

/* A fixture registry with one of each shape the contract must describe (generic names only: this
   repo is public). */

export const roleRank = { viewer: 0, editor: 1, admin: 2 } as Record<string, number>;
const noteOut = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    title: { type: 'string' },
    at: dateTime(),
    tags: { type: 'array', items: { type: 'string' } },
  },
  required: ['id', 'title', 'at'],
} as const;

export const actions = [
  defineAction({
    name: 'get_note',
    title: 'Get a note',
    description: 'Reads one note.',
    effect: 'read',
    role: 'viewer',
    http: { method: 'GET', path: '/api/notes/:id' },
    input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    output: noteOut,
    run: async (_c, i) => ({ id: i.id, title: 'T', at: '2026-01-01T00:00:00Z' }),
  }),
  defineAction({
    name: 'list_notes',
    title: 'List notes',
    description: 'Lists notes, optionally by tag.',
    effect: 'read',
    role: 'viewer',
    http: { method: 'GET', path: '/api/notes' },
    input: {
      type: 'object',
      properties: {
        tag: { type: 'array', items: { type: 'string' }, maxItems: 5 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        archived: { type: 'boolean' },
      },
    },
    output: {
      anyOf: [
        {
          type: 'object',
          properties: { notes: { type: 'array', items: noteOut } },
          required: ['notes'],
        },
        {
          type: 'object',
          properties: { notes: { type: 'array', items: noteOut }, next: { type: 'string' } },
          required: ['notes', 'next'],
        },
      ],
    },
    run: async () => ({ notes: [] }),
  }),
  defineAction({
    name: 'rename_note',
    title: 'Rename a note',
    description: 'Renames a note.',
    effect: 'write',
    role: 'editor',
    http: { method: 'PATCH', path: '/api/notes/:id' },
    input: {
      type: 'object',
      properties: { id: { type: 'string' }, title: { type: 'string', minLength: 1 } },
      required: ['id', 'title'],
    },
    output: {
      type: 'object',
      properties: { note: { anyOf: [noteOut, { type: 'null' }] } },
      required: ['note'],
    },
    run: async () => ({ note: null }),
  }),
  defineAction({
    name: 'upload_avatar',
    title: 'Upload an avatar',
    description: 'Sets the picture.',
    effect: 'write',
    role: 'viewer',
    http: { method: 'PUT', path: '/api/account/avatar', body: 'raw' },
    input: {
      type: 'object',
      properties: {
        file: fileInput({ maxBytes: 1024 * 1024, types: ['image/png', 'image/jpeg'] }),
      },
      required: ['file'],
    },
    output: {
      type: 'object',
      properties: { avatarUrl: { anyOf: [{ type: 'string' }, { type: 'null' }] } },
      required: ['avatarUrl'],
    },
    run: async () => ({ avatarUrl: null }),
  }),
  defineAction({
    name: 'get_file',
    title: 'Get a file',
    description: 'Downloads a stored file.',
    effect: 'read',
    role: 'viewer',
    grant: 'always',
    http: { method: 'GET', path: '/api/files/:id' },
    input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    output: fileOutput(['image/png', 'application/pdf']),
    run: async () =>
      fileResult({
        open: async () => (async function* () {})(),
        name: 'a.png',
        type: 'image/png',
        size: 0,
        sha256: '0'.repeat(64),
      }),
  }),
  defineAction({
    name: 'count_notes',
    title: 'Count notes',
    description: 'How many notes.',
    effect: 'read',
    role: 'viewer',
    input: { type: 'object', properties: { tag: { type: 'string' } } },
    output: { type: 'integer' },
    run: async () => 0,
  }),
  defineAction({
    name: 'touch_note',
    title: 'Touch a note',
    description: 'Marks a note as seen.',
    effect: 'write',
    role: 'editor',
    idempotent: true,
    input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    run: async () => undefined,
  }),
  defineAction({
    name: 'ping_note',
    title: 'Ping a note',
    description: 'Marks a note as pinged; nothing comes back.',
    effect: 'write',
    role: 'editor',
    http: { method: 'POST', path: '/api/notes/:id/ping', status: 202 },
    input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    run: async () => undefined,
  }),
  defineAction({
    name: 'show_key',
    title: 'Show the key',
    description: 'Shows an access key.',
    effect: 'read',
    role: 'viewer',
    sensitive: true,
    input: { type: 'object' },
    output: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
    run: async () => ({ key: 'k' }),
  }),
  defineAction({
    name: 'manage_agents',
    title: 'Manage agents',
    description: 'Page only.',
    effect: 'write',
    role: 'viewer',
    agent: false,
    input: { type: 'object' },
    run: async () => undefined,
  }),
  defineAction({
    name: 'purge_vault',
    title: 'Purge the vault',
    description: 'Removes every vault item older than a time.',
    effect: 'write',
    role: 'admin',
    destructive: true,
    http: { method: 'DELETE', path: '/api/vault' },
    input: { type: 'object', properties: { before: dateTime() }, required: ['before'] },
    output: { type: 'integer' },
    run: async () => 0,
  }),
];

const handler = async () => {};
export const routes: Route[] = [
  {
    method: 'GET',
    path: '/api/health',
    auth: 'public',
    summary: 'Health check',
    output: {
      type: 'object',
      properties: { ok: { type: 'boolean', const: true }, uptimeSec: { type: 'number' } },
      required: ['ok', 'uptimeSec'],
    },
    handler,
  },
  {
    method: 'POST',
    path: '/api/auth/sign-in',
    auth: 'public',
    input: {
      json: {
        type: 'object',
        properties: { email: { type: 'string', maxLength: 200 }, password: { type: 'string' } },
        required: ['email', 'password'],
        additionalProperties: false,
      },
    },
    handler,
  },
  {
    method: 'POST',
    path: '/api/uploads/:kind',
    auth: 'user',
    input: { custom: 'A multipart form read by the handler' },
    handler,
  },
  { method: 'GET', path: '/api/docs/*rest', auth: 'user', handler },
  {
    method: 'GET',
    path: '/api/vaultadmin/audit',
    auth: 'admin',
    summary: 'Vault audit trail',
    handler,
  },
  // the generic door and an action's own route: both are dropped
  {
    method: 'POST',
    path: '/api/actions/:name',
    auth: 'user',
    input: { custom: 'Per action body limit' },
    handler,
  },
  { method: 'GET', path: '/api/notes/:id', auth: 'user', handler },
];

export const security = {
  sessionCookie: 'app_session',
  agentOAuth: { authorize: '/oauth/authorize', token: '/oauth/token', scope: 'agent' },
};

export const registry = createActionRegistry(actions, { roleRank });

/** What the page's `ACTION_ROUTES` holds for the fixture. */
export const actionRoutes: ActionRoutes = {
  get_note: { method: 'GET', path: '/api/notes/:id', body: 'query' },
  list_notes: { method: 'GET', path: '/api/notes', body: 'query' },
  rename_note: { method: 'PATCH', path: '/api/notes/:id', body: 'json' },
  upload_avatar: { method: 'PUT', path: '/api/account/avatar', body: 'raw', file: 'file' },
  get_file: { method: 'GET', path: '/api/files/:id', body: 'query', returns: 'file' },
  ping_note: { method: 'POST', path: '/api/notes/:id/ping', body: 'json' },
  count_notes: { method: 'POST', path: '/api/actions/count_notes', body: 'input' },
  touch_note: { method: 'POST', path: '/api/actions/touch_note', body: 'input' },
  show_key: { method: 'POST', path: '/api/actions/show_key', body: 'input' },
  manage_agents: { method: 'POST', path: '/api/actions/manage_agents', body: 'input' },
  purge_vault: { method: 'DELETE', path: '/api/vault', body: 'query' },
};

/** `tools/list` through the real MCP door, for a connection capped at `roleCap`. */
export async function listTools(roleCap = 'editor'): Promise<McpToolDef[]> {
  const principal: Principal = { id: 'u1', name: 'A', email: 'a@example.test', role: 'admin' };
  const server: Server = createApiServer({
    routes: createMcpRoutes({
      registry,
      serverInfo: { name: 'fixture', version: '1' },
      authenticate: async () => ({ principal, connection: { id: 'c1', clientName: 'Test' } }),
      grants: memoryGrants(),
      audit: memoryAudit(),
      roleCap,
      resourceMetadataUrl: 'https://app.example.test/.well-known/oauth-protected-resource',
    }),
    settings: { allowedOrigins: ['https://app.example.test'], publicHosts: [] },
    authenticate: async () => null,
    log: silentLogger,
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mcp`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    const body = (await res.json()) as { result: { tools: McpToolDef[] } };
    return body.result.tools;
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

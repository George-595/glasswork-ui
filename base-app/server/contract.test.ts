/* The contract (docs/CONTRACT.md): one OpenAPI document, one typed client and one set of MCP
   `outputSchema`s, all written from the actions. This file holds the three generated files to the
   code (`npm run contract:update` rewrites them), proves the actions, the document, the real MCP
   `tools/list`, the assistant's tools and the client's route table agree, and sends one reply of
   each output form through the web route and through MCP. */

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import {
  assertContractAgrees,
  assertResponseMatches,
  buildOpenApi,
  contractChanges,
  contractRoutes,
  contractTypes,
  describeChanges,
  type OpenApiDocument,
  serializeOpenApi,
} from '@apps/server/contract';
import { type Schema, validate } from '@apps/server/schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseSse } from '../lib/sse.ts';
import { ACTION_ROUTES } from '../src/core/api/routes.gen.ts';
import type { LlmCompleteRequest } from './infra/llm/types.ts';
import { createRoutes, openApiBuild } from './routes/index.ts';
import { ROLE_RANK } from './services/actions/define.ts';
import {
  ADMIN_EMAIL,
  ORIGIN,
  startTestApp,
  type TestApp,
  VIEWER_EMAIL,
  VIEWER_PASSWORD,
} from './testing.ts';

// biome-ignore lint/suspicious/noExplicitAny: response JSON is inspected loosely in tests
type Json = any; // oxlint-disable-line typescript/no-explicit-any

/* The ratchet: every action that still declares no `output`. It may only shrink. A new action
   must declare its output; an action that gains one is deleted from this list (the second test
   below fails until it is). */
const CONTRACT_OUTPUT_TODO: readonly string[] = [
  'delete_conversation',
  'get_conversation',
  'get_email',
  'get_file',
  'get_settings',
  'list_conversations',
  'list_emails',
  'list_jobs',
  'rename_conversation',
  'retry_job',
  'set_avatar',
  'update_settings',
];

const here = (rel: string) => fileURLToPath(new URL(`../${rel}`, import.meta.url));

let app: TestApp;
let docServer: Server;
let clientId = '';
let admin = '';
let viewer = '';
let document: OpenApiDocument;
/** The route table the document describes: everything but the document's own route. */
let table: ReturnType<typeof createRoutes>;

const page = (method: string, path: string, cookie: string, body?: unknown) =>
  fetch(`${app.base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
const pageJson = async (method: string, path: string, cookie: string, body?: unknown) => {
  const res = await page(method, path, cookie, body);
  return { status: res.status, body: (await res.json()) as Json };
};

/* A step of the set-up that must go as expected (a standalone `expect` is not allowed in a hook). */
function is<T>(actual: T, expected: T): void {
  if (actual !== expected)
    throw new Error(`set-up: expected ${String(expected)}, got ${String(actual)}`);
}

/* The agent: no cookie, no Origin, a bearer token. */
let token = '';
const rpc = async (method: string, params: object = {}) => {
  const res = await fetch(`${app.base}/api/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return { status: res.status, json: (await res.json()) as Json };
};
const callTool = async (name: string, args: object = {}) => {
  const { json } = await rpc('tools/call', { name, arguments: args });
  return json.result as Json;
};

/* The whole OAuth sign-in as `cookie`'s person (authorize, approve on the consent calls,
   exchange the code), the way agent-access.e2e.test.ts does it. */
async function connectAgent(cookie: string): Promise<{ access: string; connection: string }> {
  const b64 = (buf: Buffer) => buf.toString('base64url');
  const verifier = b64(randomBytes(32));
  const challenge = b64(createHash('sha256').update(verifier).digest());
  const redirect = 'http://127.0.0.1:53682/callback';
  const resource = app.services.agentAccess.urls.resource;
  const started = await fetch(
    `${app.base}/oauth/authorize?${new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirect,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'st-1',
      resource,
    })}`,
    { redirect: 'manual' },
  );
  if (started.status !== 302)
    throw new Error(`authorize ${started.status} ${await started.text()}`);
  const req = new URL(started.headers.get('location') ?? '', app.base).searchParams.get('req');
  // reading the request binds it to this person
  await pageJson('GET', `/api/agent-access/requests/${req}`, cookie);
  const approved = await pageJson('POST', `/api/agent-access/requests/${req}/approve`, cookie, {});
  if (approved.status !== 200) throw new Error(JSON.stringify(approved));
  const code = new URL(approved.body.redirectTo).searchParams.get('code') ?? '';
  const tokens = await fetch(`${app.base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirect,
      client_id: clientId,
      code_verifier: verifier,
      resource,
    }).toString(),
  });
  const body = (await tokens.json()) as { access_token: string };
  const list = await pageJson('GET', '/api/agent-access/connections', cookie);
  return { access: body.access_token, connection: list.body.connections[0].id };
}

beforeAll(async () => {
  // the agent's client metadata document, served locally
  docServer = createServer((req, res) => {
    if (req.url !== '/client.json') return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        client_id: clientId,
        client_name: 'Contract Agent',
        redirect_uris: ['http://127.0.0.1/callback'],
      }),
    );
  });
  await new Promise<void>((r) => docServer.listen(0, '127.0.0.1', r));
  clientId = `http://127.0.0.1:${(docServer.address() as AddressInfo).port}/client.json`;

  app = await startTestApp({
    agentAccess: {
      allowHttpClientIds: true,
      fetchDoc: async (url) => {
        const res = await fetch(url, { redirect: 'manual' });
        return {
          status: res.status,
          contentType: res.headers.get('content-type'),
          body: await res.text(),
          redirected: res.status >= 300 && res.status < 400,
        };
      },
    },
  });
  admin = await app.signIn(ADMIN_EMAIL);
  viewer = await app.signIn(VIEWER_EMAIL, VIEWER_PASSWORD);
  table = createRoutes(app.services, { cookieSecure: false }).filter(
    (r) => r.path !== '/api/openapi.json',
  );
  // the top-role view of everything: the committed document's source
  document = buildOpenApi({
    ...openApiBuild(app.services),
    actions: app.services.actions.all,
    routes: table,
  });
});

afterAll(async () => {
  await app.close();
  docServer.closeAllConnections();
  await new Promise<void>((r) => docServer.close(() => r()));
});

describe('the generated files match the actions', () => {
  /* When the committed document differs from the one the code builds, say what changed first
     (the PR body pastes it), then let the snapshot fail or, under `contract:update`, rewrite. */
  it('openapi.json, shared/contract.gen.ts and src/core/api/routes.gen.ts are what the actions say', async () => {
    const built = serializeOpenApi(document);
    const file = here('openapi.json');
    if (existsSync(file) && readFileSync(file, 'utf8') !== built) {
      const committed = JSON.parse(readFileSync(file, 'utf8')) as OpenApiDocument;
      console.info(
        `The contract changed (npm run contract:update writes it):\n${describeChanges(contractChanges(committed, document))}`,
      );
    }
    await expect(built).toMatchFileSnapshot(file);
    await expect(contractTypes(document)).toMatchFileSnapshot(here('shared/contract.gen.ts'));
    await expect(contractRoutes(document)).toMatchFileSnapshot(here('src/core/api/routes.gen.ts'));
  });

  it('keeps the output ratchet: a new action declares its output, a finished one leaves the list', () => {
    const without = app.services.actions.all
      .filter((a) => a.output === undefined)
      .map((a) => a.name)
      .toSorted();
    const missing = without.filter((n) => !CONTRACT_OUTPUT_TODO.includes(n));
    const stale = CONTRACT_OUTPUT_TODO.filter((n) => !without.includes(n));
    expect({ missing, stale }).toEqual({ missing: [], stale: [] });
  });
});

describe('the served document', () => {
  it('is for signed-in people only', async () => {
    expect((await fetch(`${app.base}/api/openapi.json`)).status).toBe(401);
  });

  it('omits admin operations for a viewer and has them for an admin', async () => {
    const asViewer = (await pageJson('GET', '/api/openapi.json', viewer)).body as OpenApiDocument;
    const asAdmin = (await pageJson('GET', '/api/openapi.json', admin)).body as OpenApiDocument;
    const ids = (d: OpenApiDocument) =>
      Object.values(d.paths).flatMap((item) => Object.values(item).map((op) => op.operationId));
    const adminOnly = app.services.actions.all.filter((a) => a.role === 'admin').map((a) => a.name);
    expect(adminOnly.length).toBeGreaterThan(3);
    for (const name of adminOnly) {
      expect(ids(asViewer)).not.toContain(name);
      expect(ids(asAdmin)).toContain(name);
    }
    // the viewer's text names nothing only an admin may do, and its version is its own
    const text = JSON.stringify(asViewer);
    for (const name of adminOnly) expect(text).not.toContain(name);
    expect(Object.keys(asViewer.paths).some((p) => p.startsWith('/api/admin/'))).toBe(false);
    expect(asViewer.info.version).not.toBe(asAdmin.info.version);
    // an admin sees the whole contract: the committed document, byte for byte
    expect(asAdmin).toEqual(JSON.parse(serializeOpenApi(document)));
    // the generic door's own route is not a path: each unbound action has its literal one
    expect(Object.keys(asAdmin.paths)).not.toContain('/api/actions/{name}');
  });
});

describe('one contract: actions, document, MCP tools, assistant tools and client routes agree', () => {
  let tools: Json[] = [];
  let assistantTools: { name: string; input_schema: object }[] = [];

  beforeAll(async () => {
    is((await pageJson('PUT', '/api/settings', admin, { 'agents.enabled': true })).status, 200);
    const connected = await connectAgent(admin);
    token = connected.access;
    // every write the person may allow is allowed: the tools are the same, the proofs can run
    const grants = await pageJson(
      'GET',
      `/api/agent-access/connections/${connected.connection}/grants`,
      admin,
    );
    for (const w of grants.body.writes as { name: string }[]) {
      const r = await pageJson(
        'PUT',
        `/api/agent-access/connections/${connected.connection}/grants/${w.name}`,
        admin,
        {},
      );
      is(r.status, 200);
    }
    tools = (await rpc('tools/list')).json.result.tools;

    // the tools the in-app assistant is really offered: the first model call of a run
    const seen: LlmCompleteRequest[] = [];
    app.llm.stream = async function* (r) {
      seen.push(r);
      yield { type: 'text', text: 'ok' };
      yield { type: 'done', model: 'fake-1', usage: { inputTokens: 1, outputTokens: 1 } };
    };
    const run = await page('POST', '/api/agent/stream', admin, {
      message: 'hello',
    });
    is(run.status, 200);
    for await (const _event of parseSse(run.body as ReadableStream<Uint8Array>)) {
      // read to the end
    }
    assistantTools = (seen[0]?.tools ?? []).map((t) => ({
      name: t.name,
      input_schema: t.inputSchema,
    }));
    is(assistantTools.length > 5, true);
  });

  it('says one thing', () => {
    expect(tools.length).toBeGreaterThan(10);
    assertContractAgrees({
      actions: app.services.actions.all,
      document,
      tools,
      assistantTools,
      routes: ACTION_ROUTES,
      // an agent runs at most as an editor, whoever its person is
      agentRoleCap: { role: 'editor', rank: ROLE_RANK },
    });
  });

  /* One reply of each output form, through the web route and through MCP. */
  const found = (name: string): Json => tools.find((t: Json) => t.name === name);
  const route = (name: string) => {
    const r = (ACTION_ROUTES as Record<string, { method: string; path: string }>)[name];
    if (!r) throw new Error(`no route for ${name}`);
    return r;
  };

  async function web(name: string, input: Record<string, string>, query = '') {
    const r = route(name);
    const path = r.path.replace(/:(\w+)/g, (_m, k: string) => encodeURIComponent(input[k] ?? ''));
    const res = await page(r.method, `${path}${query}`, admin, r.method === 'GET' ? undefined : {});
    const body = (await res.json()) as Json;
    expect([name, res.status]).toEqual([name, 200]);
    // the real reply is what the document says for this method, path and status
    assertResponseMatches(document, r.method, path, res.status, body);
    return body;
  }

  it('object form: mark_notification_read answers { ok, unreadCount } on the web and { unreadCount } over MCP', async () => {
    // two notifications for the admin to read
    for (let i = 0; i < 2; i++) {
      expect((await pageJson('POST', '/api/admin/notifications/test', admin, {})).status).toBe(200);
    }
    const listed = await pageJson('GET', '/api/notifications?unread=1', admin);
    const [first, second] = listed.body.notifications as { id: string }[];
    expect(first && second).toBeTruthy();

    const before = (await pageJson('GET', '/api/notifications/unread-count', admin)).body
      .unreadCount as number;
    const webReply = await web('mark_notification_read', { id: first?.id ?? '' });
    expect(webReply).toEqual({ ok: true, unreadCount: before - 1 });

    const tool = found('mark_notification_read');
    expect(tool.outputSchema).toBeDefined();
    const result = await callTool('mark_notification_read', { id: second?.id });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toEqual({ unreadCount: before - 2 });
    expect(validate(tool.outputSchema as Schema, result.structuredContent).ok).toBe(true);
  });

  it('anyOf of objects: list_transactions with no query and with a page query', async () => {
    const tool = found('list_transactions');
    expect(tool.outputSchema.anyOf).toHaveLength(2);

    const plain = await web('list_transactions', {});
    expect(Object.keys(plain).toSorted()).toEqual(['ok', 'transactions']);
    const paged = await web('list_transactions', {}, '?page=1&pageSize=5');
    expect(Object.keys(paged).toSorted()).toEqual([
      'facets',
      'ok',
      'page',
      'pageSize',
      'total',
      'transactions',
    ]);

    const viaMcp = await callTool('list_transactions', {});
    expect(viaMcp.isError).toBe(false);
    expect(Object.keys(viaMcp.structuredContent)).toEqual(['transactions']);
    expect(validate(tool.outputSchema as Schema, viaMcp.structuredContent).ok).toBe(true);
    const pagedMcp = await callTool('list_transactions', { page: 1, pageSize: 5 });
    expect(pagedMcp.isError).toBe(false);
    // the page's total and facets survive the allow-list: the second branch matched, not the first
    expect(pagedMcp.structuredContent.total).toBe(paged.total);
    expect(pagedMcp.structuredContent.facets).toEqual(paged.facets);
    expect(validate(tool.outputSchema as Schema, pagedMcp.structuredContent).ok).toBe(true);
  });

  it('anyOf of objects told apart by kind: show_chart answers one visual branch on the web and over MCP', async () => {
    const tool = found('show_chart');
    expect(tool.outputSchema).toBeDefined();
    const input = { title: 'Spend', chart: 'bar', query: { dataset: 'transactions' } };
    const webReply = await pageJson('POST', '/api/actions/show_chart', admin, { input });
    expect(webReply.status).toBe(200);
    assertResponseMatches(document, 'POST', '/api/actions/show_chart', 200, webReply.body);
    expect(webReply.body.result.kind).toBe('chart');
    const viaMcp = await callTool('show_chart', input);
    expect(viaMcp.isError).toBe(false);
    expect(viaMcp.structuredContent.kind).toBe('chart');
    expect(validate(tool.outputSchema as Schema, viaMcp.structuredContent).ok).toBe(true);
  });

  it('no output declared: an action still on the ratchet is documented as an open object and sends its result unchanged', async () => {
    const name = 'get_settings';
    expect(CONTRACT_OUTPUT_TODO).toContain(name);
    expect(found(name).outputSchema).toBeUndefined();
    const webReply = await web(name, {});
    expect(webReply.ok).toBe(true);
    const viaMcp = await callTool(name, {});
    expect(viaMcp.isError).toBe(false);
    // the agent runs as an editor, so the admin-only setting is not in what it reads
    const { 'agents.enabled': _adminOnly, ...visible } = webReply.settings;
    expect(viaMcp.structuredContent).toEqual({ settings: visible });
  });
});

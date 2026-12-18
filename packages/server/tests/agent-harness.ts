import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { defineAction } from '../src/actions/define.ts';
import { createActionRegistry } from '../src/actions/registry.ts';
import { SERVER_MIGRATIONS } from '../src/agents/migrations.ts';
import { createAgentStore } from '../src/agents/store.ts';
import { openTestDb, type TestDb, type TestTarget } from '../src/db/test-databases.ts';
import { createApiServer } from '../src/http/server.ts';
import type { Principal, Route } from '../src/http/types.ts';
import { silentLogger } from '../src/log/logger.ts';
import { createMcpRoutes } from '../src/mcp/door.ts';
import { type AgentOAuthOptions, createAgentOAuth } from '../src/oauth/index.ts';

/* A whole app in a test: the package's own tables on a real database, the sign-in routes and the
   MCP door on a real HTTP server, a fake agent client whose metadata document is served from a
   second local server, and a clock the test moves. */

export const roleRank = { viewer: 0, editor: 1, admin: 2 } as Record<string, number>;
export const notes = new Map<string, string>();

export const actions = [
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
];

export const person = (id: string, role = 'editor'): Principal => ({
  id,
  name: `Person ${id}`,
  email: `${id}@example.test`,
  role,
});

export const b64 = (buf: Buffer) => buf.toString('base64url');
export function pkce() {
  const verifier = b64(randomBytes(32));
  return { verifier, challenge: b64(createHash('sha256').update(verifier).digest()) };
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}
const listen = (s: Server, port = 0) =>
  new Promise<number>((r) =>
    s.listen(port, '127.0.0.1', () => r((s.address() as AddressInfo).port)),
  );

export interface Harness {
  origin: string;
  mcpUrl: string;
  db: TestDb['db'];
  store: ReturnType<typeof createAgentStore>;
  oauth: ReturnType<typeof createAgentOAuth>;
  users: Map<string, Principal | null>;
  clientId: string;
  /** The callback the fake client uses (a loopback port, never listened on). */
  redirectUri: string;
  setClock(d: Date): void;
  advance(ms: number): void;
  now(): Date;
  /** The client's document changes under it, as a hostile one might. */
  clientDoc: { client_id: string; client_name: string; redirect_uris: string[] } | { raw: string };
  form(
    path: string,
    body: Record<string, string>,
    headers?: Record<string, string>,
  ): Promise<Response>;
  rpc(
    token: string,
    method: string,
    params?: object,
  ): Promise<{ status: number; headers: Headers; json: ReturnType<typeof JSON.parse> }>;
  /** Runs authorize and returns the request id the consent page would be given. */
  authorize(extra?: Record<string, string | null>, pk?: { challenge: string }): Promise<Response>;
  /** authorize, then read and approve as `who`: the redirect back with code and state. */
  approve(who: Principal, pk: { challenge: string }, state?: string): Promise<URL>;
  /** The whole sign-in: tokens for a new connection of `who`. */
  signIn(
    who: Principal,
    state?: string,
  ): Promise<{ access: string; refresh: string; connectionId: string; clientId: string }>;
  close(): Promise<void>;
}

export async function startHarness(
  target: TestTarget,
  options: {
    oauth?: Partial<AgentOAuthOptions>;
    callsPerMinute?: number;
    /** Authorize calls come from the socket's one address (to test its limit); by default each
        comes from a new address, so the many sign-ins of a test do not meet the limit. */
    fixedAddress?: boolean;
  } = {},
): Promise<Harness> {
  const t = await openTestDb(target, {
    migrations: [{ namespace: 'server', migrations: SERVER_MIGRATIONS }],
  });
  let clock = new Date('2026-12-16T10:00:00.000Z');
  let addressCount = 0;
  const users = new Map<string, Principal | null>();
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const mcpPath = '/api/mcp';
  const redirectUri = 'http://127.0.0.1:53682/callback';

  // the fake client's metadata document, served from its own local server
  const docServer = createServer((req, res) => {
    if (req.url !== '/client.json') {
      res.writeHead(404).end();
      return;
    }
    const doc = harness.clientDoc;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('raw' in doc ? doc.raw : JSON.stringify(doc));
  });
  const docPort = await listen(docServer);
  const clientId = `http://127.0.0.1:${docPort}/client.json`;

  const store = createAgentStore({
    db: t.db,
    loadUser: async (id) => users.get(id) ?? null,
    resource: `${origin}${mcpPath}`,
    callsPerMinute: options.callsPerMinute ?? 1000,
    now: () => clock,
  });
  const oauth = createAgentOAuth({
    db: t.db,
    store,
    origin,
    consentPath: '/connect/agent',
    mcpPath,
    tokenPrefix: 'test_',
    resourceName: 'Test app',
    allowHttpClientIds: true,
    ip: (ctx) =>
      ctx.url.pathname === '/oauth/authorize' && !options.fixedAddress
        ? `test-${++addressCount}`
        : (ctx.req.socket?.remoteAddress ?? ''),
    fetchDoc: async (url) => {
      // Only the fixture owns a document here. Unknown client IDs are unreachable in
      // this test world; never make its result wait on public DNS or a proxy.
      if (new URL(url).origin !== new URL(clientId).origin) return null;
      const res = await fetch(url, { redirect: 'manual' });
      return {
        status: res.status,
        contentType: res.headers.get('content-type'),
        body: await res.text(),
        redirected: res.status >= 300 && res.status < 400,
      };
    },
    now: () => clock,
    ...options.oauth,
  });

  const routes: Route[] = [
    ...oauth.routes,
    ...createMcpRoutes({
      registry: createActionRegistry(actions, { roleRank }),
      serverInfo: { name: 'test-app', version: '1' },
      authenticate: store.authenticate,
      grants: store.grants,
      audit: store.audit,
      limit: store.limit,
      roleCap: 'editor',
      resourceMetadataUrl: oauth.urls.protectedResourceMetadata,
      now: () => clock,
    }),
  ];
  const api = createApiServer({
    routes,
    settings: { allowedOrigins: [origin], publicHosts: [] },
    authenticate: async () => null,
    log: silentLogger,
    routedPrefixes: oauth.routedPrefixes,
  });
  await listen(api, port);

  let n = 0;
  const harness: Harness = {
    origin,
    mcpUrl: `${origin}${mcpPath}`,
    db: t.db,
    store,
    oauth,
    users,
    clientId,
    redirectUri,
    setClock: (d) => {
      clock = d;
    },
    advance: (ms) => {
      clock = new Date(clock.getTime() + ms);
    },
    now: () => clock,
    clientDoc: {
      client_id: clientId,
      client_name: 'Test Agent',
      redirect_uris: ['http://127.0.0.1/callback'],
    },
    form: (path, body, headers = {}) =>
      fetch(`${origin}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
        body: new URLSearchParams(body).toString(),
      }),
    async rpc(token, method, params = {}) {
      const res = await fetch(`${origin}${mcpPath}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }),
      });
      const text = await res.text();
      return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
    },
    authorize(extra = {}, pk = pkce()) {
      const q = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: pk.challenge,
        code_challenge_method: 'S256',
        state: 'st-1',
        resource: `${origin}${mcpPath}`,
      });
      for (const [k, v] of Object.entries(extra)) {
        if (v === null) q.delete(k);
        else q.set(k, v);
      }
      return fetch(`${origin}/oauth/authorize?${q}`, { redirect: 'manual' });
    },
    async approve(who, pk, state = 'st-1') {
      const res = await harness.authorize({ state }, pk);
      const reqId =
        new URL(res.headers.get('location') ?? '', origin).searchParams.get('req') ?? '';
      await oauth.readRequest(reqId, who);
      const { redirectTo } = await oauth.approveRequest(reqId, who);
      return new URL(redirectTo);
    },
    async signIn(who, state) {
      users.set(who.id, who);
      const pk = pkce();
      const back = await harness.approve(who, pk, state);
      const res = await harness.form('/oauth/token', {
        grant_type: 'authorization_code',
        code: back.searchParams.get('code') ?? '',
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: pk.verifier,
        resource: `${origin}${mcpPath}`,
      });
      const body = (await res.json()) as { access_token: string; refresh_token: string };
      const [conn] = (await store.listConnections(who.id)).filter((c) => c.state === 'active');
      return {
        access: body.access_token,
        refresh: body.refresh_token,
        connectionId: conn?.id ?? '',
        clientId,
      };
    },
    async close() {
      api.closeAllConnections();
      await new Promise<void>((r) => api.close(() => r()));
      docServer.closeAllConnections();
      await new Promise<void>((r) => docServer.close(() => r()));
      await t.close();
    },
  };
  return harness;
}

/* Agent access, end to end through the real app (docs/AGENT-ACCESS.md, milestone 2c): an agent
   finds the sign-in, a person approves it on the consent calls, and over /api/mcp the agent can do
   what that person can, read-only until they allow each write, until the connection ends. The
   agent is a plain HTTP client; its metadata document is served from a second local server. */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assistantRegistry } from './services/actions/define.ts';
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

let app: TestApp;
let docServer: Server;
let clientId = '';
let resource = '';
let viewer = '';
let admin = '';
const REDIRECT = 'http://127.0.0.1:53682/callback';

const b64 = (buf: Buffer) => buf.toString('base64url');
const pkce = () => {
  const verifier = b64(randomBytes(32));
  return { verifier, challenge: b64(createHash('sha256').update(verifier).digest()) };
};

/* The page's own calls: a signed-in browser, so a cookie and the app's Origin. */
const page = (method: string, path: string, cookie: string, body?: unknown) =>
  fetch(`${app.base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
const pageJson = async (
  method: string,
  path: string,
  cookie: string,
  body?: unknown,
): Promise<{ status: number; body: Json }> => {
  const res = await page(method, path, cookie, body);
  return { status: res.status, body: await res.json() };
};

const setAgents = (on: boolean) =>
  pageJson('PUT', '/api/settings', admin, { 'agents.enabled': on });

/* The agent: no cookie, no Origin, a bearer token. */
const rpc = async (token: string, method: string, params: object = {}, id = 1) => {
  const res = await fetch(`${app.base}/api/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : null) as Json };
};
const call = (token: string, name: string, args: object = {}) =>
  rpc(token, 'tools/call', { name, arguments: args });

const form = (path: string, body: Record<string, string>) =>
  fetch(`${app.base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });

const authorize = (pk: { challenge: string }) =>
  fetch(
    `${app.base}/oauth/authorize?${new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: pk.challenge,
      code_challenge_method: 'S256',
      state: 'st-1',
      resource,
    })}`,
    { redirect: 'manual' },
  );

/* A step of the sign-in that must go as expected (a test's own `expect` cannot sit in a helper). */
function is<T>(actual: T, expected: T): void {
  if (actual !== expected) {
    throw new Error(`sign-in step: expected ${String(expected)}, got ${String(actual)}`);
  }
}

/* The whole sign-in as `cookie`'s person: authorize, read and approve on the consent calls,
   exchange the code. Returns the tokens and the new connection's id. */
async function connect(cookie: string, label?: string) {
  const pk = pkce();
  const res = await authorize(pk);
  is(res.status, 302);
  const to = new URL(res.headers.get('location') ?? '', app.base);
  is(to.pathname, '/connect/agent');
  const reqId = to.searchParams.get('req') ?? '';
  const read = await pageJson('GET', `/api/agent-access/requests/${reqId}`, cookie);
  is(read.status, 200);
  const approved = await pageJson(
    'POST',
    `/api/agent-access/requests/${reqId}/approve`,
    cookie,
    label ? { label } : {},
  );
  is(approved.status, 200);
  const back = new URL(approved.body.redirectTo);
  is(back.origin + back.pathname, 'http://127.0.0.1:53682/callback');
  is(back.searchParams.get('state'), 'st-1');
  const tokens = await form('/oauth/token', {
    grant_type: 'authorization_code',
    code: back.searchParams.get('code') ?? '',
    redirect_uri: REDIRECT,
    client_id: clientId,
    code_verifier: pk.verifier,
    resource,
  });
  is(tokens.status, 200);
  const body = (await tokens.json()) as { access_token: string; refresh_token: string };
  const list = await pageJson('GET', '/api/agent-access/connections', cookie);
  const connection = list.body.connections[0];
  return { access: body.access_token, refresh: body.refresh_token, connection: connection.id };
}

beforeAll(async () => {
  // the agent's client metadata document (a "Client ID Metadata Document"), served locally
  docServer = createServer((req, res) => {
    if (req.url !== '/client.json') return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        client_id: clientId,
        client_name: 'Test Agent',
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
  resource = app.services.agentAccess.urls.resource;
  viewer = await app.signIn(VIEWER_EMAIL, VIEWER_PASSWORD);
  admin = await app.signIn(ADMIN_EMAIL);
});

afterAll(async () => {
  await app.close();
  docServer.closeAllConnections();
  await new Promise<void>((r) => docServer.close(() => r()));
});

describe('agent access is off by default', () => {
  it('answers 404 at the MCP route, the sign-in and the metadata, and the consent page says it is off', async () => {
    for (const path of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/api/mcp',
      '/.well-known/oauth-authorization-server',
      '/oauth/authorize',
    ]) {
      expect([path, (await fetch(`${app.base}${path}`)).status]).toEqual([path, 404]);
    }
    expect((await form('/oauth/token', { grant_type: 'refresh_token' })).status).toBe(404);
    expect((await form('/oauth/revoke', { token: 'x' })).status).toBe(404);
    expect((await rpc('anything', 'tools/list')).status).toBe(404);

    const read = await pageJson('GET', '/api/agent-access/requests/abc', viewer);
    expect(read.status).toBe(503);
    expect(read.body.error.code).toBe('agents_disabled');
    const list = await pageJson('GET', '/api/agent-access/connections', viewer);
    expect(list.body).toEqual({
      ok: true,
      enabled: false,
      connections: [],
      defaultRoleCap: 'editor',
      roleCapOptions: ['viewer'],
    });
  });

  it('is an admin choice: a viewer cannot turn it on, and the setting is not shown to them', async () => {
    expect((await setAgents(false)).status).toBe(200);
    const refused = await pageJson('PUT', '/api/settings', viewer, { 'agents.enabled': true });
    expect(refused.status).toBe(403);
    const seen = await pageJson('GET', '/api/settings', viewer);
    expect(seen.body.settings).not.toHaveProperty('agents.enabled');
    const seenByAdmin = await pageJson('GET', '/api/settings', admin);
    expect(seenByAdmin.body.settings['agents.enabled']).toBe(false);
  });
});

describe('an agent connected by a person', () => {
  let token = '';
  let connection = '';

  beforeAll(async () => {
    is((await setAgents(true)).status, 200);
  });

  it('is told where to sign in by a 401 and finds the metadata documents', async () => {
    const res = await fetch(`${app.base}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain(
      '/.well-known/oauth-protected-resource/api/mcp',
    );
    const doc = await fetch(`${app.base}/.well-known/oauth-protected-resource/api/mcp`);
    expect(doc.status).toBe(200);
    expect(((await doc.json()) as Json).resource).toBe(resource);
    expect((await fetch(`${app.base}/.well-known/oauth-authorization-server`)).status).toBe(200);
  });

  it('shows the person the client, its hosts and that it runs on this computer, and binds the request to them', async () => {
    const res = await authorize(pkce());
    const reqId =
      new URL(res.headers.get('location') ?? '', app.base).searchParams.get('req') ?? '';
    const read = await pageJson('GET', `/api/agent-access/requests/${reqId}`, viewer);
    expect(read.body.request).toMatchObject({
      requestId: reqId,
      clientName: 'Test Agent',
      clientHost: new URL(clientId).host,
      redirectHost: '127.0.0.1:53682',
      loopback: true,
    });
    // another signed-in person gets the answer an unknown request gets, and cannot approve it
    expect((await pageJson('GET', `/api/agent-access/requests/${reqId}`, admin)).status).toBe(404);
    const stolen = await pageJson('POST', `/api/agent-access/requests/${reqId}/approve`, admin, {});
    expect(stolen.status).toBe(404);
    expect(stolen.body.error.code).toBe('request_not_found');
    // the person can say no: the agent gets access_denied
    const denied = await pageJson('POST', `/api/agent-access/requests/${reqId}/deny`, viewer, {});
    expect(new URL(denied.body.redirectTo).searchParams.get('error')).toBe('access_denied');
    expect((await pageJson('GET', `/api/agent-access/requests/${reqId}`, viewer)).status).toBe(404);
    expect((await pageJson('GET', '/api/agent-access/requests/nope', viewer)).status).toBe(404);
  });

  it('signs in as the person, lists reads and no sensitive tool, and reads their data', async () => {
    ({ access: token, connection } = await connect(viewer, 'My laptop'));
    const tools = ((await rpc(token, 'tools/list')).json.result.tools as Json[]).map(
      (t: Json) => t.name as string,
    );
    expect(tools).toContain('list_transactions');
    expect(tools).toContain('get_notification_preferences');
    // writes are listed (so granting works without reconnecting) but marked
    const marked = (await rpc(token, 'tools/list')).json.result.tools.find(
      (t: Json) => t.name === 'update_notification_preferences',
    );
    expect(marked.description).toMatch(/Not allowed yet/);
    for (const hidden of [
      'change_password',
      'list_sessions',
      'revoke_session',
      'revoke_other_sessions',
      'update_settings',
      'get_email',
      'invite_user',
      'update_user',
      'broadcast_notification',
      // the person's own agent management is never offered to an agent
      'read_agent_request',
      'approve_agent_request',
      'deny_agent_request',
      'list_agent_connections',
      'revoke_agent_connection',
      'list_agent_grants',
      'grant_agent_write',
      'set_agent_role_cap',
      'revoke_agent_write',
      'list_agent_audit',
      // above a viewer
      'get_audit_log',
      'list_emails',
    ]) {
      expect(tools).not.toContain(hidden);
    }

    const read = await call(token, 'list_transactions');
    expect(read.json.result.isError).toBe(false);
    expect(read.json.result.structuredContent).toBeTypeOf('object');
    expect(JSON.stringify(read.json.result.structuredContent).length).toBeGreaterThan(50);
    const asked = await call(token, 'get_notification_preferences');
    expect(asked.json.result.isError).toBe(false);
  });

  it('refuses a sensitive action and one that is not for agents, however they ask', async () => {
    for (const name of ['change_password', 'list_sessions', 'grant_agent_write']) {
      const res = await call(token, name, {});
      // sensitive: a refusal in words; page-only: an unknown tool, so nothing is learned
      expect([name, res.json.error?.code ?? res.json.result?.isError]).not.toEqual([name, false]);
    }
  });

  it('refuses a write until the person allows that action, then runs it, as an agent', async () => {
    const prefs = {
      preferences: [{ kind: 'team', inApp: false, email: false }],
    };
    const before = await pageJson('GET', '/api/notifications/preferences', viewer);
    const team = (b: Json) => b.body.preferences.find((p: Json) => p.kind === 'team');
    expect(team(before).inApp).toBe(true);

    const refused = await call(token, 'update_notification_preferences', prefs);
    expect(refused.json.result.isError).toBe(true);
    expect(refused.json.result.content[0].text).toMatch(/Not allowed yet/);
    expect(team(await pageJson('GET', '/api/notifications/preferences', viewer)).inApp).toBe(true);

    // what the page offers to allow: only writes this person could run and an agent may ever run
    const grants = await pageJson(
      'GET',
      `/api/agent-access/connections/${connection}/grants`,
      viewer,
    );
    const names = grants.body.writes.map((w: Json) => w.name);
    expect(names).toContain('update_notification_preferences');
    expect(names).toContain('mark_notification_read');
    // an action that asks first is offered too: the agent asks for an approval link
    expect(names).toContain('delete_view');
    for (const never of [
      'change_password',
      'revoke_other_sessions',
      'update_settings',
      'invite_user',
      'send_test_notification', // admin only
      'grant_agent_write', // not for agents
    ]) {
      expect(names).not.toContain(never);
    }
    expect(grants.body.writes.every((w: Json) => w.granted === false)).toBe(true);

    // and the server refuses to record a grant the page would not offer
    for (const action of [
      'change_password',
      'grant_agent_write',
      'send_test_notification',
      'nope',
    ]) {
      const bad = await pageJson(
        'PUT',
        `/api/agent-access/connections/${connection}/grants/${action}`,
        viewer,
        {},
      );
      expect([action, bad.status, bad.body.error.code]).toEqual([action, 400, 'not_grantable']);
    }
    // nobody else can allow anything on this person's connection
    const other = await pageJson(
      'PUT',
      `/api/agent-access/connections/${connection}/grants/update_notification_preferences`,
      admin,
      {},
    );
    expect(other.status).toBe(404);

    const allowed = await pageJson(
      'PUT',
      `/api/agent-access/connections/${connection}/grants/update_notification_preferences`,
      viewer,
      {},
    );
    expect(allowed.status).toBe(200);
    const ran = await call(token, 'update_notification_preferences', prefs);
    expect(ran.json.result.isError).toBe(false);
    expect(team(await pageJson('GET', '/api/notifications/preferences', viewer)).inApp).toBe(false);

    // another write the person did not allow is still refused
    const still = await call(token, 'mark_all_notifications_read');
    expect(still.json.result.isError).toBe(true);

    // taking the grant back works on the next call
    await pageJson(
      'DELETE',
      `/api/agent-access/connections/${connection}/grants/update_notification_preferences`,
      viewer,
    );
    const again = await call(token, 'update_notification_preferences', {
      preferences: [{ kind: 'team', inApp: true, email: false }],
    });
    expect(again.json.result.isError).toBe(true);
    const listed = await pageJson(
      'GET',
      `/api/agent-access/connections/${connection}/grants`,
      viewer,
    );
    expect(listed.body.writes.every((w: Json) => w.granted === false)).toBe(true);
  });

  it('reads a stored file only once allowed (listed with the writes), and sets an avatar like a write', async () => {
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(64, 1),
    ]);
    const up = await fetch(`${app.base}/api/account/avatar`, {
      method: 'PUT',
      headers: { 'content-type': 'image/png', origin: ORIGIN, cookie: viewer },
      body: png,
    });
    expect(up.status).toBe(200);
    const id = ((await up.json()) as { avatarUrl: string }).avatarUrl.split('/').pop() ?? '';

    const refused = await call(token, 'get_file', { id });
    expect(refused.json.result.isError).toBe(true);
    expect(refused.json.result.content[0].text).toMatch(/Not allowed yet/);

    const names = (
      await pageJson('GET', `/api/agent-access/connections/${connection}/grants`, viewer)
    ).body.writes.map((w: Json) => w.name);
    expect(names).toContain('get_file');
    expect(names).toContain('set_avatar');

    const base = `/api/agent-access/connections/${connection}/grants`;
    is((await pageJson('PUT', `${base}/get_file`, viewer, {})).status, 200);
    const read = await call(token, 'get_file', { id });
    expect(read.json.result.isError).toBe(false);
    expect(read.json.result.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    expect(Buffer.from(read.json.result.content[1].data, 'base64').equals(png)).toBe(true);

    // a type lie is refused before anything is stored; set_avatar still needs its own grant
    const notYet = await call(token, 'set_avatar', { file: png.toString('base64') });
    expect(notYet.json.result.content[0].text).toMatch(/Not allowed yet/);
    is((await pageJson('PUT', `${base}/set_avatar`, viewer, {})).status, 200);
    const lie = await call(token, 'set_avatar', { file: Buffer.from('<svg/>').toString('base64') });
    expect(lie.json.result.isError).toBe(true);
    const set = await call(token, 'set_avatar', { file: png.toString('base64') });
    expect(set.json.result.isError).toBe(false);
    expect(set.json.result.structuredContent.avatarUrl).toMatch(/^\/api\/files\//);

    // tidy: take the grants back so later tests start read-only
    await pageJson('DELETE', `${base}/get_file`, viewer);
    await pageJson('DELETE', `${base}/set_avatar`, viewer);
  });

  it('records every call, and shows the person theirs and nobody else’s', async () => {
    const mine = await pageJson('GET', '/api/agent-access/audit', viewer);
    const rows = mine.body.entries as Json[];
    expect(rows.some((r) => r.action === 'list_transactions' && r.outcome === 'ok')).toBe(true);
    expect(
      rows.some(
        (r) =>
          r.action === 'update_notification_preferences' &&
          r.outcome === 'refused' &&
          r.code === 'not_granted',
      ),
    ).toBe(true);
    expect(
      rows.some((r) => r.action === 'update_notification_preferences' && r.outcome === 'ok'),
    ).toBe(true);
    expect(rows.every((r) => r.connectionId === connection)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('"input"');
    expect((await pageJson('GET', '/api/agent-access/audit', admin)).body.entries).toEqual([]);
  });

  it('shows the person their connection, and an admin may end it, and nobody else', async () => {
    const list = await pageJson('GET', '/api/agent-access/connections', viewer);
    expect(list.body.enabled).toBe(true);
    expect(list.body.connections).toEqual([
      expect.objectContaining({
        id: connection,
        clientName: 'Test Agent',
        label: 'My laptop',
        lastUsedAt: expect.any(String),
      }),
    ]);
    // the admin does not see it in their own list
    expect(
      (await pageJson('GET', '/api/agent-access/connections', admin)).body.connections,
    ).toEqual([]);
  });

  it('stops at once when the person disconnects it', async () => {
    const gone = await pageJson('DELETE', `/api/agent-access/connections/${connection}`, viewer);
    expect(gone.status).toBe(200);
    expect((await rpc(token, 'tools/list')).status).toBe(401);
    expect(
      (await pageJson('DELETE', `/api/agent-access/connections/${connection}`, viewer)).status,
    ).toBe(404);
  });

  it('can be ended by an admin', async () => {
    const a = await connect(viewer);
    expect(
      (await pageJson('DELETE', `/api/agent-access/connections/${a.connection}`, admin)).status,
    ).toBe(200);
    expect((await rpc(a.access, 'tools/list')).status).toBe(401);
  });

  it('acts as the role its person sets for that connection: an admin read is invisible at the default, visible once raised, invisible again once lowered', async () => {
    const a = await connect(admin, 'Admin laptop');
    const toolNames = async () =>
      ((await rpc(a.access, 'tools/list')).json.result.tools as Json[]).map((t: Json) => t.name);
    const setCap = (roleCap: string | null, cookie = admin, id = a.connection) =>
      pageJson('PUT', `/api/agent-access/connections/${id}/role-cap`, cookie, { roleCap });
    const endsInDays = async () => {
      const list = await pageJson('GET', '/api/agent-access/connections', admin);
      const mine = list.body.connections.find((c: Json) => c.id === a.connection);
      return { mine, days: (Date.parse(mine.expiresAt) - Date.now()) / 86_400_000 };
    };

    // the default: an editor, though the person is an admin
    const before = await endsInDays();
    expect(before.mine).toMatchObject({ roleCap: 'editor', capRaised: false });
    expect(before.days).toBeGreaterThan(80);
    expect(await toolNames()).not.toContain('get_audit_log');
    expect((await call(a.access, 'get_audit_log')).json.error.code).toBe(-32602);

    // the person raises it: the admin read is listed and runs, and the connection now ends within 14 days
    const raised = await setCap('admin');
    expect(raised.status).toBe(200);
    expect(raised.body).toMatchObject({ roleCap: 'admin', capRaised: true });
    const after = await endsInDays();
    expect(after.mine).toMatchObject({ roleCap: 'admin', capRaised: true });
    expect(after.days).toBeLessThanOrEqual(14);
    expect(after.days).toBeGreaterThan(13);
    const raisedTools = await toolNames();
    expect(raisedTools).toContain('get_audit_log');
    expect(raisedTools).toContain('list_emails');
    expect((await call(a.access, 'get_audit_log')).json.result.isError).toBe(false);
    // whatever the cap, sensitive and page-only actions are never listed, and the agent cannot
    // change its own cap: it is not a tool, so it gets "unknown tool"
    for (const never of [
      'change_password',
      'list_sessions',
      'update_settings',
      'update_user',
      'invite_user',
      'grant_agent_write',
      'set_agent_role_cap',
      // the Errors page's actions are the person's own (agent: false)
      'list_errors',
      'get_error',
      'set_error_status',
    ]) {
      expect(raisedTools).not.toContain(never);
    }
    for (const name of ['list_errors', 'get_error', 'set_error_status']) {
      expect((await call(a.access, name, {})).json.error.code).toBe(-32602);
    }
    const self = await call(a.access, 'set_agent_role_cap', {
      connectionId: a.connection,
      roleCap: 'admin',
    });
    expect(self.json.error.code).toBe(-32602);

    // lowered again: invisible again, and the end date is not lengthened
    const lowered = await setCap(null);
    expect(lowered.status).toBe(200);
    expect(lowered.body).toMatchObject({ roleCap: 'editor', capRaised: false });
    expect(await toolNames()).not.toContain('get_audit_log');
    expect((await call(a.access, 'get_audit_log')).json.error.code).toBe(-32602);
    const lowered2 = await endsInDays();
    expect(lowered2.days).toBeLessThanOrEqual(14);

    // a cap can be set only for one's own connection, and never above one's own role
    const v = await connect(viewer, 'Viewer laptop');
    expect((await setCap('viewer', admin, v.connection)).status).toBe(404);
    const tooHigh = await setCap('admin', viewer, v.connection);
    expect(tooHigh.status).toBe(403);
    expect(tooHigh.body.error.code).toBe('cap_above_role');
    expect((await setCap('editor', viewer, v.connection)).status).toBe(403);
    expect((await setCap('viewer', viewer, v.connection)).status).toBe(200);
    // an unknown role is refused by the input check
    expect((await setCap('owner', viewer, v.connection)).status).toBe(400);
    expect((await setCap('viewer', viewer, 'no-such-connection')).status).toBe(404);
    // an agent that is a viewer gets only viewer actions, and a connection that was revoked has no cap to set
    const viewerTools = ((await rpc(v.access, 'tools/list')).json.result.tools as Json[]).map(
      (t: Json) => t.name,
    );
    expect(viewerTools).toContain('list_transactions');
    for (const id of [a.connection, v.connection]) {
      const owner = id === a.connection ? admin : viewer;
      expect((await pageJson('DELETE', `/api/agent-access/connections/${id}`, owner)).status).toBe(
        200,
      );
    }
    expect((await setCap('viewer', viewer, v.connection)).status).toBe(404);
  });

  it('is cut off when the person changes their password', async () => {
    const a = await connect(viewer);
    expect((await rpc(a.access, 'tools/list')).status).toBe(200);
    const changed = await pageJson('POST', '/api/account/password', viewer, {
      currentPassword: VIEWER_PASSWORD,
      newPassword: 'quiet harbour lantern 4821',
    });
    expect(changed.status).toBe(200);
    expect((await rpc(a.access, 'tools/list')).status).toBe(401);
    // the refresh token died with the connection
    const refreshed = await form('/oauth/token', {
      grant_type: 'refresh_token',
      refresh_token: a.refresh,
      client_id: clientId,
    });
    expect(refreshed.status).toBe(400);
  });

  it('still cuts the agent off when the immediate revoke fails: the queued job retries it', async () => {
    const a = await connect(viewer);
    const store = app.services.agentAccess.store;
    const spy = vi.spyOn(store, 'revokeAllForUser').mockRejectedValueOnce(new Error('db blip'));
    try {
      const ended = await pageJson('POST', '/api/account/sessions/revoke-others', viewer, {});
      // the sign-out stands even though the revoke after it failed
      expect(ended.status).toBe(200);
      expect((await rpc(a.access, 'tools/list')).status).toBe(200);
      const queued = await app.db.query<{ kind: string }>(
        "SELECT kind FROM jobs WHERE kind = 'revoke_agent_access' AND status = 'queued'",
      );
      expect(queued.length).toBeGreaterThan(0);
      spy.mockRestore();
      await app.services.jobs.tick();
      await app.services.jobs.idle();
      expect((await rpc(a.access, 'tools/list')).status).toBe(401);
    } finally {
      spy.mockRestore();
    }
  });

  it('is cut off when the person signs out their other sessions', async () => {
    const a = await connect(viewer);
    const ended = await pageJson('POST', '/api/account/sessions/revoke-others', viewer, {});
    expect(ended.status).toBe(200);
    expect((await rpc(a.access, 'tools/list')).status).toBe(401);
  });

  it('is switched off by an admin at the door, and works again when switched back on', async () => {
    const a = await connect(viewer);
    expect((await rpc(a.access, 'tools/list')).status).toBe(200);
    await setAgents(false);
    expect((await rpc(a.access, 'tools/list')).status).toBe(404);
    expect((await fetch(`${app.base}/.well-known/oauth-protected-resource`)).status).toBe(404);
    // the person can still see and end what they connected while it is off
    const list = await pageJson('GET', '/api/agent-access/connections', viewer);
    expect(list.body.enabled).toBe(false);
    expect(list.body.connections).toHaveLength(1);
    await setAgents(true);
    expect((await rpc(a.access, 'tools/list')).status).toBe(200);
  });

  it('stops when the person is suspended', async () => {
    const a = await connect(viewer);
    expect((await rpc(a.access, 'tools/list')).status).toBe(200);
    const users = await pageJson('GET', '/api/users', admin);
    const vic = users.body.users.find((u: Json) => u.email === VIEWER_EMAIL);
    const suspended = await pageJson('PATCH', `/api/users/${vic.id}`, admin, {
      status: 'suspended',
    });
    expect(suspended.status).toBe(200);
    expect((await rpc(a.access, 'tools/list')).status).toBe(401);
  });
});

describe('the in-app assistant', () => {
  it('is never offered the agent access actions', () => {
    const user = { id: 'u', name: 'A', email: 'a@example.test', role: 'admin' as const };
    const names = assistantRegistry(app.services.actions)
      .list(user)
      .map((a) => a.name);
    const all = app.services.actions.list(user).map((a) => a.name);
    for (const name of [
      'read_agent_request',
      'approve_agent_request',
      'deny_agent_request',
      'list_agent_connections',
      'revoke_agent_connection',
      'list_agent_grants',
      'grant_agent_write',
      'set_agent_role_cap',
      'revoke_agent_write',
      'list_agent_audit',
      'list_errors',
      'get_error',
      'set_error_status',
    ]) {
      expect(all).toContain(name);
      expect(names).not.toContain(name);
    }
  });
});

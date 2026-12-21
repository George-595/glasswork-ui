/* Approval links, end to end through the real app (docs/AGENT-ACCESS.md): an agent asks to run an
   action that asks first (`confirm`), the person sees what is asked and decides on the page, and
   an approved call runs once. Its own app, so the other agent-access tests' people and audit stay
   as they are. */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

describe('an action that asks first, through the approval link', () => {
  const CHART = {
    title: 'Revenue by category',
    chart: 'bar',
    query: { dataset: 'transactions', groupBy: 'category', metric: 'total' },
  };
  let a: Awaited<ReturnType<typeof connect>>;
  const save = async (title: string) =>
    (
      await pageJson('POST', '/api/actions/save_view', viewer, {
        input: { title, tool: 'show_chart', spec: CHART },
      })
    ).body.result.id as string;
  const views = async () =>
    ((await pageJson('GET', '/api/views', viewer)).body.views as Json[]).map((v) => v.id as string);
  const waiting = async (cookie = viewer) =>
    (await pageJson('GET', '/api/agent-access/approvals', cookie)).body.approvals as Json[];
  const asked = (r: Json) => {
    expect(r.json.result.isError).toBe(true);
    const text = r.json.result.content[0].text as string;
    const m =
      /^Needs your OK in the app: (\S+)#approval-(\S+)\. Call again after approving\.$/.exec(text);
    if (m === null) throw new Error(`not an approval link: ${text}`);
    expect(m?.[1]).toBe(app.services.agentAccess.approvalUrl);
    return m?.[2] ?? '';
  };
  const decide = (id: string, decision: 'approve' | 'deny', cookie = viewer) =>
    pageJson('POST', `/api/agent-access/approvals/${id}/decision`, cookie, { decision });

  beforeAll(async () => {
    is((await setAgents(true)).status, 200);
    a = await connect(viewer, 'Approvals laptop');
  });

  it('needs the grant first, like any write, then asks the person', async () => {
    const id = await save('first');
    const tools = (await rpc(a.access, 'tools/list')).json.result.tools as Json[];
    expect(tools.find((t) => t.name === 'delete_view')?.description).toMatch(/Not allowed yet/);
    const refused = await call(a.access, 'delete_view', { id });
    expect(refused.json.result.content[0].text).toMatch(/Not allowed yet/);
    expect(await waiting()).toEqual([]);
    const base = `/api/agent-access/connections/${a.connection}/grants`;
    is((await pageJson('PUT', `${base}/delete_view`, viewer, {})).status, 200);
    expect(await views()).toContain(id);
  });

  it('shows the person the title and the input, runs once once approved, and asks again after', async () => {
    const id = await save('to remove');
    const approval = asked(await call(a.access, 'delete_view', { id }));
    // the same call again is the same question
    expect(asked(await call(a.access, 'delete_view', { id }))).toBe(approval);

    const list = await waiting();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: approval,
      connectionId: a.connection,
      connectionLabel: 'Approvals laptop',
      action: 'delete_view',
      title: 'Remove a saved view',
      summary: JSON.stringify({ id }),
    });
    // nothing but what the page needs: no digest, no token
    expect(Object.keys(list[0] as object).sort()).toEqual([
      'action',
      'connectionId',
      'connectionLabel',
      'createdAt',
      'expiresAt',
      'id',
      'summary',
      'title',
    ]);
    // nobody else sees it or decides it
    expect(await waiting(admin)).toEqual([]);
    expect((await decide(approval, 'approve', admin)).status).toBe(404);
    expect(await views()).toContain(id);

    expect((await decide(approval, 'approve')).status).toBe(200);
    // decided: no longer waiting, and not decidable twice
    expect(await waiting()).toEqual([]);
    expect((await decide(approval, 'deny')).status).toBe(404);

    const ran = await call(a.access, 'delete_view', { id });
    expect(ran.json.result.isError).toBe(false);
    expect(await views()).not.toContain(id);
    // a third call asks again: the approval was for one call
    const again = await call(a.access, 'delete_view', { id });
    expect(asked(again)).not.toBe(approval);
    expect((await call(a.access, 'delete_view', { id })).json.result.isError).toBe(true);
    await decide(asked(again), 'deny');
  });

  it('asks again for a different input, and a denied request never runs', async () => {
    const one = await save('one');
    const two = await save('two');
    const first = asked(await call(a.access, 'delete_view', { id: one }));
    expect((await decide(first, 'approve')).status).toBe(200);
    // the approval was for `one`: `two` is a new question
    const second = asked(await call(a.access, 'delete_view', { id: two }));
    expect(second).not.toBe(first);
    expect(await views()).toContain(two);
    expect((await decide(second, 'deny')).status).toBe(200);
    expect(asked(await call(a.access, 'delete_view', { id: two }))).not.toBe(second);
    expect(await views()).toContain(two);
    // `one` is still approved and runs
    expect((await call(a.access, 'delete_view', { id: one })).json.result.isError).toBe(false);
    expect(await views()).not.toContain(one);
    for (const p of await waiting()) await decide(p.id, 'deny');
  });

  it('lapses after 24 hours: a stale yes runs nothing and a stale request cannot be decided', async () => {
    const id = await save('lapses');
    const approval = asked(await call(a.access, 'delete_view', { id }));
    expect((await decide(approval, 'approve')).status).toBe(200);
    await app.db.execute('UPDATE agent_approvals SET expires_at = ? WHERE id = ?', [
      new Date(Date.now() - 1000),
      approval,
    ]);
    const next = asked(await call(a.access, 'delete_view', { id }));
    expect(next).not.toBe(approval);
    expect(await views()).toContain(id);
    await app.db.execute('UPDATE agent_approvals SET expires_at = ? WHERE id = ?', [
      new Date(Date.now() - 1000),
      next,
    ]);
    expect(await waiting()).toEqual([]);
    expect((await decide(next, 'approve')).status).toBe(404);
  });

  it('does not offer a sensitive action through an approval, and records the asks in the audit', async () => {
    const tools = ((await rpc(a.access, 'tools/list')).json.result.tools as Json[]).map(
      (t) => t.name,
    );
    for (const never of ['revoke_other_sessions', 'invite_user', 'change_password']) {
      expect(tools).not.toContain(never);
    }
    const rows = (await pageJson('GET', '/api/agent-access/audit', viewer)).body.entries as Json[];
    expect(rows.some((r) => r.action === 'delete_view' && r.code === 'needs_approval')).toBe(true);
    expect(rows.some((r) => r.action === 'delete_view' && r.outcome === 'ok')).toBe(true);
  });

  it('is switched off with agent access: the page cannot decide, the door answers nothing', async () => {
    is((await setAgents(false)).status, 200);
    expect((await decide('x', 'approve')).status).toBe(503);
    expect((await call(a.access, 'delete_view', { id: 'x' })).status).toBe(404);
    is((await setAgents(true)).status, 200);
  });
});

/* Test-only: the app with agent access on offer, and an agent beside it. The agent is a plain HTTP
   client whose metadata document (a "Client ID Metadata Document") is served from a second local
   server. Used by *.test.ts files only; each file starts its own, so their people and audit stay
   apart. */
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ADMIN_EMAIL, ORIGIN, startTestApp, VIEWER_EMAIL, VIEWER_PASSWORD } from './testing.ts';

// biome-ignore lint/suspicious/noExplicitAny: response JSON is inspected loosely in tests
export type Json = any; // oxlint-disable-line typescript/no-explicit-any

const REDIRECT = 'http://127.0.0.1:53682/callback';

const b64 = (buf: Buffer) => buf.toString('base64url');
const pkce = () => {
  const verifier = b64(randomBytes(32));
  return { verifier, challenge: b64(createHash('sha256').update(verifier).digest()) };
};

/* A step of the sign-in that must go as expected (a test's own `expect` cannot sit in a helper). */
export function is<T>(actual: T, expected: T): void {
  if (actual !== expected) {
    throw new Error(`sign-in step: expected ${String(expected)}, got ${String(actual)}`);
  }
}

export async function startAgentRig() {
  let clientId = '';
  const docServer = createServer((req, res) => {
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

  const app = await startTestApp({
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
  const resource = app.services.agentAccess.urls.resource;
  const viewer = await app.signIn(VIEWER_EMAIL, VIEWER_PASSWORD);
  const admin = await app.signIn(ADMIN_EMAIL);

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

  async function close(): Promise<void> {
    await app.close();
    docServer.closeAllConnections();
    await new Promise<void>((r) => docServer.close(() => r()));
  }

  return {
    app,
    viewer,
    admin,
    clientId,
    resource,
    page,
    pageJson,
    setAgents,
    rpc,
    call,
    form,
    authorize: () => authorize(pkce()),
    connect,
    close,
  };
}

/* The development proof client (AGENT_DEV_CLIENT, packages/server `devClient`): with the flag the
   pre-registered id signs in over a loopback callback, without it the same id is refused. The
   env's refusal in production is tested in config/env.test.ts. */
import { createHash, randomBytes } from 'node:crypto';
import { DEV_PROOF_CLIENT_ID } from '@glassyard/server/oauth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, startTestApp, type TestApp } from './testing.ts';

const REDIRECT = 'http://127.0.0.1:53682/callback';

const b64 = (buf: Buffer) => buf.toString('base64url');
const pkce = () => {
  const verifier = b64(randomBytes(32));
  return { verifier, challenge: b64(createHash('sha256').update(verifier).digest()) };
};

const authorize = (app: TestApp, clientId: string, challenge: string) =>
  fetch(
    `${app.base}/oauth/authorize?${new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'st-1',
      resource: app.services.agentAccess.urls.resource,
    })}`,
    { redirect: 'manual' },
  );

describe('the development proof client', () => {
  let on: TestApp;
  let off: TestApp;
  let adminOn = '';
  let adminOff = '';

  beforeAll(async () => {
    on = await startTestApp({ agentAccess: { devClient: true } });
    off = await startTestApp();
    adminOn = await on.signIn(ADMIN_EMAIL);
    adminOff = await off.signIn(ADMIN_EMAIL);
    for (const [app, cookie] of [
      [on, adminOn],
      [off, adminOff],
    ] as const) {
      const res = await fetch(`${app.base}/api/settings`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:5173', cookie },
        body: JSON.stringify({ 'agents.enabled': true }),
      });
      if (res.status !== 200) throw new Error(`could not switch agent access on: ${res.status}`);
    }
  });

  afterAll(async () => {
    await on.close();
    await off.close();
  });

  it('with the flag, the dev id reaches the consent page over a loopback callback', async () => {
    const res = await authorize(on, DEV_PROOF_CLIENT_ID, pkce().challenge);
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get('location') ?? '', on.base);
    expect(to.pathname).toBe('/connect/agent');
    const reqId = to.searchParams.get('req') ?? '';
    const read = await fetch(`${on.base}/api/agent-access/requests/${reqId}`, {
      headers: { cookie: adminOn },
    });
    expect(read.status).toBe(200);
    const body = (await read.json()) as { request: { clientName: string; loopback: boolean } };
    expect(body.request).toMatchObject({
      clientName: 'MCP proof (development)',
      loopback: true,
    });
  });

  it('without the flag, the same id is refused and no request is made', async () => {
    const res = await authorize(off, DEV_PROOF_CLIENT_ID, pkce().challenge);
    const location = res.headers.get('location') ?? '';
    expect(location).not.toContain('/connect/agent');
    expect(res.status === 400 || res.status === 302).toBe(true);
  });
});

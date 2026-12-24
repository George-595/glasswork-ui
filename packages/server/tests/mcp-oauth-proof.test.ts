import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error the proof script is plain Node with no types
import { parseArgs, runProof } from '../scripts/mcp-oauth-proof.mjs';
import { TEST_TARGETS } from '../src/db/test-databases.ts';
import { type Harness, notes, person, startHarness } from './agent-harness.ts';

/* The proof script (scripts/mcp-oauth-proof.mjs, what every app's acceptance runs) against the
   package's real sign-in and MCP door. The harness has no pages, so the app's own calls (sign-in,
   the settings switch, the consent and grant actions) are answered here, from the same stores
   the real actions use; every OAuth and MCP request goes over the network to the real routes. */

const target = TEST_TARGETS.find((t) => t.available);

describe.skipIf(!target)('glasswork-mcp-proof against the real door', () => {
  let h: Harness;
  const alice = person('alice');
  beforeAll(async () => {
    h = await startHarness(target as NonNullable<typeof target>, { oauth: { devClient: true } });
    h.users.set(alice.id, alice);
  });
  afterAll(async () => {
    await h.close();
  });

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });

  /** fetch for the script: the app's page calls answered locally, everything else real. */
  async function appFetch(input: string | URL, init: RequestInit = {}) {
    const url = new URL(input);
    if (url.origin !== h.origin || !url.pathname.startsWith('/api/')) return fetch(input, init);
    if (url.pathname === '/api/mcp') return fetch(input, init);
    const body = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : {};
    if (url.pathname === '/api/auth/login') {
      const ok = body.email === 'alice@example.test' && body.password === 'right';
      return ok
        ? json(200, { ok: true }, { 'set-cookie': 'session=alice; Path=/' })
        : json(401, {});
    }
    if (url.pathname === '/api/settings') return json(200, { ok: true });
    const name = /^\/api\/actions\/(.+)$/.exec(url.pathname)?.[1];
    if (!name) return fetch(input, init);
    const i = body.input ?? {};
    const result = async () => {
      switch (name) {
        case 'read_agent_request':
          return { request: await h.oauth.readRequest(i.requestId, alice) };
        case 'approve_agent_request':
          return h.oauth.approveRequest(i.requestId, alice);
        case 'list_agent_connections':
          return { connections: await h.store.listConnections(alice.id) };
        case 'grant_agent_write':
          await h.store.grantWrite(i.connectionId, i.action, { userId: alice.id });
          return {};
        case 'list_agent_audit':
          return { entries: await h.store.recentAudit(alice.id) };
        case 'revoke_agent_connection':
          await h.store.revokeConnection(i.connectionId, { userId: alice.id });
          return {};
        default:
          throw new Error(`no such action: ${name}`);
      }
    };
    return json(200, { ok: true, result: await result() });
  }

  const argv = (extra: string[] = []) => [
    '--base',
    h.origin,
    '--email',
    'alice@example.test',
    '--password',
    'right',
    '--read',
    'list_notes',
    '--write',
    'rename_note',
    '--write-input',
    '{"id":"n1","title":"Proof"}',
    ...extra,
  ];

  it('passes every step, prints one line each, and never prints a secret', async () => {
    notes.clear();
    notes.set('n1', 'First');
    const lines: string[] = [];
    const failed = await runProof(parseArgs(argv(['--enable']), {}), {
      fetch: appFetch,
      log: (line: string) => lines.push(line),
    });
    expect(lines.join('\n')).not.toMatch(/test_(at|rt)_|right|code=/);
    expect(failed).toBe(0);
    expect(lines.at(-1)).toMatch(/^PASS\s+\d+ steps$/);
    expect(lines.filter((l) => l.startsWith('ok  ')).length).toBeGreaterThanOrEqual(15);
    expect(lines.some((l) => l.includes('audit  rename_note  write  ok'))).toBe(true);
    expect(notes.get('n1')).toBe('Proof');
  });

  it('fails, with the step named and exit 1, when the sign-in does not match', async () => {
    const out: string[] = [];
    const bad = parseArgs(argv(['--client-id', 'someone-else']), {});
    expect(await runProof(bad, { fetch: appFetch, log: (l: string) => out.push(l) })).toBe(1);
    expect(out.some((l) => l.startsWith('FAIL') && l.includes('/oauth/authorize'))).toBe(true);
    expect(out.at(-1)).toMatch(/^FAIL\s+1 of \d+ steps/);
  });

  it('fails when a write is not refused before the grant', async () => {
    // an action the app lets any agent run: no grant stands between the agent and the write
    const out: string[] = [];
    const readAsWrite = parseArgs(argv(['--write', 'list_notes']), {});
    expect(await runProof(readAsWrite, { fetch: appFetch, log: (l: string) => out.push(l) })).toBe(
      1,
    );
    expect(out.some((l) => l.startsWith('FAIL') && l.includes('before a grant'))).toBe(true);
  });
});

describe('glasswork-mcp-proof options', () => {
  const base = ['--email', 'a@example.test', '--read', 'r', '--write', 'w'];
  const parse = (host: string, extra: string[] = []) =>
    parseArgs(['--base', host, ...base, ...extra], { PROOF_PASSWORD: 'x' });

  it('accepts this machine as --base', () => {
    for (const host of ['http://127.0.0.1:3000', 'http://[::1]:3000', 'http://localhost:3000']) {
      expect(parse(host).base).toBe(new URL(host).origin);
    }
  });

  it('refuses any other --base unless --allow-remote-base is passed', () => {
    for (const host of [
      'https://hub.example.com',
      'http://127.0.0.1.example.com',
      'http://10.0.0.5:3000',
    ]) {
      expect(() => parse(host)).toThrow(/--allow-remote-base/);
    }
    expect(parse('https://hub.example.com', ['--allow-remote-base']).base).toBe(
      'https://hub.example.com',
    );
    // the test user's password never crosses a network in the clear
    expect(() => parse('http://hub.example.com', ['--allow-remote-base'])).toThrow(/https:/);
  });
});

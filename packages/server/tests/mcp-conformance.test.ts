import {
  Client as ClientV2,
  StreamableHTTPClientTransport as TransportV2,
  UnauthorizedError as UnauthorizedV2,
} from '@modelcontextprotocol/client';
import { UnauthorizedError as UnauthorizedV1 } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client as ClientV1 } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as TransportV1 } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_TARGETS } from '../src/db/test-databases.ts';
import { DEV_PROOF_CLIENT_ID } from '../src/oauth/index.ts';
import { type Harness, notes, person, startHarness } from './agent-harness.ts';

/* The door met by the official MCP clients, which we did not write, one per protocol era:
   `@modelcontextprotocol/sdk` 1.32.2 (the `initialize` handshake, up to 2025-11-25) and
   `@modelcontextprotocol/client` 2.5.0 (stateless, 2026-07-28). Each signs in with OAuth and PKCE
   as the pre-registered dev client (the real client-document fetch refuses loopback), lists
   tools, reads, is refused a write, is granted it, writes, leaves an audit row and is cut off by
   a revoke. The harness is the same one the package's own end-to-end test uses. */

interface Tokens {
  access_token: string;
  refresh_token?: string;
  token_type: string;
  expires_in?: number;
}

/** What both SDKs' OAuth providers need, held in memory; the authorize URL is kept, not opened. */
function memoryProvider(redirect: string) {
  let tokens: Tokens | undefined;
  let verifier = '';
  let discovery: unknown;
  const state = { authorizeUrl: null as URL | null };
  const provider = {
    get redirectUrl() {
      return redirect;
    },
    get clientMetadata() {
      return {
        client_name: 'MCP proof (development)',
        redirect_uris: [redirect],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      };
    },
    clientInformation: () => ({ client_id: DEV_PROOF_CLIENT_ID }),
    tokens: () => tokens,
    saveTokens: (t: Tokens) => {
      tokens = t;
    },
    redirectToAuthorization: (url: URL) => {
      state.authorizeUrl = url;
    },
    saveDiscoveryState: (s: unknown) => {
      discovery = s;
    },
    discoveryState: () => discovery,
    saveCodeVerifier: (v: string) => {
      verifier = v;
    },
    codeVerifier: () => verifier,
  };
  return { provider, state, tokens: () => tokens };
}

interface Era {
  name: string;
  /** The protocol revision the connection must settle on. */
  version: string;
  /** Builds a connected-or-not client over a fresh transport. */
  open(url: URL, provider: ReturnType<typeof memoryProvider>['provider']): Opened;
  unauthorized: new (...args: never[]) => Error;
  protocol: (opened: Opened) => string | undefined;
}
interface Opened {
  connect(): Promise<void>;
  /** The callback's query, as the person's browser would hand it back. */
  finishAuth(callback: URLSearchParams): Promise<void>;
  listTools(): Promise<{ tools: { name: string; description?: string }[] }>;
  callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    isError?: boolean | undefined;
    structuredContent?: unknown;
    content?: unknown;
  }>;
  close(): Promise<void>;
  negotiated(): string | undefined;
}

const eras: Era[] = [
  {
    name: 'v1 client 1.32.2 (handshake era)',
    version: '2025-11-25',
    unauthorized: UnauthorizedV1,
    protocol: (o) => o.negotiated(),
    open(url, provider) {
      const transport = new TransportV1(url, { authProvider: provider as never });
      const client = new ClientV1({ name: 'conformance-v1', version: '1' });
      return {
        connect: () => client.connect(transport),
        finishAuth: (cb) => transport.finishAuth(cb.get('code') ?? ''),
        listTools: () => client.listTools() as never,
        callTool: (name, args) => client.callTool({ name, arguments: args }) as never,
        close: () => client.close(),
        negotiated: () =>
          (client.transport as { protocolVersion?: string } | undefined)?.protocolVersion,
      };
    },
  },
  {
    name: 'v2 client 2.5.0 (stateless 2026-07-28)',
    version: '2026-07-28',
    unauthorized: UnauthorizedV2,
    protocol: (o) => o.negotiated(),
    open(url, provider) {
      const transport = new TransportV2(url, { authProvider: provider as never });
      const client = new ClientV2(
        { name: 'conformance-v2', version: '1' },
        { versionNegotiation: { mode: { pin: '2026-07-28' } } },
      );
      return {
        connect: () => client.connect(transport),
        finishAuth: (cb) => transport.finishAuth(cb),
        listTools: () => client.listTools() as never,
        callTool: (name, args) => client.callTool({ name, arguments: args }) as never,
        close: () => client.close(),
        negotiated: () => client.getNegotiatedProtocolVersion(),
      };
    },
  },
];

const target = TEST_TARGETS.find((t) => t.available);

describe.skipIf(!target)('the MCP door, driven by the official clients', () => {
  let h: Harness;
  const alice = person('alice');
  beforeAll(async () => {
    h = await startHarness(target as NonNullable<typeof target>, { oauth: { devClient: true } });
    h.users.set(alice.id, alice);
  });
  afterAll(async () => {
    await h.close();
  });

  /** The person's side of the sign-in: read the request, approve it, hand back the code. */
  async function approveAs(authorizeUrl: URL) {
    const res = await fetch(authorizeUrl, { redirect: 'manual' });
    expect(res.status).toBe(302);
    const req = new URL(res.headers.get('location') ?? '', h.origin).searchParams.get('req') ?? '';
    const view = await h.oauth.readRequest(req, alice);
    expect(view).toMatchObject({ clientName: 'MCP proof (development)' });
    const { redirectTo } = await h.oauth.approveRequest(req, alice);
    const back = new URL(redirectTo);
    expect(back.searchParams.get('state')).toBe(authorizeUrl.searchParams.get('state'));
    expect(back.searchParams.get('iss')).toBe(h.origin);
    return back.searchParams;
  }

  for (const era of eras) {
    it(`${era.name}: sign-in with PKCE, tools, read, refused write, grant, write, audit, revoke`, async () => {
      notes.clear();
      notes.set('n1', 'First');
      const redirect = 'http://127.0.0.1:45871/callback';
      const mem = memoryProvider(redirect);
      const url = new URL(h.mcpUrl);

      // 1. no token: the client is sent to sign in (401 challenge, both metadata documents found)
      const first = era.open(url, mem.provider);
      await expect(first.connect()).rejects.toBeInstanceOf(era.unauthorized);
      const authorizeUrl = mem.state.authorizeUrl;
      expect(authorizeUrl?.origin).toBe(h.origin);
      expect(authorizeUrl?.pathname).toBe('/oauth/authorize');
      expect(authorizeUrl?.searchParams.get('client_id')).toBe(DEV_PROOF_CLIENT_ID);
      expect(authorizeUrl?.searchParams.get('code_challenge_method')).toBe('S256');
      expect(authorizeUrl?.searchParams.get('resource')).toBe(h.mcpUrl);
      await first.close().catch(() => undefined);

      // 2. the person approves; the client exchanges the code and connects
      const callback = await approveAs(authorizeUrl as URL);
      const second = era.open(url, mem.provider);
      await second.finishAuth(callback);
      expect(mem.tokens()?.access_token.startsWith('test_at_')).toBe(true);
      const third = era.open(url, mem.provider);
      await third.connect();
      try {
        expect(era.protocol(third)).toBe(era.version);
        // 3. tools/list: both, the write marked as not yet allowed
        const { tools } = await third.listTools();
        expect(tools.map((t) => t.name)).toEqual(['list_notes', 'rename_note']);
        expect(tools[1]?.description).toMatch(/Not allowed yet/);

        // 4. a read
        const read = await third.callTool('list_notes', {});
        expect(read.isError).toBeFalsy();
        expect(read.structuredContent).toEqual({ notes: [{ id: 'n1', title: 'First' }] });

        // 5. a write is refused, and nothing changed
        const refused = await third.callTool('rename_note', { id: 'n1', title: 'Agent' });
        expect(refused.isError).toBe(true);
        expect(JSON.stringify(refused.content)).toMatch(/Not allowed yet/);
        expect(notes.get('n1')).toBe('First');

        // 6. the person grants it; the write runs as an agent
        const [conn] = (await h.store.listConnections(alice.id)).filter(
          (c) => c.state === 'active' && c.clientId === DEV_PROOF_CLIENT_ID,
        );
        expect(conn).toBeDefined();
        const connectionId = (conn as { id: string }).id;
        expect(await h.store.grantWrite(connectionId, 'rename_note', { userId: alice.id })).toBe(
          true,
        );
        const ran = await third.callTool('rename_note', { id: 'n1', title: 'Agent' });
        expect(ran.isError).toBeFalsy();
        expect(ran.structuredContent).toMatchObject({ title: 'Agent', actor: 'agent' });
        expect(notes.get('n1')).toBe('Agent');

        // 7. the audit shows the three calls, newest first
        const audit = (await h.store.recentAudit(alice.id)).filter(
          (a) => a.connectionId === connectionId,
        );
        expect(audit.map((a) => [a.action, a.outcome, a.code])).toEqual([
          ['rename_note', 'ok', null],
          ['rename_note', 'refused', 'not_granted'],
          ['list_notes', 'ok', null],
        ]);

        // 8. revoke: the next call is a 401 that names the metadata document
        expect(await h.store.revokeConnection(connectionId, { userId: alice.id })).toBe(true);
        const raw = await fetch(h.mcpUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${mem.tokens()?.access_token}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        });
        expect(raw.status).toBe(401);
        expect(raw.headers.get('www-authenticate')).toContain(
          `resource_metadata="${h.origin}/.well-known/oauth-protected-resource/api/mcp"`,
        );
        // the SDK's own next call fails too (its refresh token died with the connection)
        await expect(third.callTool('list_notes', {})).rejects.toThrow(/.+/);
      } finally {
        await third.close().catch(() => undefined);
      }
    });
  }
});

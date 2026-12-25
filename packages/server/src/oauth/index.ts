import type { AgentStore } from '../agents/store.ts';
import type { DbClient } from '../db/types.ts';
import type { RequestContext, Route } from '../http/types.ts';
import { newId } from '../ids.ts';
import { visitorKey } from '../limits/visitor.ts';
import { json, NO_CACHE, readText, write } from './answer.ts';
import { createAuthorize } from './authorize.ts';
import { createClientDocFetcher } from './client-fetch.ts';
import { type ClientDocFetcher, createClients, type PreRegisteredClient } from './clients.ts';
import type { OAuthCore } from './core.ts';
import {
  type AgentOAuthUrls,
  agentOAuthUrls,
  authorizationServerMetadata,
  bearerChallenge,
  DEFAULT_SCOPE,
  protectedResourceMetadata,
} from './metadata.ts';
import { createRequests } from './requests.ts';
import { createRevoke } from './revoke.ts';
import { createToken } from './token.ts';

/* The sign-in for agents (docs/AGENT-ACCESS.md, section 3): an OAuth 2.1 authorization server on
   the app's own accounts. Authorization code with PKCE S256 only, public clients, Client ID
   Metadata Documents (SSRF-safe fetch, 24 h cache) and optional pre-registered clients, RFC 9728
   and RFC 8414 documents, codes 60 s single use, access tokens 1 h, refresh 30 days rotating in
   families (reuse revokes the family), RFC 7009 revoke. Codes and tokens are stored as SHA-256
   only (the `agent_*` tables, `agents/migrations.ts`).

   Wiring (the app):
     - `routes` go into the route table;
     - the `.well-known` and `/oauth` paths are not `/api`: pass `routedPrefixes:
       ['/.well-known/', '/oauth/']` to `createApiServer`, or `isRouted` (http/server.ts) lets the
       static files and the app shell answer them;
     - the consent page at `consentPath` calls `readRequest`, `approveRequest` and `denyRequest`
       through actions marked `agent: false`;
     - `ip` is required: the app's proxy-aware client address (the socket's is the proxy's);
       `resource` of `createAgentStore` is required too (the MCP URL);
     - the MCP door takes `resourceMetadataUrl: oauth.urls.protectedResourceMetadata`, and the
       same `store` (`authenticate`, `grants`, `audit`, `limit`). */

/** The client id `devClient` pre-registers. */
export const DEV_PROOF_CLIENT_ID = 'glassyard-mcp-proof';

export interface AgentOAuthOptions {
  db: DbClient;
  /** The store the door also uses: it counts the token endpoint's calls too. */
  store: Pick<AgentStore, 'hit'>;
  /** The app's public origin (the issuer), `https://app.example`, no path. */
  origin: string;
  /** Where the person approves, a path in the app; the request id is added as `?req=`. */
  consentPath: string;
  /** The MCP path (the audience of every token). Default `/api/mcp`. */
  mcpPath?: string;
  /** `https:` hosts a client may send the person back to (exact). Deny by default; a callback on
      the person's own computer (`http://127.0.0.1`, `http://localhost`, any port) is always allowed. */
  redirectHosts?: readonly string[];
  /** Hosts a client metadata document may be fetched from, exact like `redirectHosts`; an entry
      that starts with `*.` also allows its subdomains. Default: any `https:` host (the fetch
      itself refuses private addresses). */
  clientHosts?: readonly string[];
  /** Clients known in advance, by client id. */
  clients?: Readonly<Record<string, PreRegisteredClient>>;
  scope?: string;
  /** Shown to the client in the resource metadata. */
  resourceName?: string;
  /** Tokens start `<prefix>at_` and `<prefix>rt_`. Default `app_`. */
  tokenPrefix?: string;
  /** Access token life in seconds. Default 3600. */
  accessTtlSeconds?: number;
  /** Refresh token life in days. Default 30. */
  refreshTtlDays?: number;
  /** How long an approval lasts, in days. Default 90. */
  connectionDays?: number;
  /** The caller's address for the public endpoints' limits (authorize, token, revoke). Required:
      behind a proxy the socket's address is the proxy's and every caller would share one
      bucket, so the app passes its own proxy-aware client address. */
  ip(ctx: RequestContext): string;
  now?(): Date;
  /** Fetches a client metadata document. Default: the SSRF-safe fetch (https, public addresses
      only, pinned). A test serves its own. */
  fetchDoc?: ClientDocFetcher;
  /** TESTS ONLY: accept `http:` client ids with ports, for a document served from 127.0.0.1.
      Refused (it throws) when `NODE_ENV` is `production`. */
  allowHttpClientIds?: boolean;
  /** DEVELOPMENT ONLY: pre-register `DEV_PROOF_CLIENT_ID` ("MCP proof (development)", any loopback
      callback), so a local run can complete the sign-in without a public client metadata
      document. An `https:` callback still needs `redirectHosts`. Refused (it throws) when
      `NODE_ENV` is `production`. */
  devClient?: boolean;
}

export function createAgentOAuth(options: AgentOAuthOptions) {
  if (options.allowHttpClientIds === true && process.env.NODE_ENV === 'production') {
    throw new Error(
      'createAgentOAuth: allowHttpClientIds is for tests and is refused in production',
    );
  }
  if (options.devClient === true && process.env.NODE_ENV === 'production') {
    throw new Error(
      'createAgentOAuth: devClient is for local development and is refused in production',
    );
  }
  if (typeof options.ip !== 'function') {
    throw new Error('createAgentOAuth: `ip` (the proxy-aware client address) is required');
  }
  const origin = options.origin.replace(/\/+$/, '');
  const mcpPath = options.mcpPath ?? '/api/mcp';
  const scope = options.scope ?? DEFAULT_SCOPE;
  const now = options.now ?? (() => new Date());
  const prefix = options.tokenPrefix ?? 'app_';
  const clients: Record<string, PreRegisteredClient> = {
    ...(options.devClient === true
      ? { [DEV_PROOF_CLIENT_ID]: { name: 'MCP proof (development)', redirectUris: null } }
      : {}),
    ...options.clients,
  };
  const urls: AgentOAuthUrls = agentOAuthUrls(origin, mcpPath, options.consentPath);
  const core: OAuthCore = {
    db: options.db,
    urls,
    scope,
    redirectHosts: options.redirectHosts ?? [],
    now,
    newId: () => newId(),
    hit: options.store.hit,
    token: {
      accessPrefix: `${prefix}at_`,
      refreshPrefix: `${prefix}rt_`,
      accessTtlSeconds: options.accessTtlSeconds ?? 3600,
      refreshTtlMs: (options.refreshTtlDays ?? 30) * 86_400_000,
    },
    connectionMs: (options.connectionDays ?? 90) * 86_400_000,
    clients: createClients({
      db: options.db,
      fetchDoc: options.fetchDoc ?? createClientDocFetcher(),
      now,
      rules: { clientHosts: options.clientHosts, allowHttpClientIds: options.allowHttpClientIds },
      preRegistered: clients,
      newId: () => newId(),
    }),
  };
  const authorize = createAuthorize(core);
  const token = createToken(core);
  const revoke = createRevoke(core);
  const requests = createRequests(core);

  const resourceDoc = protectedResourceMetadata(
    urls,
    scope,
    options.resourceName ?? 'Agent access',
  );
  const serverDoc = authorizationServerMetadata(urls, scope);
  const metadata =
    (doc: unknown): Route['handler'] =>
    async (ctx) => {
      write(ctx, json(200, doc, { 'cache-control': 'public, max-age=300' }));
    };
  // only the limits read it
  const addressOf = (ctx: RequestContext) => visitorKey(options.ip(ctx));
  /** A form body as RFC 6749 says; anything else is an OAuth `invalid_request`. */
  async function readForm(ctx: RequestContext): Promise<URLSearchParams | null> {
    const type = ctx.req.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
    if (type !== 'application/x-www-form-urlencoded') return null;
    return new URLSearchParams(await readText(ctx, 8 * 1024));
  }
  const notForm = (ctx: RequestContext) =>
    write(
      ctx,
      json(
        400,
        { error: 'invalid_request', error_description: 'Send application/x-www-form-urlencoded.' },
        NO_CACHE,
      ),
    );

  const routes: Route[] = [
    {
      method: 'GET',
      path: '/.well-known/oauth-protected-resource',
      auth: 'public',
      handler: metadata(resourceDoc),
    },
    {
      method: 'GET',
      path: `/.well-known/oauth-protected-resource${mcpPath}`,
      auth: 'public',
      handler: metadata(resourceDoc),
    },
    {
      method: 'GET',
      path: '/.well-known/oauth-authorization-server',
      auth: 'public',
      handler: metadata(serverDoc),
    },
    {
      // takes no session: the consent page that follows it does
      method: 'GET',
      path: '/oauth/authorize',
      auth: 'public',
      handler: async (ctx) =>
        write(ctx, await authorize.handle(ctx.url.searchParams, addressOf(ctx))),
    },
    {
      // for programs: no cookie is read, and a non-browser client sends no Origin at all
      method: 'POST',
      path: '/oauth/token',
      auth: 'public',
      anyOrigin: true,
      input: { custom: 'RFC 6749 form body, read by the handler' },
      handler: async (ctx) => {
        const form = await readForm(ctx);
        if (!form) return notForm(ctx);
        write(ctx, await token.handle(form, addressOf(ctx)));
      },
    },
    {
      method: 'POST',
      path: '/oauth/revoke',
      auth: 'public',
      anyOrigin: true,
      input: { custom: 'RFC 6749 form body, read by the handler' },
      handler: async (ctx) => {
        const form = await readForm(ctx);
        if (!form) return notForm(ctx);
        write(ctx, await revoke.handle(form, addressOf(ctx)));
      },
    },
  ];

  return {
    routes,
    urls,
    /** Prefixes for `routedPrefixes`, so these paths are answered by the routes. */
    routedPrefixes: ['/.well-known/', '/oauth/'] as const,
    /** The 401 challenge, for a door that builds its own. */
    challenge: (invalidToken = false) => bearerChallenge(urls, scope, invalidToken),
    readRequest: requests.readRequest,
    approveRequest: requests.approveRequest,
    denyRequest: requests.denyRequest,
    /** Direct handlers, for tests and for an app that wraps them. */
    handlers: { authorize, token, revoke },
  };
}
export type AgentOAuth = ReturnType<typeof createAgentOAuth>;

export { createClientDocFetcher, isPublicAddress } from './client-fetch.ts';
export type { ClientDocFetcher, ClientDocResponse, PreRegisteredClient } from './clients.ts';
export type { AgentOAuthUrls } from './metadata.ts';
export type { RequestPerson, RequestView } from './requests.ts';

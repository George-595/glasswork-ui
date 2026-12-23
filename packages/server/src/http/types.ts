import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ErrorStore } from '../errors/store.ts';
import type { Logger } from '../log/logger.ts';
import type { AppAuthLevel, AppRole } from '../register.ts';
import type { ObjectSchema, Schema } from '../schema.ts';
import type { FinishedSpan, Span, Tracer } from '../trace/types.ts';
import type { LogQueryRule } from './log-path.ts';
import type { SecurityDefaults } from './security-headers.ts';

/* The HTTP framework's types. The framework knows routes, auth levels and the
   signed-in principal; it knows nothing about the app's services, which the
   route handlers close over (server/routes/index.ts). The role and the auth levels are the
   app's, registered once (register.ts). */

type Role = AppRole;

/** Who may call a route. By default 'public', 'user' (any signed-in user) or 'admin'; an app
    registers its own levels and passes the `authorize` policy that reads them. */
export type AuthLevel = AppAuthLevel;

/** The signed-in user, as the framework sees them. */
export interface Principal {
  id: string;
  name: string;
  email: string;
  /** The EFFECTIVE role: the lower role the session views as ("View as"), else the account's
      own. Every auth level and every role rule reads this one. */
  role: Role;
  /** The account's own role: read only by the View-as route (server/services/auth.ts). */
  realRole?: Role;
  /** The lower role this session views as, or null. */
  actingRole?: Role | null;
}

/** What the HTTP layer needs from config. ServerEnv satisfies it structurally. */
export interface HttpSettings {
  /** Origins allowed to send a state-changing request (POST and friends). */
  readonly allowedOrigins: readonly string[];
  /** Host header values answered besides loopback (only when opened beyond loopback). */
  readonly publicHosts: readonly string[];
}

export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  /** Values of the route path's `:name` segments, decoded. Empty for a fixed path. */
  params: Readonly<Record<string, string>>;
  requestId: string;
  /** Null on a public route when nobody is signed in. */
  principal: Principal | null;
  log: Logger;
  startedAt: number;
  /** The validated JSON body of a route declared `input: { json }` (the router read and checked
      it before the handler ran). `undefined` for every other route. `defineRoute` types it. */
  body?: unknown;
  /** The request's server span, only when the server was given `observe`. Never put a request
      value on it: `setAttribute` drops any key outside the allowlist (`@apps/server/trace`). */
  span?: Span;
}

/** What a route does with the request body, declared beside its auth level. Required on every
    POST, PUT, PATCH and DELETE route (`assertRouteInputs`).
    - `{ json }`: the router reads a JSON body (16 KiB unless `maxBytes`), checks it against the
      schema after the auth check and the gate, answers 400 `invalid_body` naming the field, and
      passes it as `ctx.body`.
    - `{ none: true }`: the route takes no body; the router never reads one.
    - `{ custom }`: the handler reads the body itself (a form, a raw file, a stream, an action's
      own schema); `custom` is the reason, 12 characters or more. */
export type RouteInput<S extends ObjectSchema = ObjectSchema> =
  | { readonly json: S; readonly maxBytes?: number }
  | { readonly none: true }
  | { readonly custom: string };

export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Literal segments, `:name` segments (one each) and an optional last `*name` (the rest). */
  path: string;
  auth: AuthLevel;
  /** Skip the cross-site Origin check: only for a public form whose POST changes nothing a
      forger could want. Browsers send `Origin: null` from pages with a strict referrer policy
      and from some in-app browsers. */
  anyOrigin?: boolean;
  /** What the route does with the body. Required on a mutating method; a GET needs none. */
  input?: RouteInput;
  /** The success body, for the generated document only. App tests check real replies with
      `assertResponseMatches` (docs/CONTRACT.md 2f). */
  output?: Schema;
  /** One line for the generated document. */
  summary?: string;
  handler: (ctx: RequestContext) => Promise<void>;
}

/** Decides whether `principal` may call `route`: returns to allow, throws an HttpError (401 or
    403) to refuse. Runs after the session is read and before the gate and the handler. */
export type AuthorizePolicy = (route: Route, principal: Principal | null) => void;

/** Runs after authentication and before the handler of every matched route. Throw an
    HttpError to refuse the request (maintenance mode answers 503 here). Must not throw
    anything else for an ordinary request. */
export type RequestGate = (request: {
  principal: Principal | null;
  method: string;
  path: string;
}) => Promise<void>;

export interface ApiDeps {
  settings: HttpSettings;
  routes: readonly Route[];
  /** Resolves the session cookie to a principal, or null. Must not throw for a bad cookie. */
  authenticate: (cookieHeader: string | undefined) => Promise<Principal | null>;
  log: Logger;
  /** Who may call what. Default `standardPolicy` (public, user, admin). */
  authorize?: AuthorizePolicy;
  /** Query keys the request log may show on matching paths (log-path.ts). Default: none. */
  logQuery?: readonly LogQueryRule[];
  /** Paths answered by the routes, never the client app: `/api` and below always, plus these
      prefixes (a share page under `/s/`, OAuth metadata under `/.well-known/oauth-`). */
  routedPrefixes?: readonly string[];
  /** An optional check on every matched request, after auth (see RequestGate). */
  gate?: RequestGate;
  /** Development only: Vite's middleware (modules, HMR client), tried first for non-API requests.
      Returns true if it answered. A getter, because Vite needs this server to exist first. */
  middleware?: () => ((req: IncomingMessage, res: ServerResponse) => Promise<boolean>) | undefined;
  /** Serves the built client for non-API GETs (production). Returns true if it answered. */
  serveStatic?: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
  /** Server-renders a page for the non-API GETs nothing above answered (ssr.ts). Returns true if
      it answered. */
  ssr?: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
  /** Bot and agent protection, run first on every request (shield.ts). Returns true if it
      answered. */
  shield?: (req: IncomingMessage, res: ServerResponse, url: URL) => boolean;
  /** The security headers on every response, not only the page (`applySecurityDefaults`). Off
      without it. `hsts` only where the app is behind TLS. */
  securityDefaults?: SecurityDefaults;
  startedAt?: number;
  /** Tracing and error capture for the HTTP layer (README, "Wiring tracing and error alerts").
      Without it nothing here changes: no span, no new log field, no capture. */
  observe?: {
    tracer: Tracer;
    /** Captures unexpected errors (an ErrorStore). */
    errors?: Pick<ErrorStore, 'capture'>;
    /** Recent spans, to store the failed request's spans with its group. */
    recent?: { take(traceId: string): FinishedSpan[] };
    /** An incoming `traceparent` header: 'ignore' (default) or 'link'. There is no 'parent' mode:
        an outside caller must not choose our trace id or sampling (SPEC section 3.C). */
    incomingTraceparent?: 'ignore' | 'link';
    /** Paths that never make a span. Default ['/api/health']. */
    untraced?: readonly string[];
  };
}

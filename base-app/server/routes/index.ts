import { actionRoutes } from '@glassyard/server/actions';
import { openApiRoute } from '@glassyard/server/contract';
import type { RequestContext, RequestGate, Route } from '@glassyard/server/http';
import { sendError, sendJson } from '@glassyard/server/http';
import type { Logger } from '@glassyard/server/log';
import type { DbPingResponse, DevSignInHint, HealthResponse } from '../../shared/api.ts';
import type { Services } from '../services/index.ts';
import { actionDoorRoutes } from './actions.ts';
import { agentRoutes } from './agent.ts';
import { agentAccessRoutes } from './agent-access.ts';
import { authRoutes, clientIp, SESSION_COOKIE, sessionToken } from './auth.ts';
import { createAuthFlowRoutes } from './auth-flows.ts';
import { devThrowRoute } from './dev-throw.ts';
import { toHttp } from './errors.ts';
import { eventsRoutes } from './events.ts';
import { LLM_INPUT, llmCompleteHandler, llmStreamHandler } from './llm.ts';
import { platformRoutes } from './platform.ts';

/** The one scope agent access issues (the package's default; this app sets none of its own). */
const AGENT_SCOPE = 'agent';

/** How the document is built, for the served `GET /api/openapi.json` and for the committed
    `openapi.json` (server/contract.test.ts), so the two cannot differ in how they are made. */
export function openApiBuild(services: Services) {
  const { urls } = services.agentAccess;
  return {
    title: 'Base app API',
    security: {
      sessionCookie: SESSION_COOKIE,
      agentOAuth: { authorize: urls.authorize, token: urls.token, scope: AGENT_SCOPE },
    },
  };
}

/* The route table: method, path, who may call it, handler. Two kinds of entry:

   - Everything a person can do is an action (services/actions) with an `http` binding;
     `actionRoutes` turns each into its route, so the page's REST URL and the tool an agent sees
     cannot drift apart. An admin action's route is `admin` level, so the router refuses a lower
     role with a 403 before anything runs (the generic /api/actions/:name keeps a 404).
   - What an agent must not or cannot use stays a plain route: sign-in and sign-out, the event
     and model streams, health, binary files. Each is listed with its reason in exempt.ts, which
     a check will hold the table to.

   Adding a route: if a person does it, an action with an `http` binding (services/actions/*.ts)
   and its types in shared/api.ts; otherwise a handler here and a line in exempt.ts. Either way
   a method in src/core/api. */
export function createRoutes(
  services: Services,
  opts: {
    cookieSecure: boolean;
    devSignIn?: DevSignInHint;
    demo?: boolean;
    /** The request gate the MCP door and the in-app assistant run every tool call through
        (maintenance, demo). */
    gate?: RequestGate;
    log?: Logger;
    /** ERRORS_DEV_THROW: adds POST /api/dev/throw (routes/dev-throw.ts). Never in production. */
    devThrow?: boolean;
  },
): Route[] {
  const auth = authRoutes(services, opts);

  const table: Route[] = [
    { method: 'GET', path: '/api/health', auth: 'public', handler: health },
    auth.loginRoute,
    {
      method: 'POST',
      path: '/api/auth/logout',
      auth: 'public',
      input: { none: true },
      handler: auth.logout,
    },
    { method: 'GET', path: '/api/auth/me', auth: 'public', handler: auth.me },
    {
      method: 'POST',
      path: '/api/auth/view-as',
      auth: 'user',
      input: {
        custom:
          'role is a role name or null, which the schema subset cannot say; checked in the handler',
      },
      handler: auth.viewAs,
    },
    ...createAuthFlowRoutes(services, opts),
    {
      method: 'POST',
      path: '/api/llm/complete',
      auth: 'user',
      input: LLM_INPUT,
      handler: llmCompleteHandler(services),
    },
    {
      method: 'POST',
      path: '/api/llm/stream',
      auth: 'user',
      input: LLM_INPUT,
      handler: llmStreamHandler(services),
    },
    ...actionDoorRoutes(services),
    ...agentRoutes(services, {
      demo: opts.demo ?? false,
      ...(opts.gate ? { gate: opts.gate } : {}),
    }),
    ...agentAccessRoutes(services, {
      ...(opts.gate ? { gate: opts.gate } : {}),
      ...(opts.log ? { log: opts.log } : {}),
    }),
    ...actionRoutes(services.actions, {
      ip: clientIp,
      ...(services.observe
        ? {
            tracer: services.observe.tracer,
            errors: services.observe.errors,
            recent: services.observe.recent,
          }
        : {}),
      mapError: toHttp,
      sessionToken: (ctx) => sessionToken(ctx.req.headers.cookie),
      auth: (action) => (action.role === 'admin' ? 'admin' : 'user'),
    }),
    { method: 'GET', path: '/api/db/ping', auth: 'admin', handler: dbPing(services) },
    ...(opts.devThrow ? [devThrowRoute] : []),
    ...platformRoutes(services),
    ...eventsRoutes(services),
  ];

  /* The description of this API (docs/CONTRACT.md 2b), rebuilt for each caller from the actions
     they may run and the routes they may call, so a viewer's copy says nothing of admin
     operations. It describes the table, so it is added after it. */
  return [
    ...table,
    openApiRoute({
      build: openApiBuild(services),
      registry: services.actions,
      routes: table,
      authorize: (principal, route) => route.auth !== 'admin' || principal.role === 'admin',
    }),
  ];
}

async function health(ctx: RequestContext): Promise<void> {
  sendJson(ctx.res, 200, {
    ok: true,
    service: 'base-app-api',
    uptimeSec: Math.floor((Date.now() - ctx.startedAt) / 1000),
    time: new Date().toISOString(),
  } satisfies HealthResponse);
}

function dbPing(services: Services) {
  return async (ctx: RequestContext): Promise<void> => {
    try {
      const { driver, latencyMs } = await services.data.dbPing();
      sendJson(ctx.res, 200, { ok: true, driver, latencyMs } satisfies DbPingResponse);
    } catch (err) {
      // The reason goes to the server log only; the client learns the database is down.
      ctx.log.warn('db ping failed', { errName: err instanceof Error ? err.name : 'unknown' });
      sendError(ctx.res, 503, 'db_unavailable', 'The database is not reachable.');
    }
  };
}

import { actionRoutes } from '@apps/server/actions';
import type { RequestContext, RequestGate, Route } from '@apps/server/http';
import { sendError, sendJson } from '@apps/server/http';
import type { Logger } from '@apps/server/log';
import type { DbPingResponse, DevSignInHint, HealthResponse } from '../../shared/api.ts';
import type { Services } from '../services/index.ts';
import { actionDoorRoutes } from './actions.ts';
import { agentRoutes } from './agent.ts';
import { agentAccessRoutes } from './agent-access.ts';
import { authRoutes, clientIp, sessionToken } from './auth.ts';
import { createAuthFlowRoutes } from './auth-flows.ts';
import { toHttp } from './errors.ts';
import { eventsRoutes } from './events.ts';
import { LLM_INPUT, llmCompleteHandler, llmStreamHandler } from './llm.ts';
import { platformRoutes } from './platform.ts';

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
  },
): Route[] {
  const auth = authRoutes(services, opts);

  return [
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
      mapError: toHttp,
      sessionToken: (ctx) => sessionToken(ctx.req.headers.cookie),
      auth: (action) => (action.role === 'admin' ? 'admin' : 'user'),
    }),
    { method: 'GET', path: '/api/db/ping', auth: 'admin', handler: dbPing(services) },
    ...platformRoutes(services),
    ...eventsRoutes(services),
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

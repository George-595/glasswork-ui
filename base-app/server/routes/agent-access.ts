import { HttpError, type RequestGate, type Route } from '@glassyard/server/http';
import { errorFields, type Logger } from '@glassyard/server/log';
import { createMcpRoutes } from '@glassyard/server/mcp';
import { AGENT_ROLE_CAP } from '../services/agent-access.ts';
import { ServiceError, type Services } from '../services/index.ts';
import { clientIp } from './auth.ts';

/* Agent access at the door (docs/AGENT-ACCESS.md): the MCP route (`POST /api/mcp`), the OAuth
   sign-in endpoints (`/oauth/*`) and the metadata documents (`/.well-known/*`).

   All of it answers 404 until an admin turns `agents.enabled` on, as if it did not exist. The
   consent page and the Agent access page are ordinary actions (services/actions/agent-access.ts)
   and so ordinary routes; none of them is offered to an agent.

   The MCP route reads only a bearer token, never the session cookie, and refuses any request that
   carries an Origin header (a browser page): see @glassyard/server/mcp. An agent runs with at most the
   `editor` role by default, and through the same gate (maintenance, demo) as the page. A person may set one connection's own cap
   (`set_agent_role_cap`); `AGENT_ROLE_CAP` is the default for the rest. */
const SERVER_INFO = { name: 'base-app', version: '1.0.0' } as const;

export function agentAccessRoutes(
  services: Services,
  opts: { gate?: RequestGate; log?: Logger },
): Route[] {
  const { agentAccess } = services;
  const mcp = createMcpRoutes({
    registry: services.actions,
    authenticate: agentAccess.store.authenticate,
    grants: agentAccess.store.grants,
    audit: agentAccess.store.audit,
    // actions that ask first are offered through an approval link the person decides on
    approvals: agentAccess.store.approvals,
    approvalUrl: agentAccess.approvalUrl,
    limit: agentAccess.store.limit,
    roleCap: AGENT_ROLE_CAP,
    ...(opts.gate ? { gate: opts.gate } : {}),
    // the words of a business-rule refusal are for the person; anything else is logged, not told
    messageOf: (err) => (err instanceof ServiceError ? err.message : undefined),
    onError: (err, where) =>
      opts.log?.error('agent call failed', { ...where, ...errorFields(err) }),
    ip: clientIp,
    ...(services.observe
      ? { tracer: services.observe.tracer, errors: services.observe.errors }
      : {}),
    serverInfo: SERVER_INFO,
    resourceMetadataUrl: agentAccess.oauth.urls.protectedResourceMetadata,
  });
  return [...agentAccess.oauth.routes, ...mcp].map((route) => ({
    ...route,
    handler: async (ctx) => {
      if (!(await agentAccess.enabled())) {
        throw new HttpError(404, 'not_found', 'Not found.');
      }
      return route.handler(ctx);
    },
  }));
}

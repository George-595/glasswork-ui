/* The routes that are NOT actions, each with the reason an agent has no use for it or must not
   have it (docs/AGENT-ACCESS.md, "Complete by check"). Every other route of the table is the
   `http` binding of an action (services/actions), so the page and an agent over MCP share one
   definition. A new plain route is added here, with its reason, or it is an action. */
export interface ExemptRoute {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  reason: string;
  /** `mechanism` (no agent has a use for it), `covered` (`coveredBy` names the actions an agent
      uses instead) or `human-only` (`decision` names who decided an agent must not). Checked by
      `assertAgentComplete` (agent-complete test, `strict`). */
  kind: 'mechanism' | 'covered' | 'human-only';
  coveredBy?: readonly string[];
  decision?: string;
}

export const AGENT_EXEMPT_ROUTES: readonly ExemptRoute[] = [
  {
    method: 'GET',
    path: '/api/health',
    kind: 'mechanism',
    reason: 'the load balancer’s probe; nothing to act on',
  },

  // sign-in is the person's own, and an agent signs in another way (OAuth)
  {
    method: 'POST',
    path: '/api/auth/login',
    kind: 'mechanism',
    reason: 'password sign-in sets the session cookie',
  },
  {
    method: 'POST',
    path: '/api/auth/logout',
    kind: 'mechanism',
    reason: 'ends the page’s own session cookie',
  },
  {
    method: 'GET',
    path: '/api/auth/me',
    kind: 'mechanism',
    reason: 'the page asks who its cookie belongs to',
  },
  {
    method: 'POST',
    path: '/api/auth/view-as',
    kind: 'mechanism',
    reason: 'View as is a page feature and never available to an agent',
  },
  {
    method: 'GET',
    path: '/api/auth/invite/:token',
    kind: 'mechanism',
    reason: 'the sign-in link flow, public and token-bound',
  },
  {
    method: 'POST',
    path: '/api/auth/accept-invite',
    kind: 'mechanism',
    reason: 'the sign-in link flow: sets a password and a session cookie',
  },
  {
    method: 'POST',
    path: '/api/auth/forgot-password',
    kind: 'mechanism',
    reason: 'the sign-in link flow, public',
  },
  {
    method: 'POST',
    path: '/api/auth/reset-password',
    kind: 'mechanism',
    reason: 'the sign-in link flow: sets a password and a session cookie',
  },

  // streams: not a request and a reply
  {
    method: 'GET',
    path: '/api/events',
    kind: 'mechanism',
    reason: 'the page’s server-sent event stream; events are hints, an agent reads through actions',
  },
  {
    method: 'POST',
    path: '/api/agent/stream',
    kind: 'mechanism',
    reason: 'the in-app assistant’s run, a stream; an agent is the assistant',
  },
  {
    method: 'POST',
    path: '/api/llm/stream',
    kind: 'mechanism',
    reason: 'a paid model call as a stream, quota-limited per person',
  },
  {
    method: 'POST',
    path: '/api/llm/complete',
    kind: 'mechanism',
    reason: 'a paid model call, quota-limited per person; an agent has its own model',
  },
  {
    method: 'GET',
    path: '/api/agent/availability',
    kind: 'mechanism',
    reason: 'whether the in-app assistant is switched on; meaningless to an agent',
  },

  // the generic door to the actions themselves
  {
    method: 'GET',
    path: '/api/actions',
    kind: 'mechanism',
    reason: 'the generic door: lists the actions (an agent lists tools over MCP)',
  },
  {
    method: 'POST',
    path: '/api/actions/:name',
    kind: 'mechanism',
    reason: 'the generic door: runs an action by name (an agent calls tools over MCP)',
  },

  // a redirect: an agent cannot follow it
  {
    method: 'GET',
    path: '/api/admin/emails/:id/dev-link',
    kind: 'mechanism',
    reason:
      'a redirect to a local test sign-in link: a credential, followed by the person in the app',
  },

  // agent access: the doors an agent signs in and calls through are not actions
  {
    method: 'POST',
    path: '/api/mcp',
    kind: 'mechanism',
    reason: 'the MCP door itself: it calls the actions as tools, bearer token only, never a cookie',
  },
  {
    method: 'GET',
    path: '/api/mcp',
    kind: 'mechanism',
    reason: 'the MCP door answers 405: this app keeps no server-to-client stream',
  },
  {
    method: 'DELETE',
    path: '/api/mcp',
    kind: 'mechanism',
    reason: 'the MCP door answers 405: this app keeps no sessions to end',
  },
  {
    method: 'GET',
    path: '/.well-known/oauth-protected-resource',
    kind: 'mechanism',
    reason: 'RFC 9728 metadata an agent reads before signing in; public, 404 while agents are off',
  },
  {
    method: 'GET',
    path: '/.well-known/oauth-protected-resource/api/mcp',
    kind: 'mechanism',
    reason: 'RFC 9728 metadata for the MCP path; public, 404 while agents are off',
  },
  {
    method: 'GET',
    path: '/.well-known/oauth-authorization-server',
    kind: 'mechanism',
    reason: 'RFC 8414 metadata an agent reads before signing in; public, 404 while agents are off',
  },
  {
    method: 'GET',
    path: '/oauth/authorize',
    kind: 'mechanism',
    reason:
      'OAuth sign-in for agents: validates the request and sends the browser to the consent page',
  },
  {
    method: 'POST',
    path: '/oauth/token',
    kind: 'mechanism',
    reason: 'OAuth token endpoint for agents: code and refresh exchange, no cookie, no Origin',
  },
  {
    method: 'POST',
    path: '/oauth/revoke',
    kind: 'mechanism',
    reason: 'OAuth token revocation (RFC 7009), called by the agent itself',
  },

  // sensitive actions: never offered to an agent, granted or not; the person does these in the app
  {
    method: 'POST',
    path: '/api/users',
    kind: 'mechanism',
    reason:
      'invites a user and sends them a sign-in link: sensitive, so never offered to an agent, granted or not; the person does it in the app',
  },
  {
    method: 'PATCH',
    path: '/api/users/:userId',
    kind: 'mechanism',
    reason:
      'changes a user’s role or status: sensitive, so never offered to an agent, granted or not; the person does it in the app',
  },
  {
    method: 'POST',
    path: '/api/users/:userId/resend-invite',
    kind: 'mechanism',
    reason:
      'sends a sign-in link: sensitive, so never offered to an agent, granted or not; the person does it in the app',
  },
  {
    method: 'POST',
    path: '/api/admin/notifications/broadcast',
    kind: 'mechanism',
    reason:
      'notifies every user: sensitive, so never offered to an agent, granted or not; the person does it in the app',
  },
  {
    method: 'PUT',
    path: '/api/settings',
    kind: 'mechanism',
    reason:
      'changes run-time settings, the switch for agent access included: sensitive, so never offered to an agent, granted or not; the person does it in the app',
  },
  {
    method: 'GET',
    path: '/api/admin/emails/:id',
    kind: 'mechanism',
    reason:
      'returns a sent mail, sign-in link and all: sensitive, so never offered to an agent, granted or not; the person does it in the app',
  },
  {
    method: 'POST',
    path: '/api/account/password',
    kind: 'mechanism',
    reason:
      'changes the password: sensitive, so never offered to an agent, granted or not; the person does it in the app',
  },
  {
    method: 'GET',
    path: '/api/account/sessions',
    kind: 'mechanism',
    reason:
      'lists the person’s own sessions: sensitive, so never offered to an agent, granted or not; the person does it in the app',
  },
  {
    method: 'POST',
    path: '/api/account/sessions/revoke-others',
    kind: 'mechanism',
    reason:
      'ends the person’s other sessions: sensitive, so never offered to an agent, granted or not; the person does it in the app',
  },
  {
    method: 'DELETE',
    path: '/api/account/sessions/:id',
    kind: 'mechanism',
    reason:
      'ends one of the person’s sessions: sensitive, so never offered to an agent, granted or not; the person does it in the app',
  },

  // confirm actions: the MCP door lists none and refuses them with "do it in the app" (they become tools through the approval link, 1.0.62)
  {
    method: 'DELETE',
    path: '/api/account/avatar',
    kind: 'mechanism',
    reason:
      'removes the person’s picture; asks the person first: must be confirmed by the person, which the MCP door does not offer yet; done in the app',
  },
  {
    method: 'POST',
    path: '/api/admin/jobs/:id/retry',
    kind: 'mechanism',
    reason:
      're-runs a failed job; asks the person first: must be confirmed by the person, which the MCP door does not offer yet; done in the app',
  },

  // `agent: false`: the assistant’s saved chats are the person’s own history, nothing an outside agent has a use for
  {
    method: 'GET',
    path: '/api/agent/conversations',
    kind: 'mechanism',
    reason:
      'the assistant’s saved chats, listed for the page: the person’s own chat history, so not offered to agents',
  },
  {
    method: 'GET',
    path: '/api/agent/conversations/:id',
    kind: 'mechanism',
    reason:
      'one saved chat, opened by the page: the person’s own chat history, so not offered to agents',
  },
  {
    method: 'PATCH',
    path: '/api/agent/conversations/:id',
    kind: 'mechanism',
    reason: 'renames a saved chat: the person’s own chat history, so not offered to agents',
  },
  {
    method: 'DELETE',
    path: '/api/agent/conversations/:id',
    kind: 'mechanism',
    reason: 'deletes a saved chat: the person’s own chat history, so not offered to agents',
  },

  // `agent: false`: agent access itself; an agent must not approve itself, widen its own writes or read another person’s connections
  {
    method: 'GET',
    path: '/api/agent-access/requests/:requestId',
    kind: 'mechanism',
    reason:
      'the consent page reads a sign-in request: managing agent access is the person’s own call, so not offered to agents',
  },
  {
    method: 'POST',
    path: '/api/agent-access/requests/:requestId/approve',
    kind: 'mechanism',
    reason:
      'the person approves a sign-in request: managing agent access is the person’s own call, so not offered to agents',
  },
  {
    method: 'POST',
    path: '/api/agent-access/requests/:requestId/deny',
    kind: 'mechanism',
    reason:
      'the person denies a sign-in request: managing agent access is the person’s own call, so not offered to agents',
  },
  {
    method: 'GET',
    path: '/api/agent-access/connections',
    kind: 'mechanism',
    reason:
      'the person’s own agent connections: managing agent access is the person’s own call, so not offered to agents',
  },
  {
    method: 'DELETE',
    path: '/api/agent-access/connections/:connectionId',
    kind: 'mechanism',
    reason:
      'the person ends an agent connection: managing agent access is the person’s own call, so not offered to agents',
  },
  {
    method: 'GET',
    path: '/api/agent-access/connections/:connectionId/grants',
    kind: 'mechanism',
    reason:
      'the writes a connection may run: managing agent access is the person’s own call, so not offered to agents',
  },
  {
    method: 'PUT',
    path: '/api/agent-access/connections/:connectionId/grants/:action',
    kind: 'mechanism',
    reason:
      'the person allows a write for a connection: managing agent access is the person’s own call, so not offered to agents',
  },
  {
    method: 'DELETE',
    path: '/api/agent-access/connections/:connectionId/grants/:action',
    kind: 'mechanism',
    reason:
      'the person withdraws a write grant: managing agent access is the person’s own call, so not offered to agents',
  },
  {
    method: 'PUT',
    path: '/api/agent-access/connections/:connectionId/role-cap',
    kind: 'mechanism',
    reason:
      'the person sets the role one of their agent connections acts as: managing agent access is the person’s own call, so not offered to agents',
  },
  {
    method: 'GET',
    path: '/api/agent-access/audit',
    kind: 'mechanism',
    reason:
      'what the person’s agents did: managing agent access is the person’s own call, so not offered to agents',
  },
  {
    method: 'GET',
    path: '/api/agent-access/approvals',
    kind: 'mechanism',
    reason:
      'what the person’s agents wait to run: only the person decides, so the list is not offered to agents',
  },
  {
    method: 'POST',
    path: '/api/agent-access/approvals/:approvalId/decision',
    kind: 'mechanism',
    reason:
      'the person says yes or no to an agent’s request: an agent must never approve itself, so not offered to agents',
  },

  // `agent: false`: the Errors page is the person's own (kit 1.0.64 review, S1): a model must not
  // read every group, nor mute an alert
  {
    method: 'GET',
    path: '/api/admin/errors',
    kind: 'human-only',
    decision: 'kit 1.0.64 review, S1: the admin reads the Errors page; no model is offered it',
    reason: 'the list of error groups: the person’s own page, so not offered to agents',
  },
  {
    method: 'GET',
    path: '/api/admin/errors/:fingerprint',
    kind: 'human-only',
    decision: 'kit 1.0.64 review, S1: the admin reads the Errors page; no model is offered it',
    reason: 'one error group with its spans: the person’s own page, so not offered to agents',
  },
  {
    method: 'POST',
    path: '/api/admin/errors/:fingerprint/status',
    kind: 'human-only',
    decision: 'kit 1.0.64 review, S1: only the admin resolves or mutes an error; no model does',
    reason: 'resolving or muting an error group changes what alerts: not offered to agents',
  },

  {
    method: 'GET',
    path: '/api/openapi.json',
    kind: 'mechanism',
    reason: 'the description of the API; agents read tools over MCP',
  },

  {
    method: 'GET',
    path: '/api/db/ping',
    kind: 'mechanism',
    reason: 'an operator’s database probe; nothing a person acts on',
  },
  {
    method: 'POST',
    path: '/api/dev/throw',
    kind: 'mechanism',
    reason: 'local proof of error capture; absent in production',
  },
];

/** Paths the Vercel function (api/index.ts) answers itself, before the route table. They are
    checked with the table: each is exempt here, with its reason, or is a table route it only
    answers differently on Vercel. */
export const VERCEL_FRONT_ROUTES: readonly ExemptRoute[] = [
  {
    method: 'GET',
    path: '/api/cron/jobs',
    kind: 'mechanism',
    reason: 'Vercel Cron runs due jobs; bearer CRON_SECRET only, nothing a person or agent calls',
  },
];

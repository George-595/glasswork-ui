/* The routes that are NOT actions, each with the reason an agent has no use for it or must not
   have it (docs/AGENT-ACCESS.md, "Complete by check"). Every other route of the table is the
   `http` binding of an action (services/actions), so the page and an agent over MCP share one
   definition. A new plain route is added here, with its reason, or it is an action. */
export interface ExemptRoute {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  reason: string;
}

export const AGENT_EXEMPT_ROUTES: readonly ExemptRoute[] = [
  { method: 'GET', path: '/api/health', reason: 'the load balancer’s probe; nothing to act on' },

  // sign-in is the person's own, and an agent signs in another way (OAuth)
  { method: 'POST', path: '/api/auth/login', reason: 'password sign-in sets the session cookie' },
  { method: 'POST', path: '/api/auth/logout', reason: 'ends the page’s own session cookie' },
  { method: 'GET', path: '/api/auth/me', reason: 'the page asks who its cookie belongs to' },
  {
    method: 'POST',
    path: '/api/auth/view-as',
    reason: 'View as is a page feature and never available to an agent',
  },
  {
    method: 'GET',
    path: '/api/auth/invite/:token',
    reason: 'the sign-in link flow, public and token-bound',
  },
  {
    method: 'POST',
    path: '/api/auth/accept-invite',
    reason: 'the sign-in link flow: sets a password and a session cookie',
  },
  { method: 'POST', path: '/api/auth/forgot-password', reason: 'the sign-in link flow, public' },
  {
    method: 'POST',
    path: '/api/auth/reset-password',
    reason: 'the sign-in link flow: sets a password and a session cookie',
  },

  // streams: not a request and a reply
  {
    method: 'GET',
    path: '/api/events',
    reason: 'the page’s server-sent event stream; events are hints, an agent reads through actions',
  },
  {
    method: 'POST',
    path: '/api/agent/stream',
    reason: 'the in-app assistant’s run, a stream; an agent is the assistant',
  },
  {
    method: 'POST',
    path: '/api/llm/stream',
    reason: 'a paid model call as a stream, quota-limited per person',
  },
  {
    method: 'POST',
    path: '/api/llm/complete',
    reason: 'a paid model call, quota-limited per person; an agent has its own model',
  },
  {
    method: 'GET',
    path: '/api/agent/availability',
    reason: 'whether the in-app assistant is switched on; meaningless to an agent',
  },

  // the generic door to the actions themselves
  {
    method: 'GET',
    path: '/api/actions',
    reason: 'the generic door: lists the actions (an agent lists tools over MCP)',
  },
  {
    method: 'POST',
    path: '/api/actions/:name',
    reason: 'the generic door: runs an action by name (an agent calls tools over MCP)',
  },

  // binary bodies and redirects: a JSON tool cannot carry them (yet)
  { method: 'GET', path: '/api/files/:id', reason: 'a binary download (streamed, ETag), not JSON' },
  {
    method: 'PUT',
    path: '/api/account/avatar',
    reason: 'a binary upload; becomes an action with fileInput() later',
  },
  {
    method: 'GET',
    path: '/api/admin/emails/:id/dev-link',
    reason:
      'a redirect to a local test sign-in link: a credential, followed by the person in the app',
  },

  // agent access: the doors an agent signs in and calls through are not actions
  {
    method: 'POST',
    path: '/api/mcp',
    reason: 'the MCP door itself: it calls the actions as tools, bearer token only, never a cookie',
  },
  {
    method: 'GET',
    path: '/api/mcp',
    reason: 'the MCP door answers 405: this app keeps no server-to-client stream',
  },
  {
    method: 'DELETE',
    path: '/api/mcp',
    reason: 'the MCP door answers 405: this app keeps no sessions to end',
  },
  {
    method: 'GET',
    path: '/.well-known/oauth-protected-resource',
    reason: 'RFC 9728 metadata an agent reads before signing in; public, 404 while agents are off',
  },
  {
    method: 'GET',
    path: '/.well-known/oauth-protected-resource/api/mcp',
    reason: 'RFC 9728 metadata for the MCP path; public, 404 while agents are off',
  },
  {
    method: 'GET',
    path: '/.well-known/oauth-authorization-server',
    reason: 'RFC 8414 metadata an agent reads before signing in; public, 404 while agents are off',
  },
  {
    method: 'GET',
    path: '/oauth/authorize',
    reason:
      'OAuth sign-in for agents: validates the request and sends the browser to the consent page',
  },
  {
    method: 'POST',
    path: '/oauth/token',
    reason: 'OAuth token endpoint for agents: code and refresh exchange, no cookie, no Origin',
  },
  {
    method: 'POST',
    path: '/oauth/revoke',
    reason: 'OAuth token revocation (RFC 7009), called by the agent itself',
  },

  {
    method: 'GET',
    path: '/api/db/ping',
    reason: 'an operator’s database probe; nothing a person acts on',
  },
];

/** Paths the Vercel function (api/index.ts) answers itself, before the route table. They are
    checked with the table: each is exempt here, with its reason, or is a table route it only
    answers differently on Vercel. */
export const VERCEL_FRONT_ROUTES: readonly ExemptRoute[] = [
  {
    method: 'GET',
    path: '/api/cron/jobs',
    reason: 'Vercel Cron runs due jobs; bearer CRON_SECRET only, nothing a person or agent calls',
  },
];

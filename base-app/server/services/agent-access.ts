import { type Action, type ActionRegistry, needsGrant } from '@apps/server/actions';
import { createAgentStore, SERVER_MIGRATIONS } from '@apps/server/agents';
import type { DbClient } from '@apps/server/db';
import type { Principal, RequestContext } from '@apps/server/http';
import { agentVisible } from '@apps/server/mcp';
import { type ClientDocFetcher, createAgentOAuth } from '@apps/server/oauth';
import type { Role } from '../../shared/api.ts';
import { createRepositories } from '../repositories/index.ts';
import { defineJob, type JobsService } from './jobs.ts';
import type { AgentRevoker } from './platform-deps.ts';
import type { SettingsService } from './settings.ts';

export { SERVER_MIGRATIONS };

/* Agent access (docs/AGENT-ACCESS.md): a person connects Claude Code, or any MCP client, signs in
   as themself, and the agent can do what that person can, read-only until they allow each write.

   This file holds the pieces the app wires together: the package's store (connections, grants,
   audit, the database-backed limit) and OAuth server, the one question "is it switched on"
   (`agents.enabled`, an admin setting, off by default), the writes a person may allow, and the
   daily sweep. The routes are in routes/agent-access.ts, the actions in actions/agent-access.ts. */

/** The highest role an agent runs with, whatever its person is: an admin's agent is an editor. */
export const AGENT_ROLE_CAP: Role = 'editor';

export interface AgentAccessOptions {
  db: DbClient;
  settings: Pick<SettingsService, 'get'>;
  jobs: JobsService;
  /** The app's public address; the issuer of the sign-in and the base of the MCP URL. */
  appBaseUrl: string;
  /** The caller's address: the app's proxy-aware one (routes/auth.ts). Default the socket's. */
  ip?: (ctx: RequestContext) => string;
  /** `https:` hosts a client may send the person back to (AGENT_REDIRECT_HOSTS). Default none:
      only a callback on the person's own computer. */
  redirectHosts?: readonly string[];
  /** TESTS ONLY (refused in production): http client ids, and where their documents come from. */
  allowHttpClientIds?: boolean;
  fetchDoc?: ClientDocFetcher;
  callsPerMinute?: number;
  /** A revoke that failed after its commit (the queued job will retry it). */
  onError?: (err: unknown) => void;
  now?: () => Date;
  /** The registry the grants are checked against; a closure, because the registry holds this
      service's own actions. */
  registry: () => ActionRegistry;
  rankOf: (role: Role) => number;
}

export function createAgentAccess(options: AgentAccessOptions) {
  const { db } = options;
  const origin = new URL(options.appBaseUrl).origin;
  const users = createRepositories(db).users;
  const now = options.now ? { now: options.now } : {};

  const store = createAgentStore({
    db,
    resource: `${origin}/api/mcp`,
    // the person as they are now: a suspended or invited account has no agent
    loadUser: async (id): Promise<Principal | null> => {
      const user = await users.findById(id);
      return user?.status === 'active'
        ? { id: user.id, name: user.name, email: user.email, role: user.role }
        : null;
    },
    ...(options.callsPerMinute ? { callsPerMinute: options.callsPerMinute } : {}),
    ...now,
  });
  const oauth = createAgentOAuth({
    db,
    store,
    origin,
    consentPath: '/connect/agent',
    resourceName: 'Agent access',
    redirectHosts: options.redirectHosts ?? [],
    ip: options.ip ?? ((ctx) => ctx.req.socket?.remoteAddress ?? ''),
    ...(options.allowHttpClientIds ? { allowHttpClientIds: true } : {}),
    ...(options.fetchDoc ? { fetchDoc: options.fetchDoc } : {}),
    ...now,
  });

  // the daily sweep: expired requests, codes and tokens, old connections, audit rows over 90 days
  const sweep = defineJob<undefined>({
    kind: 'sweep_agent_access',
    maxAttempts: 3,
    parse: () => undefined,
    run: async () => {
      await store.sweep();
    },
  });
  options.jobs.register(sweep);
  options.jobs.schedule({ name: 'sweep_agent_access', every: '1d', job: sweep });

  const capped = (user: Principal): Principal =>
    options.rankOf(user.role) <= options.rankOf(AGENT_ROLE_CAP)
      ? user
      : { ...user, role: AGENT_ROLE_CAP };

  // the backstop for a revoke that could not run right after its commit (idempotent)
  const revokeJob = defineJob<{ userId: string; reason: string }>({
    kind: 'revoke_agent_access',
    maxAttempts: 10,
    parse: (raw) => {
      const p = raw as { userId?: unknown; reason?: unknown };
      if (typeof p.userId !== 'string' || typeof p.reason !== 'string') {
        throw new Error('revoke_agent_access: bad payload');
      }
      return { userId: p.userId, reason: p.reason };
    },
    run: async ({ userId, reason }) => {
      await store.revokeAllForUser(userId, reason);
    },
  });
  options.jobs.register(revokeJob);

  const revoker: AgentRevoker = {
    async durably(tx, userId, reason) {
      await options.jobs.enqueueJob(tx, revokeJob, { userId, reason });
    },
    async revokeAll(userId, reason) {
      try {
        await store.revokeAllForUser(userId, reason);
      } catch (err) {
        options.onError?.(err);
      }
    },
  };

  return {
    store,
    oauth,
    urls: oauth.urls,
    /** The one switch: the MCP route, the sign-in endpoints and the metadata documents answer
        404 until an admin turns agent access on. */
    enabled: (): Promise<boolean> => options.settings.get('agents.enabled'),
    /** The writes an agent could be allowed to run for this person: what they could run, capped
        like the agent, minus what is sensitive, asks first or is never for agents. */
    grantable(user: Principal): Action[] {
      const registry = options.registry();
      const agent = capped(user);
      return registry.all.filter((a) => needsGrant(a) && agentVisible(registry, agent, a));
    },
    revoker,
  };
}
export type AgentAccess = ReturnType<typeof createAgentAccess>;

import { type Action, type ActionRegistry, needsGrant } from '@glassyard/server/actions';
import { createAgentStore, SERVER_MIGRATIONS } from '@glassyard/server/agents';
import type { DbClient } from '@glassyard/server/db';
import type { Principal, RequestContext } from '@glassyard/server/http';
import { agentVisible } from '@glassyard/server/mcp';
import { type ClientDocFetcher, createAgentOAuth } from '@glassyard/server/oauth';
import type { Role } from '../../shared/api.ts';
import { createRepositories } from '../repositories/index.ts';
import { defineJob, type JobsService } from './jobs.ts';
import type { AgentRevoker } from './platform-deps.ts';
import type { SettingsService } from './settings.ts';

export { SERVER_MIGRATIONS };

/* Agent access (docs/AGENT-ACCESS.md): a person connects Claude Code, or any MCP client, signs in
   as themself, and the agent can do what that person can, read-only until they allow each write.

   This file holds the pieces the app wires together: the package's store (connections, grants,
   audit, approvals, the database-backed limit) and OAuth server, the one question "is it switched on"
   (`agents.enabled`, an admin setting, off by default), the writes a person may allow, and the
   daily sweep. The routes are in routes/agent-access.ts, the actions in actions/agent-access.ts. */

/** The highest role an agent runs with by default, whatever its person is: an admin's agent is
    an editor. A person may set their own connection's cap to another role (`setRoleCap`). */
export const AGENT_ROLE_CAP: Role = 'editor';

/** The roles, lowest first: what a connection's cap may be. */
export const AGENT_ROLES: readonly Role[] = ['viewer', 'editor', 'admin'];

/** A connection whose cap is raised above the default ends within this many days. */
export const RAISED_CAP_DAYS = 14;
const DAY_MS = 86_400_000;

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
  /** Hosts a client metadata document may come from (AGENT_CLIENT_HOSTS). Default: any https host. */
  clientHosts?: readonly string[];
  /** DEVELOPMENT ONLY (AGENT_DEV_CLIENT; refused in production): pre-register the MCP proof client. */
  devClient?: boolean;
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
    ...(options.clientHosts && options.clientHosts.length > 0
      ? { clientHosts: options.clientHosts }
      : {}),
    ...(options.devClient ? { devClient: true } : {}),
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

  /** The person as an agent with this cap sees them: never above their own role. */
  const capped = (user: Principal, cap: Role | null): Principal => {
    const limit = cap ?? AGENT_ROLE_CAP;
    return options.rankOf(user.role) <= options.rankOf(limit) ? user : { ...user, role: limit };
  };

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
    /** The title of an action, or its name when it is gone: what the approvals page shows. */
    titles: (): Map<string, string> =>
      new Map(options.registry().all.map((a) => [a.name, a.title])),
    /** The page a person decides an agent's request on: the link an agent is given ends in
        `#approval-<id>`. */
    approvalUrl: `${origin}/account/agents`,
    /** The one switch: the MCP route, the sign-in endpoints and the metadata documents answer
        404 until an admin turns agent access on. */
    enabled: (): Promise<boolean> => options.settings.get('agents.enabled'),
    /** The writes an agent could be allowed to run for this person on a connection with this cap
        (null: the default): what they could run, capped like the agent, minus what is
        sensitive or never for agents. Actions that ask first are included: the agent asks for an
        approval link (the door's `approvals`), and the person decides each call. */
    grantable(user: Principal, cap: Role | null = null): Action[] {
      const registry = options.registry();
      const agent = capped(user, cap);
      return registry.all.filter((a) => needsGrant(a) && agentVisible(registry, agent, a, true));
    },
    /** The caps this person may choose for their own connection: their own role and below,
        lowest first. */
    capOptions(user: Principal): Role[] {
      return AGENT_ROLES.filter((r) => options.rankOf(r) <= options.rankOf(user.role));
    },
    /** Sets a connection's cap for its own person. Refused (false) when the cap is above the
        person's own role or is not a role. A cap above the default ends the connection within
        `RAISED_CAP_DAYS` (never later than it already did). */
    async setRoleCap(user: Principal, connectionId: string, cap: Role | null): Promise<boolean> {
      if (cap !== null) {
        if (!AGENT_ROLES.includes(cap)) return false;
        if (options.rankOf(cap) > options.rankOf(user.role)) return false;
      }
      const raised = cap !== null && options.rankOf(cap) > options.rankOf(AGENT_ROLE_CAP);
      return store.setRoleCap({
        connectionId,
        userId: user.id,
        roleCap: cap,
        ...(raised
          ? {
              expiresAt: new Date(
                (options.now?.() ?? new Date()).getTime() + RAISED_CAP_DAYS * DAY_MS,
              ),
            }
          : {}),
      });
    },
    revoker,
  };
}
export type AgentAccess = ReturnType<typeof createAgentAccess>;

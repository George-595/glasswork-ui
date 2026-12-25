import { dateTime } from '@glassyard/server/schema';
import type { Role } from '../../../shared/api.ts';
import type { AgentAccess } from '../agent-access.ts';
import { AGENT_ROLE_CAP, AGENT_ROLES } from '../agent-access.ts';
import { ServiceError } from '../errors.ts';
import { type Action, defineAction } from './define.ts';

/* Agent access, as the person manages it (docs/AGENT-ACCESS.md, section 4). Every action here is
   `agent: false`: an agent is never offered one, so it cannot approve itself, widen its own
   writes or read another person's connections. They are the app's pages' calls, nothing else.

   - The consent page: read a request, approve it, deny it (the package binds a request to the
     first person who opens it).
   - Agent access (`/account/agents`): the person's connections, the writes they may allow for
     each, and what the agent did.

   Switching agent access off (`agents.enabled`) stops new sign-ins and every agent call at the
   door (routes/agent-access.ts), and the consent calls say so; a person can still see and end
   their connections. */
const ID = { type: 'string', minLength: 1, maxLength: 64 } as const;
const NO_INPUT = { type: 'object', properties: {}, additionalProperties: false } as const;

const DONE = { type: 'object', properties: {}, additionalProperties: false } as const;
const REDIRECT = {
  type: 'object',
  properties: { redirectTo: { type: 'string', description: 'where to send the browser next' } },
  required: ['redirectTo'],
  additionalProperties: false,
} as const;
const ROLE = { type: 'string', enum: ['viewer', 'editor', 'admin'] } as const;
const CONNECTION = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    clientId: { type: 'string' },
    clientName: { type: 'string' },
    label: { type: 'string' },
    createdAt: dateTime(),
    lastUsedAt: { anyOf: [dateTime(), { type: 'null' }], description: 'null before first use' },
    expiresAt: dateTime(),
    roleCap: {
      ...ROLE,
      description: 'the highest role this agent acts as: the default unless the person set one',
    },
    capRaised: {
      type: 'boolean',
      description: 'whether the cap is above the default, so the connection ends within 14 days',
    },
  },
  required: [
    'id',
    'clientId',
    'clientName',
    'label',
    'createdAt',
    'lastUsedAt',
    'expiresAt',
    'roleCap',
    'capRaised',
  ],
  additionalProperties: false,
} as const;
const WRITE_GRANT = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    title: { type: 'string' },
    description: { type: 'string' },
    granted: { type: 'boolean' },
  },
  required: ['name', 'title', 'description', 'granted'],
  additionalProperties: false,
} as const;
const AUDIT_ENTRY = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    connectionId: { type: 'string' },
    action: { type: 'string' },
    effect: { type: 'string', enum: ['read', 'visual', 'write'] },
    outcome: {
      anyOf: [{ type: 'string', enum: ['ok', 'invalid', 'refused', 'error'] }, { type: 'null' }],
      description: 'null while the call is still running',
    },
    code: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    at: dateTime(),
  },
  required: ['id', 'connectionId', 'action', 'effect', 'outcome', 'code', 'at'],
  additionalProperties: false,
} as const;

const APPROVAL = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    connectionId: { type: 'string' },
    connectionLabel: { type: 'string' },
    action: { type: 'string' },
    title: { type: 'string', description: 'the action’s title, or its name if it is gone' },
    summary: {
      type: 'string',
      description: 'the input as JSON, with secret fields replaced: what is being approved',
    },
    createdAt: dateTime(),
    expiresAt: dateTime(),
  },
  required: [
    'id',
    'connectionId',
    'connectionLabel',
    'action',
    'title',
    'summary',
    'createdAt',
    'expiresAt',
  ],
  additionalProperties: false,
} as const;

/** A stored cap that is not a role this app has acts as the lowest role (the door ranks an unknown
    role below every known one), so it is shown as that. */
const roleOf = (stored: string | null): Role =>
  stored === null ? AGENT_ROLE_CAP : (AGENT_ROLES.find((r) => r === stored) ?? 'viewer');

const connectionNotFound = () =>
  new ServiceError('not_found', 'connection_not_found', 'This connection is not found.');

const EFFECTS = ['read', 'visual', 'write'] as const;
const OUTCOMES = ['ok', 'invalid', 'refused', 'error'] as const;
/** An unknown stored effect is shown as a write (the one that asks most of a reader). */
function effectOf(v: string): (typeof EFFECTS)[number] {
  return (EFFECTS as readonly string[]).includes(v) ? (v as (typeof EFFECTS)[number]) : 'write';
}
/** An unknown stored outcome is shown as an error, never hidden. */
function outcomeOf(v: string | null): (typeof OUTCOMES)[number] | null {
  if (v === null) return null;
  return (OUTCOMES as readonly string[]).includes(v) ? (v as (typeof OUTCOMES)[number]) : 'error';
}

export function agentAccessActions(deps: { access: AgentAccess }): Action[] {
  const { access } = deps;
  const { store, oauth } = access;

  const whenOn = async () => {
    if (!(await access.enabled())) {
      throw new ServiceError(
        'unavailable',
        'agents_disabled',
        'Agent access is switched off for this app. An admin can turn it on.',
      );
    }
  };
  // the connection must be the caller's own: another person's is "not found"
  const own = async (userId: string, id: string) => {
    const c = await store.connection(id);
    if (!c || c.userId !== userId) throw connectionNotFound();
    return c;
  };

  return [
    defineAction({
      name: 'read_agent_request',
      title: 'Read an agent sign-in request',
      description:
        'What an agent asks to connect as: its name, where it runs and where it returns.',
      effect: 'read',
      role: 'viewer',
      agent: false,
      http: { method: 'GET', path: '/api/agent-access/requests/:requestId' },
      input: {
        type: 'object',
        properties: { requestId: ID },
        required: ['requestId'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: {
          request: {
            type: 'object',
            properties: {
              requestId: { type: 'string' },
              clientName: { type: 'string' },
              clientHost: { type: 'string' },
              redirectHost: { type: 'string' },
              loopback: { type: 'boolean' },
              defaultLabel: { type: 'string' },
              expiresAt: dateTime(),
            },
            required: [
              'requestId',
              'clientName',
              'clientHost',
              'redirectHost',
              'loopback',
              'defaultLabel',
              'expiresAt',
            ],
            additionalProperties: false,
          },
        },
        required: ['request'],
        additionalProperties: false,
      },
      run: async (ctx, i) => {
        await whenOn();
        return { request: await oauth.readRequest(i.requestId, ctx.user) };
      },
    }),
    defineAction({
      name: 'approve_agent_request',
      title: 'Allow an agent to connect',
      description:
        'Approve a sign-in request: the agent acts as you, read-only until you allow writes.',
      effect: 'write',
      role: 'viewer',
      agent: false,
      http: {
        method: 'POST',
        path: '/api/agent-access/requests/:requestId/approve',
        bodyLimitBytes: 2048,
      },
      input: {
        type: 'object',
        properties: { requestId: ID, label: { type: 'string', maxLength: 120 } },
        required: ['requestId'],
        additionalProperties: false,
      },
      output: REDIRECT,
      run: async (ctx, i) => {
        await whenOn();
        const { redirectTo } = await oauth.approveRequest(
          i.requestId,
          ctx.user,
          i.label ? { label: i.label } : {},
        );
        return { redirectTo };
      },
    }),
    defineAction({
      name: 'deny_agent_request',
      title: 'Refuse an agent',
      description: 'Refuse a sign-in request.',
      effect: 'write',
      role: 'viewer',
      agent: false,
      http: { method: 'POST', path: '/api/agent-access/requests/:requestId/deny' },
      input: {
        type: 'object',
        properties: { requestId: ID },
        required: ['requestId'],
        additionalProperties: false,
      },
      output: REDIRECT,
      run: async (ctx, i) => {
        await whenOn();
        return oauth.denyRequest(i.requestId, ctx.user);
      },
    }),
    defineAction({
      name: 'list_agent_connections',
      title: 'List agent connections',
      description: 'The agents connected to this account, and whether agent access is on.',
      effect: 'read',
      role: 'viewer',
      agent: false,
      http: { method: 'GET', path: '/api/agent-access/connections' },
      input: NO_INPUT,
      output: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean', description: 'whether agent access is switched on' },
          connections: { type: 'array', items: CONNECTION },
          defaultRoleCap: {
            ...ROLE,
            description: 'the cap a connection has until the person sets one',
          },
          roleCapOptions: {
            type: 'array',
            items: ROLE,
            description: 'the caps this person may choose: their own role and below, lowest first',
          },
        },
        required: ['enabled', 'connections', 'defaultRoleCap', 'roleCapOptions'],
        additionalProperties: false,
      },
      run: async (ctx) => {
        const [enabled, all] = await Promise.all([
          access.enabled(),
          store.listConnections(ctx.user.id),
        ]);
        return {
          enabled,
          connections: all
            .filter((c) => c.state === 'active')
            .map((c) => ({
              id: c.id,
              clientId: c.clientId,
              clientName: c.clientName,
              label: c.label,
              createdAt: c.createdAt,
              lastUsedAt: c.lastUsedAt,
              expiresAt: c.expiresAt,
              roleCap: roleOf(c.roleCap),
              capRaised:
                AGENT_ROLES.indexOf(roleOf(c.roleCap)) > AGENT_ROLES.indexOf(AGENT_ROLE_CAP),
            })),
          defaultRoleCap: AGENT_ROLE_CAP,
          roleCapOptions: access.capOptions(ctx.user),
        };
      },
    }),
    defineAction({
      name: 'revoke_agent_connection',
      title: 'Disconnect an agent',
      description: 'End a connection and every token of it at once. An admin may end anyone’s.',
      effect: 'write',
      role: 'viewer',
      agent: false,
      destructive: true,
      http: { method: 'DELETE', path: '/api/agent-access/connections/:connectionId' },
      input: {
        type: 'object',
        properties: { connectionId: ID },
        required: ['connectionId'],
        additionalProperties: false,
      },
      output: DONE,
      run: async (ctx, i) => {
        const done = await store.revokeConnection(i.connectionId, {
          userId: ctx.user.id,
          isAdmin: ctx.user.role === 'admin',
        });
        if (!done) throw connectionNotFound();
        return {};
      },
    }),
    defineAction({
      name: 'list_agent_grants',
      title: 'List the writes an agent may run',
      description: 'The writes you could allow for this connection, and which are allowed.',
      effect: 'read',
      role: 'viewer',
      agent: false,
      http: { method: 'GET', path: '/api/agent-access/connections/:connectionId/grants' },
      input: {
        type: 'object',
        properties: { connectionId: ID },
        required: ['connectionId'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: { writes: { type: 'array', items: WRITE_GRANT } },
        required: ['writes'],
        additionalProperties: false,
      },
      run: async (ctx, i) => {
        const c = await own(ctx.user.id, i.connectionId);
        const granted = new Set((await store.listGrants(i.connectionId)).map((g) => g.action));
        return {
          writes: access
            .grantable(ctx.user, roleOf(c.roleCap))
            .map((a) => ({
              name: a.name,
              title: a.title,
              description: a.description,
              granted: granted.has(a.name),
            }))
            .sort((a, b) => a.title.localeCompare(b.title)),
        };
      },
    }),
    defineAction({
      name: 'grant_agent_write',
      title: 'Allow an agent to run a write',
      description: 'Let one connection run one write action as you.',
      effect: 'write',
      role: 'viewer',
      agent: false,
      idempotent: true,
      http: { method: 'PUT', path: '/api/agent-access/connections/:connectionId/grants/:action' },
      input: {
        type: 'object',
        properties: { connectionId: ID, action: ID },
        required: ['connectionId', 'action'],
        additionalProperties: false,
      },
      output: DONE,
      run: async (ctx, i) => {
        const c = await own(ctx.user.id, i.connectionId);
        // only what this person could run, and what an agent may ever run: never a sensitive
        // action, one that asks first, one for pages only, or one above this agent's role
        if (!access.grantable(ctx.user, roleOf(c.roleCap)).some((a) => a.name === i.action)) {
          throw new ServiceError(
            'invalid',
            'not_grantable',
            'An agent cannot be allowed to do that. It can only be done by you, in the app.',
            'action',
          );
        }
        if (!(await store.grantWrite(i.connectionId, i.action, { userId: ctx.user.id }))) {
          throw connectionNotFound();
        }
        return {};
      },
    }),
    defineAction({
      name: 'set_agent_role_cap',
      title: 'Set the role an agent acts as',
      description:
        'Choose the highest role one of your connections acts as: your own role or below, or null for the default. Raising it above the default ends the connection within 14 days.',
      effect: 'write',
      role: 'viewer',
      agent: false,
      idempotent: true,
      http: { method: 'PUT', path: '/api/agent-access/connections/:connectionId/role-cap' },
      input: {
        type: 'object',
        properties: { connectionId: ID, roleCap: { anyOf: [ROLE, { type: 'null' }] } },
        required: ['connectionId', 'roleCap'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: {
          roleCap: ROLE,
          capRaised: { type: 'boolean' },
          expiresAt: dateTime(),
        },
        required: ['roleCap', 'capRaised', 'expiresAt'],
        additionalProperties: false,
      },
      run: async (ctx, i) => {
        const c = await own(ctx.user.id, i.connectionId);
        if (c.state !== 'active') throw connectionNotFound();
        // the person's own role is the ceiling: nobody sets another's cap, nor above themself
        if (i.roleCap !== null && !access.capOptions(ctx.user).includes(i.roleCap)) {
          throw new ServiceError(
            'forbidden',
            'cap_above_role',
            'You can set an agent to your own role or lower, no higher.',
            'roleCap',
          );
        }
        if (!(await access.setRoleCap(ctx.user, i.connectionId, i.roleCap))) {
          throw connectionNotFound();
        }
        const after = await own(ctx.user.id, i.connectionId);
        const cap = roleOf(after.roleCap);
        return {
          roleCap: cap,
          capRaised: AGENT_ROLES.indexOf(cap) > AGENT_ROLES.indexOf(AGENT_ROLE_CAP),
          expiresAt: after.expiresAt,
        };
      },
    }),
    defineAction({
      name: 'revoke_agent_write',
      title: 'Stop an agent running a write',
      description: 'Take back a write you allowed for a connection.',
      effect: 'write',
      role: 'viewer',
      agent: false,
      idempotent: true,
      http: {
        method: 'DELETE',
        path: '/api/agent-access/connections/:connectionId/grants/:action',
      },
      input: {
        type: 'object',
        properties: { connectionId: ID, action: ID },
        required: ['connectionId', 'action'],
        additionalProperties: false,
      },
      output: DONE,
      run: async (ctx, i) => {
        await own(ctx.user.id, i.connectionId);
        await store.revokeWrite(i.connectionId, i.action, { userId: ctx.user.id });
        return {};
      },
    }),
    defineAction({
      name: 'list_agent_approvals',
      title: 'List what agents wait to run',
      description:
        'The changes agents asked to make that need your OK: what, for which connection, and the input with secret fields hidden. Oldest first.',
      effect: 'read',
      role: 'viewer',
      agent: false,
      http: { method: 'GET', path: '/api/agent-access/approvals' },
      input: NO_INPUT,
      output: {
        type: 'object',
        properties: { approvals: { type: 'array', items: APPROVAL } },
        required: ['approvals'],
        additionalProperties: false,
      },
      run: async (ctx) => {
        const titles = access.titles();
        return {
          approvals: (await store.listApprovals(ctx.user.id)).map((a) => ({
            id: a.id,
            connectionId: a.connectionId,
            connectionLabel: a.connectionLabel,
            action: a.action,
            title: titles.get(a.action) ?? a.action,
            summary: a.summary,
            createdAt: a.createdAt,
            expiresAt: a.expiresAt,
          })),
        };
      },
    }),
    defineAction({
      name: 'decide_agent_approval',
      title: 'Approve or deny an agent’s request',
      description:
        'Say yes or no to one change an agent asked to make. A yes lets that exact call run once, within 24 hours.',
      effect: 'write',
      role: 'viewer',
      agent: false,
      http: { method: 'POST', path: '/api/agent-access/approvals/:approvalId/decision' },
      input: {
        type: 'object',
        properties: { approvalId: ID, decision: { type: 'string', enum: ['approve', 'deny'] } },
        required: ['approvalId', 'decision'],
        additionalProperties: false,
      },
      output: DONE,
      run: async (ctx, i) => {
        await whenOn();
        // the caller's own connections only; not theirs, already decided or lapsed are all "not found"
        const done = await store.decideApproval(i.approvalId, i.decision === 'approve', {
          userId: ctx.user.id,
        });
        if (!done) {
          throw new ServiceError(
            'not_found',
            'approval_not_found',
            'This request is not waiting for you any more.',
          );
        }
        return {};
      },
    }),
    defineAction({
      name: 'list_agent_audit',
      title: 'List recent agent activity',
      description: 'The last 50 things agents did as you, newest first.',
      effect: 'read',
      role: 'viewer',
      agent: false,
      http: { method: 'GET', path: '/api/agent-access/audit' },
      input: NO_INPUT,
      output: {
        type: 'object',
        properties: { entries: { type: 'array', items: AUDIT_ENTRY } },
        required: ['entries'],
        additionalProperties: false,
      },
      run: async (ctx) => ({
        // the stored input is left out: the page shows what was done and how it went
        entries: (await store.recentAudit(ctx.user.id, 50)).map((e) => ({
          id: e.id,
          connectionId: e.connectionId,
          action: e.action,
          // the store keeps both as text: a value the schema does not list reads as the safest one
          effect: effectOf(e.effect),
          outcome: outcomeOf(e.outcome),
          code: e.code,
          at: e.at,
        })),
      }),
    }),
  ];
}

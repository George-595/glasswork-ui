import { dateTime } from '@glassyard/server/schema';
import type { AccountService } from '../account.ts';
import type { FilesService } from '../files.ts';
import { type Action, defineAction } from './define.ts';

/* The signed-in person's own account. Every action is about the caller only: there is no user
   id in any input, only a session id, which the service matches against the caller's own
   sessions. Sessions and the password are sensitive: an agent never runs them, whatever it has
   been granted. The avatar upload is `set_avatar` (services/actions/files.ts). */
const NO_INPUT = { type: 'object', properties: {}, additionalProperties: false } as const;

/* What each action returns (docs/CONTRACT.md): the schema the OpenAPI document, the typed client
   and the MCP `outputSchema` are written from. `shared/api.ts` keeps the page's own names for the
   same shapes. */
const PROFILE = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    email: { type: 'string' },
    role: { type: 'string', enum: ['admin', 'editor', 'viewer'] },
    avatarUrl: {
      anyOf: [{ type: 'string' }, { type: 'null' }],
      description: '`/api/files/<id>` while there is a picture, null without one',
    },
  },
  required: ['id', 'name', 'email', 'role', 'avatarUrl'],
  additionalProperties: false,
} as const;
const PROFILE_OUTPUT = {
  type: 'object',
  properties: { account: PROFILE },
  required: ['account'],
  additionalProperties: false,
} as const;
/** For an action that has nothing to return but its success. */
const DONE = { type: 'object', properties: {}, additionalProperties: false } as const;
const SESSION = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    userAgent: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    ip: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    createdAt: dateTime(),
    lastSeenAt: dateTime(),
    current: { type: 'boolean', description: 'the session this request was made with' },
  },
  required: ['id', 'userAgent', 'ip', 'createdAt', 'lastSeenAt', 'current'],
  additionalProperties: false,
} as const;

export function accountActions(deps: { account: AccountService; files: FilesService }): Action[] {
  const { account, files } = deps;
  return [
    defineAction({
      name: 'get_account',
      title: 'Read the account',
      description: 'The person’s own profile: name, email, role and avatar.',
      effect: 'read',
      role: 'viewer',
      http: { method: 'GET', path: '/api/account' },
      input: NO_INPUT,
      output: PROFILE_OUTPUT,
      run: async (ctx) => ({ account: await account.get(ctx.user) }),
    }),
    defineAction({
      name: 'update_profile',
      title: 'Change the profile name',
      description: 'Change the name on the person’s own account.',
      effect: 'write',
      role: 'viewer',
      idempotent: true,
      http: { method: 'PATCH', path: '/api/account', bodyLimitBytes: 2048 },
      input: {
        type: 'object',
        properties: { name: { type: 'string', maxLength: 400 } },
        required: ['name'],
        additionalProperties: false,
      },
      output: PROFILE_OUTPUT,
      run: async (ctx, i) => ({ account: await account.updateProfile(ctx.user, i.name, ctx.ip) }),
    }),
    defineAction({
      name: 'change_password',
      title: 'Change the password',
      description: 'Change the person’s own password. Signs out every other session.',
      effect: 'write',
      role: 'viewer',
      sensitive: true,
      redact: ['currentPassword', 'newPassword'],
      http: { method: 'POST', path: '/api/account/password', bodyLimitBytes: 8192 },
      input: {
        type: 'object',
        properties: {
          currentPassword: { type: 'string', maxLength: 1024 },
          newPassword: { type: 'string', maxLength: 1024 },
        },
        required: ['currentPassword', 'newPassword'],
        additionalProperties: false,
      },
      output: DONE,
      run: async (ctx, i) => {
        await account.changePassword(
          ctx.user,
          ctx.sessionToken,
          { currentPassword: i.currentPassword, newPassword: i.newPassword },
          ctx.ip,
        );
        return {};
      },
    }),
    defineAction({
      name: 'list_sessions',
      title: 'List signed-in sessions',
      description: 'Where the person is signed in: browser, address, when, and which is this one.',
      effect: 'read',
      role: 'viewer',
      sensitive: true,
      http: { method: 'GET', path: '/api/account/sessions' },
      input: NO_INPUT,
      output: {
        type: 'object',
        properties: { sessions: { type: 'array', items: SESSION } },
        required: ['sessions'],
        additionalProperties: false,
      },
      run: async (ctx) => ({ sessions: await account.listSessions(ctx.user, ctx.sessionToken) }),
    }),
    defineAction({
      name: 'revoke_other_sessions',
      title: 'Sign out everywhere else',
      description: 'End every session of the person except the one making this request.',
      effect: 'write',
      role: 'viewer',
      confirm: true,
      destructive: true,
      sensitive: true,
      http: { method: 'POST', path: '/api/account/sessions/revoke-others' },
      input: NO_INPUT,
      output: {
        type: 'object',
        properties: { revoked: { type: 'integer', description: 'how many sessions were ended' } },
        required: ['revoked'],
        additionalProperties: false,
      },
      run: async (ctx) => ({
        revoked: await account.revokeOthers(ctx.user, ctx.sessionToken, ctx.ip),
      }),
    }),
    defineAction({
      name: 'revoke_session',
      title: 'Sign out one session',
      description: 'End one of the person’s own sessions, by id.',
      effect: 'write',
      role: 'viewer',
      confirm: true,
      destructive: true,
      sensitive: true,
      http: { method: 'DELETE', path: '/api/account/sessions/:id' },
      input: {
        type: 'object',
        properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
        required: ['id'],
        additionalProperties: false,
      },
      output: DONE,
      run: async (ctx, i) => {
        await account.revokeSession(ctx.user, i.id, ctx.ip);
        return {};
      },
    }),
    defineAction({
      name: 'remove_avatar',
      title: 'Remove the avatar',
      description: 'Remove the person’s profile picture.',
      effect: 'write',
      role: 'viewer',
      confirm: true,
      destructive: true,
      idempotent: true,
      http: { method: 'DELETE', path: '/api/account/avatar' },
      input: NO_INPUT,
      output: {
        type: 'object',
        properties: { avatarUrl: { type: 'null' } },
        required: ['avatarUrl'],
        additionalProperties: false,
      },
      run: async (ctx) => {
        await files.removeAvatar(ctx.user, ctx.ip);
        return { avatarUrl: null };
      },
    }),
  ];
}

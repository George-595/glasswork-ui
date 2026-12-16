import type { AccountService } from '../account.ts';
import type { FilesService } from '../files.ts';
import { type Action, defineAction } from './define.ts';

/* The signed-in person's own account. Every action is about the caller only: there is no user
   id in any input, only a session id, which the service matches against the caller's own
   sessions. Sessions and the password are sensitive: an agent never runs them, whatever it has
   been granted. The avatar upload stays a route (a binary body, routes/account.ts). */
const NO_INPUT = { type: 'object', properties: {}, additionalProperties: false } as const;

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
      run: async (ctx) => {
        await files.removeAvatar(ctx.user, ctx.ip);
        return { avatarUrl: null };
      },
    }),
  ];
}

import { dateTime } from '@apps/server/schema';
import type { DataService } from '../data.ts';
import { type Action, defineAction } from './define.ts';

/* The rest of user management; list, invite and change are in catalog.ts, where the assistant
   uses them too. Invites carry a sign-in link, so an agent never resends one. */
const USER = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    email: { type: 'string' },
    role: { type: 'string', enum: ['admin', 'editor', 'viewer'] },
    status: { type: 'string', enum: ['active', 'invited', 'suspended'] },
    team: { type: 'string' },
    createdAt: dateTime(),
    lastActiveAt: dateTime(),
    avatarUrl: {
      anyOf: [{ type: 'string' }, { type: 'null' }],
      description: '`/api/files/<id>` while the user has a picture, null without one',
    },
  },
  required: ['id', 'name', 'email', 'role', 'status', 'team', 'createdAt', 'lastActiveAt'],
  additionalProperties: false,
} as const;

export function userActions(deps: { data: DataService }): Action[] {
  const { data } = deps;
  return [
    defineAction({
      name: 'resend_invite',
      title: 'Resend an invitation',
      description: 'Email a pending user a fresh invitation link (id from list_users).',
      effect: 'write',
      role: 'admin',
      confirm: true,
      sensitive: true,
      http: { method: 'POST', path: '/api/users/:userId/resend-invite' },
      input: {
        type: 'object',
        properties: { userId: { type: 'string', minLength: 1, maxLength: 64 } },
        required: ['userId'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: { user: USER },
        required: ['user'],
        additionalProperties: false,
      },
      run: async (ctx, i) => ({ user: await data.resendInvite(i.userId, ctx.user, ctx.ip) }),
      describe: (i) => ({
        title: 'Resend an invitation',
        details: [{ term: 'User', detail: i.userId }],
      }),
    }),
  ];
}

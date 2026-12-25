import { dateTime } from '@glassyard/server/schema';
import type { NotificationsService } from '../notifications.ts';
import { type Action, defineAction } from './define.ts';

/* What each action returns, as the schema the OpenAPI document, the typed client and the MCP
   `outputSchema` are written from (docs/CONTRACT.md). `shared/api.ts` keeps the page's own
   names for the same shapes until the pages move to the generated types. */
const NOTIFICATION = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    kind: { type: 'string', enum: ['account', 'security', 'team', 'system'] },
    title: { type: 'string' },
    body: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    link: {
      anyOf: [{ type: 'string' }, { type: 'null' }],
      description: 'an in-app path such as /admin/users',
    },
    createdAt: dateTime(),
    readAt: { anyOf: [dateTime(), { type: 'null' }], description: 'null while unread' },
  },
  required: ['id', 'kind', 'title', 'body', 'link', 'createdAt', 'readAt'],
  additionalProperties: false,
} as const;

const PREFERENCES = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['account', 'security', 'team', 'system'] },
      label: { type: 'string' },
      description: { type: 'string' },
      inApp: { type: 'boolean' },
      email: { type: 'boolean' },
      inAppLocked: { type: 'boolean', description: 'true when in-app cannot be turned off' },
    },
    required: ['kind', 'label', 'description', 'inApp', 'email', 'inAppLocked'],
    additionalProperties: false,
  },
} as const;

const PREFERENCES_OUTPUT = {
  type: 'object',
  properties: { preferences: PREFERENCES },
  required: ['preferences'],
  additionalProperties: false,
} as const;

/* The notification inbox, its preferences and the admin test and broadcast: the page's routes
   (routes/notifications used to hold them) as actions. Each acts on the caller only; there is no
   user id in any input, and another person's notification id is a 404 from the service. */
export function notificationActions(deps: { notifications: NotificationsService }): Action[] {
  const n = deps.notifications;
  return [
    defineAction({
      name: 'list_notifications',
      title: 'List notifications',
      description:
        'The person’s notifications, newest first, one page at a time. Pass nextCursor back as cursor for the next page. limit is 1 to 50.',
      effect: 'read',
      role: 'viewer',
      http: { method: 'GET', path: '/api/notifications' },
      input: {
        type: 'object',
        properties: {
          cursor: { type: 'string', maxLength: 300 },
          unread: { type: 'boolean', description: 'only the unread ones' },
          limit: { type: 'integer' },
        },
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: {
          notifications: { type: 'array', items: NOTIFICATION },
          nextCursor: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        },
        required: ['notifications', 'nextCursor'],
        additionalProperties: false,
      },
      run: (ctx, i) =>
        n.list(ctx.user.id, {
          ...(i.cursor ? { cursor: i.cursor } : {}),
          ...(i.unread ? { unreadOnly: true } : {}),
          ...(i.limit !== undefined ? { limit: i.limit } : {}),
        }),
      summary: (r) => `${r.notifications.length} notifications`,
    }),
    defineAction({
      name: 'get_unread_count',
      title: 'Count unread notifications',
      description: 'How many notifications the person has not read.',
      effect: 'read',
      role: 'viewer',
      http: { method: 'GET', path: '/api/notifications/unread-count' },
      input: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        type: 'object',
        properties: { unreadCount: { type: 'integer' } },
        required: ['unreadCount'],
        additionalProperties: false,
      },
      run: async (ctx) => ({ unreadCount: await n.unreadCount(ctx.user.id) }),
      summary: (r) => `${r.unreadCount} unread`,
    }),
    defineAction({
      name: 'mark_all_notifications_read',
      title: 'Mark all notifications read',
      description: 'Mark every notification the person has as read.',
      effect: 'write',
      role: 'viewer',
      idempotent: true,
      http: { method: 'POST', path: '/api/notifications/read-all' },
      input: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        type: 'object',
        properties: {
          marked: { type: 'integer', description: 'how many were unread' },
          unreadCount: { type: 'integer' },
        },
        required: ['marked', 'unreadCount'],
        additionalProperties: false,
      },
      run: (ctx) => n.markAllRead(ctx.user.id),
      summary: (r) => `${r.marked} marked read`,
    }),
    defineAction({
      name: 'mark_notification_read',
      title: 'Mark a notification read',
      description: 'Mark one of the person’s notifications as read, by id.',
      effect: 'write',
      role: 'viewer',
      idempotent: true,
      http: { method: 'POST', path: '/api/notifications/:id/read' },
      input: {
        type: 'object',
        properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
        required: ['id'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: { unreadCount: { type: 'integer' } },
        required: ['unreadCount'],
        additionalProperties: false,
      },
      run: (ctx, i) => n.markRead(ctx.user.id, i.id),
      summary: () => 'Marked read',
    }),
    defineAction({
      name: 'get_notification_preferences',
      title: 'Read notification preferences',
      description: 'For each kind of notification, whether it shows in the app and is emailed.',
      effect: 'read',
      role: 'viewer',
      http: { method: 'GET', path: '/api/notifications/preferences' },
      input: { type: 'object', properties: {}, additionalProperties: false },
      output: PREFERENCES_OUTPUT,
      run: async (ctx) => ({ preferences: await n.preferences(ctx.user.id) }),
    }),
    defineAction({
      name: 'update_notification_preferences',
      title: 'Change notification preferences',
      description:
        'Change, for the kinds given, whether a notification shows in the app (inApp) and is emailed (email). The others keep their value. Security notices cannot be turned off in the app.',
      effect: 'write',
      role: 'viewer',
      idempotent: true,
      http: { method: 'PUT', path: '/api/notifications/preferences', bodyLimitBytes: 4096 },
      input: {
        type: 'object',
        properties: {
          preferences: {
            type: 'array',
            description:
              'One entry per kind to change: { kind, inApp: true|false, email: true|false }. The service checks each entry.',
            items: { type: 'object' },
          },
        },
        required: ['preferences'],
        additionalProperties: false,
      },
      output: PREFERENCES_OUTPUT,
      run: async (ctx, i) => ({
        preferences: await n.updatePreferences(ctx.user.id, i.preferences),
      }),
    }),
    defineAction({
      name: 'send_test_notification',
      title: 'Send a test notification',
      description: 'An admin’s test: a notification to themself, to prove the network works.',
      effect: 'write',
      role: 'admin',
      http: { method: 'POST', path: '/api/admin/notifications/test' },
      input: { type: 'object', properties: {}, additionalProperties: false },
      output: { type: 'object', properties: {}, additionalProperties: false },
      run: async (ctx) => {
        await n.sendTest(ctx.user);
        return {};
      },
      summary: () => 'Test sent',
    }),
    defineAction({
      name: 'broadcast_notification',
      title: 'Broadcast a notification',
      description: 'Send a system notification to every active user. Audited.',
      effect: 'write',
      role: 'admin',
      confirm: true,
      sensitive: true,
      http: { method: 'POST', path: '/api/admin/notifications/broadcast', bodyLimitBytes: 4096 },
      input: {
        type: 'object',
        properties: {
          title: { type: 'string', maxLength: 500 },
          body: { type: 'string', maxLength: 5000 },
        },
        required: ['title'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: { recipients: { type: 'integer' } },
        required: ['recipients'],
        additionalProperties: false,
      },
      run: async (ctx, i) => ({
        recipients: await n.broadcast(
          ctx.user,
          { title: i.title, ...(i.body !== undefined ? { body: i.body } : {}) },
          ctx.ip,
        ),
      }),
      summary: (r) => `Sent to ${r.recipients}`,
      describe: (i) => ({
        title: 'Broadcast a notification',
        details: [{ term: 'Title', detail: i.title }],
      }),
    }),
  ];
}

import { dateTime } from '@glassyard/server/schema';
import type { JobsService } from '../jobs.ts';
import type { OutboxService } from '../outbox.ts';
import type { SettingsService } from '../settings.ts';
import { type Action, defineAction } from './define.ts';
import { SETTINGS } from './shapes.ts';

/* The platform pages: server-side settings, the admin Mail page (the outbox) and the admin Jobs
   page (the queue). The rules (ranges, audit, who sees what) are in services/{settings,outbox,
   jobs}.ts; the schemas here only say the types, so the services' own error codes stay the
   contract. */
const NO_INPUT = { type: 'object', properties: {}, additionalProperties: false } as const;
const PAGING = {
  page: { type: 'integer', description: 'from 1' },
  pageSize: { type: 'integer', description: '1 to 100, default 25' },
} as const;

/* What each action returns (docs/CONTRACT.md). */
const SETTINGS_OUTPUT = {
  type: 'object',
  properties: { settings: SETTINGS },
  required: ['settings'],
  additionalProperties: false,
} as const;
const nullable = <const S extends { readonly type: 'string' }>(s: S) =>
  ({ anyOf: [s, { type: 'null' }] }) as const;
const EMAIL = {
  id: { type: 'string' },
  to: { type: 'string' },
  subject: { type: 'string' },
  template: { type: 'string' },
  status: { type: 'string', enum: ['queued', 'sent', 'failed'] },
  provider: { type: 'string', description: 'the transport configured when it was queued' },
  createdAt: dateTime(),
  sentAt: { anyOf: [dateTime(), { type: 'null' }] },
} as const;
const EMAIL_REQUIRED = [
  'id',
  'to',
  'subject',
  'template',
  'status',
  'provider',
  'createdAt',
  'sentAt',
] as const;
const JOB_STATUS = {
  type: 'string',
  enum: ['queued', 'running', 'succeeded', 'failed', 'dead'],
} as const;
const JOB = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    kind: { type: 'string' },
    status: JOB_STATUS,
    attempts: { type: 'integer' },
    maxAttempts: { type: 'integer' },
    runAt: dateTime(),
    lastError: { ...nullable({ type: 'string' }), description: 'the last failed attempt’s text' },
    dedupeKey: nullable({ type: 'string' }),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  },
  required: [
    'id',
    'kind',
    'status',
    'attempts',
    'maxAttempts',
    'runAt',
    'lastError',
    'dedupeKey',
    'createdAt',
    'updatedAt',
  ],
  additionalProperties: false,
} as const;
const PAGE_FIELDS = {
  total: { type: 'integer', description: 'rows matching the filter' },
  page: { type: 'integer' },
  pageSize: { type: 'integer' },
} as const;

export function platformActions(deps: {
  settings: SettingsService;
  outbox: OutboxService;
  jobs: JobsService;
}): Action[] {
  const { settings, outbox, jobs } = deps;
  return [
    defineAction({
      name: 'get_settings',
      title: 'Read the settings',
      description: 'The app’s settings this person may see (admins see them all).',
      effect: 'read',
      role: 'viewer',
      http: { method: 'GET', path: '/api/settings' },
      input: NO_INPUT,
      output: SETTINGS_OUTPUT,
      run: async (ctx) => ({ settings: await settings.forViewer(ctx.user.role) }),
    }),
    defineAction({
      name: 'update_settings',
      title: 'Change the settings',
      description:
        'Change app settings: give each setting key and its new value. All or nothing, audited, and every signed-in page is told.',
      effect: 'write',
      role: 'admin',
      confirm: true,
      sensitive: true,
      idempotent: true,
      http: { method: 'PUT', path: '/api/settings', bodyLimitBytes: 4096 },
      input: { type: 'object', description: 'setting key to new value' },
      output: SETTINGS_OUTPUT,
      run: async (ctx, i) => ({ settings: await settings.update(i, ctx.user, ctx.ip) }),
      describe: (i) => ({
        title: 'Change the settings',
        details: Object.keys(i).map((key) => ({ term: key, detail: 'changes' })),
      }),
    }),
    defineAction({
      name: 'list_emails',
      title: 'List the outbox',
      description: 'The emails the app has sent or queued, newest first, a page at a time.',
      effect: 'read',
      role: 'admin',
      http: { method: 'GET', path: '/api/admin/emails' },
      input: { type: 'object', properties: PAGING, additionalProperties: false },
      output: {
        type: 'object',
        properties: {
          emails: {
            type: 'array',
            items: {
              type: 'object',
              properties: EMAIL,
              required: EMAIL_REQUIRED,
              additionalProperties: false,
            },
          },
          ...PAGE_FIELDS,
        },
        required: ['emails', 'total', 'page', 'pageSize'],
        additionalProperties: false,
      },
      run: (_ctx, i) =>
        outbox.list({
          ...(i.page !== undefined ? { page: i.page } : {}),
          ...(i.pageSize !== undefined ? { pageSize: i.pageSize } : {}),
        }),
      summary: (r) => `${r.emails.length} of ${r.total} emails`,
    }),
    defineAction({
      name: 'get_email',
      title: 'Open an email',
      description: 'One email from the outbox, with its text and delivery state.',
      effect: 'read',
      role: 'admin',
      // the body can carry a sign-in or reset link: the person reads it in the app
      sensitive: true,
      http: { method: 'GET', path: '/api/admin/emails/:id' },
      input: {
        type: 'object',
        properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
        required: ['id'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: {
          email: {
            type: 'object',
            properties: {
              ...EMAIL,
              bodyText: { type: 'string', description: 'plain text, links included' },
              providerMessageId: nullable({ type: 'string' }),
              error: { ...nullable({ type: 'string' }), description: 'why it failed' },
              devLinkAvailable: {
                type: 'boolean',
                const: true,
                description: 'only in a local development process',
              },
            },
            required: [...EMAIL_REQUIRED, 'bodyText', 'providerMessageId', 'error'],
            additionalProperties: false,
          },
        },
        required: ['email'],
        additionalProperties: false,
      },
      run: async (_ctx, i) => ({ email: await outbox.get(i.id) }),
    }),
    defineAction({
      name: 'list_jobs',
      title: 'List background jobs',
      description:
        'The job queue, newest first, with the count in each state. status: queued, running, succeeded, failed or dead.',
      effect: 'read',
      role: 'admin',
      http: { method: 'GET', path: '/api/admin/jobs' },
      input: {
        type: 'object',
        properties: { status: { type: 'string', maxLength: 20 }, ...PAGING },
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: {
          jobs: { type: 'array', items: JOB },
          ...PAGE_FIELDS,
          counts: {
            type: 'object',
            description: 'every status’s total, whatever the filter',
            properties: {
              queued: { type: 'integer' },
              running: { type: 'integer' },
              succeeded: { type: 'integer' },
              failed: { type: 'integer' },
              dead: { type: 'integer' },
            },
            required: ['queued', 'running', 'succeeded', 'failed', 'dead'],
            additionalProperties: false,
          },
        },
        required: ['jobs', 'total', 'page', 'pageSize', 'counts'],
        additionalProperties: false,
      },
      run: (_ctx, i) =>
        jobs.list({
          ...(i.status ? { status: i.status } : {}),
          ...(i.page !== undefined ? { page: i.page } : {}),
          ...(i.pageSize !== undefined ? { pageSize: i.pageSize } : {}),
        }),
      summary: (r) => `${r.jobs.length} of ${r.total} jobs`,
    }),
    defineAction({
      name: 'retry_job',
      title: 'Retry a job',
      description:
        'Put a failed or dead job back in the queue for a fresh set of attempts. Audited.',
      effect: 'write',
      role: 'admin',
      confirm: true,
      http: { method: 'POST', path: '/api/admin/jobs/:id/retry' },
      input: {
        type: 'object',
        properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
        required: ['id'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: { job: JOB },
        required: ['job'],
        additionalProperties: false,
      },
      run: async (ctx, i) => ({ job: await jobs.retry(i.id, ctx.user, ctx.ip) }),
      describe: (i) => ({ title: 'Retry a job', details: [{ term: 'Job', detail: i.id }] }),
    }),
  ];
}

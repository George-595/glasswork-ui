import type { JobsService } from '../jobs.ts';
import type { OutboxService } from '../outbox.ts';
import type { SettingsService } from '../settings.ts';
import { type Action, defineAction } from './define.ts';

/* The platform pages: server-side settings, the admin Mail page (the outbox) and the admin Jobs
   page (the queue). The rules (ranges, audit, who sees what) are in services/{settings,outbox,
   jobs}.ts; the schemas here only say the types, so the services' own error codes stay the
   contract. */
const NO_INPUT = { type: 'object', properties: {}, additionalProperties: false } as const;
const PAGING = {
  page: { type: 'integer', description: 'from 1' },
  pageSize: { type: 'integer', description: '1 to 100, default 25' },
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
      run: async (ctx, i) => ({ job: await jobs.retry(i.id, ctx.user, ctx.ip) }),
      describe: (i) => ({ title: 'Retry a job', details: [{ term: 'Job', detail: i.id }] }),
    }),
  ];
}

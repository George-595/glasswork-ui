import type { DbClient, DbExecutor } from '@apps/server/db';
import type { MailTransport } from '@apps/server/mail';
import {
  createOutbox as createPackageOutbox,
  type EmailMessage,
  MASKED_TOKEN,
  maskTokenLinks,
  type Outbox,
  OutboxError,
  SEND_EMAIL_KIND,
} from '@apps/server/outbox';
import type { EmailDetail, EmailsResponse } from '../../shared/api.ts';
import { ServiceError } from './errors.ts';
import { type JobsService, PermanentJobError } from './jobs.ts';
import { emailPalette } from './mail-templates.ts';

export type { EmailTemplate } from './mail-templates.ts';
export type { EmailMessage, Outbox };
export { MASKED_TOKEN, maskTokenLinks, SEND_EMAIL_KIND };

/* The mail outbox, the only way the app sends email. The queue, the send job, the masking of
   development bodies and the dev links live in @apps/server/outbox (read its header); this file
   passes the app's job service, its error class and its colours in, and keeps the service-error
   mapping of the admin Mail page. */

export interface OutboxDeps {
  jobs: JobsService;
  transport: MailTransport;
  /** The From header, e.g. "Base app <no-reply@example.com>". */
  from: string;
  /** APP_BASE_URL, for links in emails. */
  appBaseUrl: string;
  devMailLinks?: boolean;
  /** The workspace name for the email header; settings.workspaceName. Takes the open transaction. */
  workspaceName: (tx?: DbExecutor) => Promise<string>;
  now?: () => Date;
}

const asServiceError = (err: unknown): unknown =>
  err instanceof OutboxError ? new ServiceError(err.kind, err.code, err.message, err.field) : err;

export function createOutbox(db: DbClient, deps: OutboxDeps) {
  const inner = createPackageOutbox(db, {
    ...deps,
    PermanentJobError,
    palette: emailPalette(),
  });
  return {
    ...inner,
    async list(
      query: { page?: number; pageSize?: number } = {},
    ): Promise<Omit<EmailsResponse, 'ok'>> {
      try {
        return await inner.list(query);
      } catch (err) {
        throw asServiceError(err);
      }
    },
    async get(id: string): Promise<EmailDetail> {
      try {
        return await inner.get(id);
      } catch (err) {
        throw asServiceError(err);
      }
    },
  };
}
export type OutboxService = ReturnType<typeof createOutbox>;

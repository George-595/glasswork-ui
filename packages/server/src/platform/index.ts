import type { DbExecutor } from '../db/types.ts';
import { appSettingsRepository } from './app-settings.ts';
import { auditRepository } from './audit.ts';
import { authTokensRepository } from './auth-tokens.ts';
import { jobsRepository } from './jobs.ts';
import { notificationsRepository } from './notifications.ts';
import { outboundEmailsRepository } from './outbound-emails.ts';
import { sessionsRepository } from './sessions.ts';
import { usersRepository } from './users.ts';

export {
  type AppSettingsRepository,
  appSettingsRepository,
  type SettingRecord,
} from './app-settings.ts';
export { type AuditInsert, type AuditRepository, auditRepository } from './audit.ts';
export {
  type AuthTokenRecord,
  type AuthTokensRepository,
  authTokensRepository,
  type TokenPurpose,
} from './auth-tokens.ts';
export {
  type JobRecord,
  type JobStatus,
  type JobsRepository,
  jobsRepository,
  type Lease,
  type NewJob,
} from './jobs.ts';
export {
  BASELINE_AUDIT_ACTIONS,
  BASELINE_PROVIDED_BY,
  EMAIL_STATUSES,
  FILE_PURPOSES,
  JOB_STATUSES,
  PLATFORM_AUDIT_ACTIONS,
  PLATFORM_MIGRATIONS,
  PLATFORM_ROLES,
  PLATFORM_TABLES,
  PLATFORM_USER_STATUSES,
  platformSet,
  TOKEN_PURPOSES,
} from './migrations.ts';
export {
  type NotificationRecord,
  type NotificationsRepository,
  notificationsRepository,
  type PreferenceRecord,
} from './notifications.ts';
export {
  type EmailStatus,
  type OutboundEmailRecord,
  type OutboundEmailsRepository,
  outboundEmailsRepository,
} from './outbound-emails.ts';
export { checkPlatformSchema, type PlatformSchemaReport } from './schema-check.ts';
export {
  type SessionRecord,
  type SessionsRepository,
  sessionsRepository,
} from './sessions.ts';
export * from './types.ts';
export { type UsersRepository, usersRepository } from './users.ts';

/** Every platform repository over one executor (the client, or a transaction's `tx`). */
export function createPlatformRepositories(db: DbExecutor) {
  return {
    users: usersRepository(db),
    sessions: sessionsRepository(db),
    authTokens: authTokensRepository(db),
    audit: auditRepository(db),
    jobs: jobsRepository(db),
    notifications: notificationsRepository(db),
    outboundEmails: outboundEmailsRepository(db),
    appSettings: appSettingsRepository(db),
  };
}
export type PlatformRepositories = ReturnType<typeof createPlatformRepositories>;

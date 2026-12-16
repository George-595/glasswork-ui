import { type Dialect, dialectFor } from '../db/dialect.ts';
import type { Migration, MigrationSet } from '../db/migration.ts';

/* The platform's tables: users, files, sessions, auth tokens, the audit log, notifications and
   their preferences, jobs, the mail outbox and settings. Every app built on the base app made
   these in its own `001_baseline` and `003_view_as`, so the statements below are those
   statements, character for character (whitespace aside): an existing database adopts this set
   without one table changing (`BASELINE_PROVIDED_BY`, docs/SERVER-PLATFORM.md section 3). On a
   fresh database the app's baseline runs first and these never do.

   Never edit a migration here once it has shipped, and never write one that rebuilds a table on
   SQLite (copy, drop, rename): that would drop the columns, foreign keys and indexes an app
   added. A platform migration adds a column or an index, or it is not written. The app's own
   later migrations may point at `users(id)` and add nullable columns and indexes of their own.

   The conventions are the template's (base-app/server/infra/db/SCHEMA.md): every constraint and
   index named pk_/fk_/uq_/ix_/ck_<table>..., uniqueness a named UNIQUE INDEX, every foreign key
   with an explicit ON DELETE and an index led by its column, no defaults on timestamps. The
   users -> files -> users cycle: users first without the avatar foreign key; SQLite declares it
   inline (it resolves the target lazily), Postgres and MySQL add it with ALTER TABLE. */

const list = (values: readonly string[]): string => values.map((v) => `'${v}'`).join(', ');

/** The role vocabulary of `users.role`. An app's registered role must equal it. */
export const PLATFORM_ROLES = ['admin', 'editor', 'viewer'] as const;
export const PLATFORM_USER_STATUSES = ['invited', 'active', 'suspended'] as const;
/** The audit actions of 001, frozen. A new action is a new platform migration. */
export const BASELINE_AUDIT_ACTIONS = [
  'login',
  'logout',
  'user.invite',
  'user.resend_invite',
  'user.accept_invite',
  'user.role',
  'user.suspend',
  'user.reactivate',
  'password.forgot',
  'password.reset',
  'password.change',
  'session.revoke',
  'profile.update',
  'settings.update',
  'job.retry',
  'notification.broadcast',
  'file.upload',
  'file.delete',
  'export',
] as const;
/** Every audit action the table accepts after `002_view_as`. */
export const PLATFORM_AUDIT_ACTIONS = [
  ...BASELINE_AUDIT_ACTIONS,
  'view_as.start',
  'view_as.end',
] as const;
export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'dead'] as const;
export const EMAIL_STATUSES = ['queued', 'sent', 'failed'] as const;
export const FILE_PURPOSES = ['avatar', 'attachment'] as const;
export const TOKEN_PURPOSES = ['invite', 'password_reset'] as const;

/** The tables the platform set makes (`001_platform`, and `rate_limit_hits` from `003_rate_limits`):
    what `checkPlatformSchema` looks for. */
export const PLATFORM_TABLES = [
  'users',
  'files',
  'sessions',
  'auth_tokens',
  'audit_events',
  'notifications',
  'notification_preferences',
  'jobs',
  'outbound_emails',
  'app_settings',
  'rate_limit_hits',
] as const;

function identity(d: Dialect): string[] {
  const usersAvatarFk = `CONSTRAINT fk_users_avatar_file_id FOREIGN KEY (avatar_file_id)
        REFERENCES files (id) ON DELETE SET NULL`;
  return [
    `CREATE TABLE users (
      id ${d.id} NOT NULL,
      email VARCHAR(254) NOT NULL,
      name VARCHAR(200) NOT NULL,
      role VARCHAR(16) NOT NULL,
      status VARCHAR(16) NOT NULL,
      team VARCHAR(100) NOT NULL,
      password_hash VARCHAR(255),
      avatar_file_id ${d.id},
      last_active_at ${d.timestamp},
      created_at ${d.timestamp} NOT NULL,
      updated_at ${d.timestamp} NOT NULL,
      CONSTRAINT pk_users PRIMARY KEY (id),
      CONSTRAINT ck_users_role CHECK (role IN (${list(PLATFORM_ROLES)})),
      CONSTRAINT ck_users_status CHECK (status IN (${list(PLATFORM_USER_STATUSES)})),
      CONSTRAINT ck_users_email_lower CHECK (${d.isLowerCase('email')})${
        d.driver === 'sqlite' ? `,\n      ${usersAvatarFk}` : ''
      }
    )`,
    'CREATE UNIQUE INDEX uq_users_email ON users (email)',
    'CREATE INDEX ix_users_avatar_file_id ON users (avatar_file_id)',

    `CREATE TABLE files (
      id ${d.id} NOT NULL,
      owner_user_id ${d.id},
      purpose VARCHAR(16) NOT NULL,
      original_name VARCHAR(255) NOT NULL,
      content_type VARCHAR(127) NOT NULL,
      size_bytes ${d.bigint} NOT NULL,
      sha256 CHAR(64) NOT NULL,
      storage_key VARCHAR(255) NOT NULL,
      created_at ${d.timestamp} NOT NULL,
      CONSTRAINT pk_files PRIMARY KEY (id),
      CONSTRAINT fk_files_owner_user_id FOREIGN KEY (owner_user_id)
        REFERENCES users (id) ON DELETE SET NULL,
      CONSTRAINT ck_files_purpose CHECK (purpose IN (${list(FILE_PURPOSES)})),
      CONSTRAINT ck_files_size_bytes CHECK (size_bytes >= 0)
    )`,
    'CREATE UNIQUE INDEX uq_files_storage_key ON files (storage_key)',
    'CREATE INDEX ix_files_owner_user_id ON files (owner_user_id)',
    ...(d.driver === 'sqlite' ? [] : [`ALTER TABLE users ADD ${usersAvatarFk}`]),

    `CREATE TABLE sessions (
      id ${d.id} NOT NULL,
      token_hash CHAR(64) NOT NULL,
      user_id ${d.id} NOT NULL,
      user_agent VARCHAR(300),
      ip VARCHAR(45),
      created_at ${d.timestamp} NOT NULL,
      last_seen_at ${d.timestamp} NOT NULL,
      expires_at ${d.timestamp} NOT NULL,
      revoked_at ${d.timestamp},
      CONSTRAINT pk_sessions PRIMARY KEY (id),
      CONSTRAINT fk_sessions_user_id FOREIGN KEY (user_id)
        REFERENCES users (id) ON DELETE CASCADE
    )`,
    'CREATE UNIQUE INDEX uq_sessions_token_hash ON sessions (token_hash)',
    'CREATE INDEX ix_sessions_user_id ON sessions (user_id)',
    'CREATE INDEX ix_sessions_expires_at ON sessions (expires_at)',

    `CREATE TABLE auth_tokens (
      id ${d.id} NOT NULL,
      token_hash CHAR(64) NOT NULL,
      user_id ${d.id} NOT NULL,
      purpose VARCHAR(16) NOT NULL,
      created_at ${d.timestamp} NOT NULL,
      expires_at ${d.timestamp} NOT NULL,
      used_at ${d.timestamp},
      CONSTRAINT pk_auth_tokens PRIMARY KEY (id),
      CONSTRAINT fk_auth_tokens_user_id FOREIGN KEY (user_id)
        REFERENCES users (id) ON DELETE CASCADE,
      CONSTRAINT ck_auth_tokens_purpose CHECK (purpose IN (${list(TOKEN_PURPOSES)}))
    )`,
    'CREATE UNIQUE INDEX uq_auth_tokens_token_hash ON auth_tokens (token_hash)',
    'CREATE INDEX ix_auth_tokens_user_id_purpose ON auth_tokens (user_id, purpose)',

    `CREATE TABLE audit_events (
      id ${d.id} NOT NULL,
      occurred_at ${d.timestamp} NOT NULL,
      actor_user_id ${d.id},
      actor_label VARCHAR(200) NOT NULL,
      action VARCHAR(32) NOT NULL,
      target VARCHAR(254) NOT NULL,
      ip VARCHAR(45),
      outcome VARCHAR(16) NOT NULL,
      detail ${d.text},
      CONSTRAINT pk_audit_events PRIMARY KEY (id),
      CONSTRAINT fk_audit_events_actor_user_id FOREIGN KEY (actor_user_id)
        REFERENCES users (id) ON DELETE SET NULL,
      CONSTRAINT ck_audit_events_action CHECK (action IN (${list(BASELINE_AUDIT_ACTIONS)})),
      CONSTRAINT ck_audit_events_outcome CHECK (outcome IN ('success', 'failure'))
    )`,
    'CREATE INDEX ix_audit_events_occurred_at ON audit_events (occurred_at)',
    'CREATE INDEX ix_audit_events_actor_user_id ON audit_events (actor_user_id)',
  ];
}

function platform(d: Dialect): string[] {
  return [
    `CREATE TABLE notifications (
      id ${d.id} NOT NULL,
      user_id ${d.id} NOT NULL,
      kind VARCHAR(60) NOT NULL,
      title VARCHAR(200) NOT NULL,
      body ${d.text},
      link VARCHAR(500),
      created_at ${d.timestamp} NOT NULL,
      read_at ${d.timestamp},
      CONSTRAINT pk_notifications PRIMARY KEY (id),
      CONSTRAINT fk_notifications_user_id FOREIGN KEY (user_id)
        REFERENCES users (id) ON DELETE CASCADE
    )`,
    'CREATE INDEX ix_notifications_user_id_created_at ON notifications (user_id, created_at)',
    'CREATE INDEX ix_notifications_user_id_read_at ON notifications (user_id, read_at)',

    `CREATE TABLE notification_preferences (
      user_id ${d.id} NOT NULL,
      kind VARCHAR(60) NOT NULL,
      in_app ${d.flag} NOT NULL,
      email ${d.flag} NOT NULL,
      updated_at ${d.timestamp} NOT NULL,
      CONSTRAINT pk_notification_preferences PRIMARY KEY (user_id, kind),
      CONSTRAINT fk_notification_preferences_user_id FOREIGN KEY (user_id)
        REFERENCES users (id) ON DELETE CASCADE,
      CONSTRAINT ck_notification_preferences_in_app CHECK (in_app IN (0, 1)),
      CONSTRAINT ck_notification_preferences_email CHECK (email IN (0, 1))
    )`,

    `CREATE TABLE jobs (
      id ${d.id} NOT NULL,
      kind VARCHAR(100) NOT NULL,
      payload ${d.text} NOT NULL,
      status VARCHAR(16) NOT NULL,
      attempts INTEGER NOT NULL,
      max_attempts INTEGER NOT NULL,
      run_at ${d.timestamp} NOT NULL,
      locked_at ${d.timestamp},
      locked_by VARCHAR(100),
      last_error ${d.text},
      dedupe_key VARCHAR(200),
      created_at ${d.timestamp} NOT NULL,
      updated_at ${d.timestamp} NOT NULL,
      CONSTRAINT pk_jobs PRIMARY KEY (id),
      CONSTRAINT ck_jobs_status CHECK (status IN (${list(JOB_STATUSES)})),
      CONSTRAINT ck_jobs_attempts CHECK (attempts >= 0 AND max_attempts >= 1)
    )`,
    'CREATE UNIQUE INDEX uq_jobs_dedupe_key ON jobs (dedupe_key)',
    'CREATE INDEX ix_jobs_status_run_at ON jobs (status, run_at)',

    `CREATE TABLE outbound_emails (
      id ${d.id} NOT NULL,
      to_address VARCHAR(254) NOT NULL,
      subject VARCHAR(300) NOT NULL,
      template VARCHAR(100) NOT NULL,
      body_text ${d.text} NOT NULL,
      body_html ${d.text},
      status VARCHAR(16) NOT NULL,
      provider VARCHAR(50) NOT NULL,
      provider_message_id VARCHAR(200),
      error ${d.text},
      created_at ${d.timestamp} NOT NULL,
      sent_at ${d.timestamp},
      CONSTRAINT pk_outbound_emails PRIMARY KEY (id),
      CONSTRAINT ck_outbound_emails_status CHECK (status IN (${list(EMAIL_STATUSES)}))
    )`,
    'CREATE INDEX ix_outbound_emails_created_at ON outbound_emails (created_at)',

    // `setting_key`, not `key`: KEY is reserved in MySQL and would need quoting in every statement.
    `CREATE TABLE app_settings (
      setting_key VARCHAR(100) NOT NULL,
      value ${d.text} NOT NULL,
      updated_at ${d.timestamp} NOT NULL,
      updated_by_user_id ${d.id},
      CONSTRAINT pk_app_settings PRIMARY KEY (setting_key),
      CONSTRAINT fk_app_settings_updated_by_user_id FOREIGN KEY (updated_by_user_id)
        REFERENCES users (id) ON DELETE SET NULL
    )`,
    'CREATE INDEX ix_app_settings_updated_by_user_id ON app_settings (updated_by_user_id)',
  ];
}

export const migration001: Migration = {
  id: '001_platform',
  up: (driver) => {
    const d = dialectFor(driver);
    return [...identity(d), ...platform(d)];
  },
};

/* "View as" (T's 003_view_as, statements unchanged). `sessions.acting_role`: the role a session
   views as, null = the person's own; and the audit action list gains `view_as.start` and
   `view_as.end`. Postgres and MySQL swap the CHECK; SQLite cannot alter one, so it rebuilds
   audit_events (nothing references it) and re-creates its two indexes. */
const ACTING = `CHECK (acting_role IN ('editor', 'viewer'))`;
const ACTION_CHECK = `CHECK (action IN (${list(PLATFORM_AUDIT_ACTIONS)}))`;

export const migration002: Migration = {
  id: '002_view_as',
  up: (driver) => {
    const d = dialectFor(driver);
    if (driver === 'postgres') {
      return [
        'ALTER TABLE sessions ADD acting_role VARCHAR(16)',
        `ALTER TABLE sessions ADD CONSTRAINT ck_sessions_acting_role ${ACTING}`,
        'ALTER TABLE audit_events DROP CONSTRAINT ck_audit_events_action',
        `ALTER TABLE audit_events ADD CONSTRAINT ck_audit_events_action ${ACTION_CHECK}`,
      ];
    }
    if (driver === 'mysql') {
      return [
        'ALTER TABLE sessions ADD acting_role VARCHAR(16)',
        `ALTER TABLE sessions ADD CONSTRAINT ck_sessions_acting_role ${ACTING}`,
        'ALTER TABLE audit_events DROP CHECK ck_audit_events_action',
        `ALTER TABLE audit_events ADD CONSTRAINT ck_audit_events_action ${ACTION_CHECK}`,
      ];
    }
    const columns = `id, occurred_at, actor_user_id, actor_label, action, target, ip, outcome, detail`;
    return [
      `ALTER TABLE sessions ADD COLUMN acting_role VARCHAR(16) CONSTRAINT ck_sessions_acting_role ${ACTING}`,
      `CREATE TABLE audit_events_new (
      id ${d.id} NOT NULL,
      occurred_at ${d.timestamp} NOT NULL,
      actor_user_id ${d.id},
      actor_label VARCHAR(200) NOT NULL,
      action VARCHAR(32) NOT NULL,
      target VARCHAR(254) NOT NULL,
      ip VARCHAR(45),
      outcome VARCHAR(16) NOT NULL,
      detail ${d.text},
      CONSTRAINT pk_audit_events PRIMARY KEY (id),
      CONSTRAINT fk_audit_events_actor_user_id FOREIGN KEY (actor_user_id)
        REFERENCES users (id) ON DELETE SET NULL,
      CONSTRAINT ck_audit_events_action ${ACTION_CHECK},
      CONSTRAINT ck_audit_events_outcome CHECK (outcome IN ('success', 'failure'))
    )`,
      `INSERT INTO audit_events_new (${columns}) SELECT ${columns} FROM audit_events`,
      'DROP TABLE audit_events',
      'ALTER TABLE audit_events_new RENAME TO audit_events',
      'CREATE INDEX ix_audit_events_occurred_at ON audit_events (occurred_at)',
      'CREATE INDEX ix_audit_events_actor_user_id ON audit_events (actor_user_id)',
    ];
  },
};

/* The rate-limit hits (job J7): one row per counted attempt, `bucket` being
   `<limit name>.<hash of the key>` (never a raw email or address). Additive only: a table and its
   two indexes, no foreign key, nothing touched that exists. An app that already made a table of
   exactly this shape maps `'003_rate_limits'` to its own migration in `providedBy`. */
export const migration003: Migration = {
  id: '003_rate_limits',
  up: (driver) => {
    const d = dialectFor(driver);
    return [
      `CREATE TABLE rate_limit_hits (
      id ${d.id} NOT NULL,
      bucket VARCHAR(100) NOT NULL,
      created_at ${d.timestamp} NOT NULL,
      CONSTRAINT pk_rate_limit_hits PRIMARY KEY (id)
    )`,
      'CREATE INDEX ix_rate_limit_hits_bucket_created_at ON rate_limit_hits (bucket, created_at)',
      'CREATE INDEX ix_rate_limit_hits_created_at ON rate_limit_hits (created_at)',
    ];
  },
};

/** The platform's migrations, namespace `platform`. */
export const PLATFORM_MIGRATIONS: readonly Migration[] = [migration001, migration002, migration003];

/** Which of an app's own migrations already made each platform migration: the template's
    baseline made 001, its view-as migration made 002. The app passes it as `providedBy`. */
export const BASELINE_PROVIDED_BY: Readonly<Record<string, string>> = {
  '001_platform': '001_baseline',
  '002_view_as': '003_view_as',
};

/** The platform as a migration set, ready to list after the app's: `[app, platformSet(), server]`. */
export function platformSet(
  providedBy: Readonly<Record<string, string>> = BASELINE_PROVIDED_BY,
): MigrationSet {
  return { namespace: 'platform', migrations: PLATFORM_MIGRATIONS, providedBy };
}

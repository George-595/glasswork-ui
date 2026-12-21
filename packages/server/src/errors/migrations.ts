import { dialectFor } from '../db/dialect.ts';
import type { Migration } from '../db/migration.ts';
import type { DbDriver } from '../db/types.ts';

/* The error groups and the alert outbox. Run them as the `errors` namespace beside the app's own:

     migrate(db, [
       { namespace: 'app', migrations: APP },
       { namespace: 'errors', migrations: ERROR_MIGRATIONS },
     ]);

   No column holds an error message, an input or a person. `release_name`, not `release`: RELEASE
   is a MySQL keyword. Never edit an applied migration: add one. */

export const migration001: Migration = {
  id: '001_error_groups',
  up: (driver: DbDriver) => {
    const d = dialectFor(driver);
    return [
      `CREATE TABLE error_groups (
        fingerprint VARCHAR(32) NOT NULL,
        fingerprint_version INTEGER NOT NULL,
        source VARCHAR(16) NOT NULL,
        location VARCHAR(160) NOT NULL,
        error_type VARCHAR(120) NOT NULL,
        frames ${d.text} NOT NULL,
        status VARCHAR(16) NOT NULL,
        seen_count ${d.bigint} NOT NULL,
        window_count INTEGER NOT NULL,
        window_start_at ${d.timestamp} NOT NULL,
        first_seen_at ${d.timestamp} NOT NULL,
        last_seen_at ${d.timestamp} NOT NULL,
        status_changed_at ${d.timestamp} NOT NULL,
        updated_at ${d.timestamp} NOT NULL,
        last_alert_at ${d.timestamp},
        last_trace_id VARCHAR(32),
        last_span_id VARCHAR(16),
        last_request_id VARCHAR(64),
        first_release VARCHAR(64),
        last_release VARCHAR(64),
        sample ${d.text},
        CONSTRAINT pk_error_groups PRIMARY KEY (fingerprint),
        CONSTRAINT ck_error_groups_status CHECK (status IN ('open', 'resolved', 'muted')),
        CONSTRAINT ck_error_groups_source CHECK (source IN ('http', 'job', 'action', 'ssr', 'stream', 'process'))
      )`,
      'CREATE INDEX ix_error_groups_last_seen_at ON error_groups (last_seen_at)',
    ];
  },
};

/* Its own migration: MySQL DDL cannot roll back, so each migration holds the tables of one
   concern and a failure part way leaves a state a later one can mend. */
export const migration002: Migration = {
  id: '002_error_alerts',
  up: (driver: DbDriver) => {
    const d = dialectFor(driver);
    return [
      `CREATE TABLE error_alerts (
        id ${d.id} NOT NULL,
        fingerprint VARCHAR(32) NOT NULL,
        reason VARCHAR(16) NOT NULL,
        status VARCHAR(16) NOT NULL,
        due_at ${d.timestamp} NOT NULL,
        attempts INTEGER NOT NULL,
        created_at ${d.timestamp} NOT NULL,
        updated_at ${d.timestamp} NOT NULL,
        claimed_at ${d.timestamp},
        batch_id ${d.id},
        finished_at ${d.timestamp},
        release_name VARCHAR(64),
        CONSTRAINT pk_error_alerts PRIMARY KEY (id),
        CONSTRAINT fk_error_alerts_fingerprint FOREIGN KEY (fingerprint) REFERENCES error_groups (fingerprint) ON DELETE CASCADE,
        CONSTRAINT ck_error_alerts_reason CHECK (reason IN ('new', 'regressed', 'rising')),
        CONSTRAINT ck_error_alerts_status CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'in_app'))
      )`,
      'CREATE INDEX ix_error_alerts_status_due_at ON error_alerts (status, due_at)',
      'CREATE INDEX ix_error_alerts_fingerprint ON error_alerts (fingerprint)',
      'CREATE INDEX ix_error_alerts_batch_id ON error_alerts (batch_id)',
    ];
  },
};

export const ERROR_MIGRATIONS: readonly Migration[] = [migration001, migration002];

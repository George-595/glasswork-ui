import { dialectFor } from '../db/dialect.ts';
import type { Migration } from '../db/migration.ts';
import type { DbDriver } from '../db/types.ts';

/* The package's own tables for agent access (docs/AGENT-ACCESS.md, section 4). Run them as the
   `server` namespace beside the app's own:

     migrate(db, [
       { namespace: 'app', migrations: APP },
       { namespace: 'server', migrations: SERVER_MIGRATIONS },
     ]);

   There is no foreign key to `users`: the package cannot know the app's table. The app deletes a
   person's connections when it deletes the person (`store.forgetUser(userId)`). Rows that belong
   to a connection (grants, tokens, codes) do reference it, and go with it.

   Codes and tokens are stored only as SHA-256 hex. Never edit an applied migration: add one. */

export const migration001: Migration = {
  id: '001_agent_access',
  up: (driver: DbDriver) => {
    const d = dialectFor(driver);
    return [
      /* Client ID Metadata Documents fetched, and the cache of them (24 h). */
      `CREATE TABLE agent_clients (
        client_id VARCHAR(512) NOT NULL,
        client_name VARCHAR(120) NOT NULL,
        redirect_uris ${d.text} NOT NULL,
        fetched_at ${d.timestamp} NOT NULL,
        expires_at ${d.timestamp} NOT NULL,
        CONSTRAINT pk_agent_clients PRIMARY KEY (client_id)
      )`,

      /* The 10-minute authorization request, bound to the first signed-in person who reads it. */
      `CREATE TABLE agent_auth_requests (
        id ${d.id} NOT NULL,
        user_id ${d.id},
        client_id VARCHAR(512) NOT NULL,
        client_name VARCHAR(120) NOT NULL,
        redirect_uri VARCHAR(512) NOT NULL,
        state VARCHAR(512),
        code_challenge VARCHAR(43) NOT NULL,
        resource VARCHAR(512),
        status VARCHAR(16) NOT NULL,
        connection_id ${d.id},
        expires_at ${d.timestamp} NOT NULL,
        created_at ${d.timestamp} NOT NULL,
        updated_at ${d.timestamp} NOT NULL,
        CONSTRAINT pk_agent_auth_requests PRIMARY KEY (id),
        CONSTRAINT ck_agent_auth_requests_status CHECK (status IN ('pending', 'granted', 'denied'))
      )`,
      'CREATE INDEX ix_agent_auth_requests_expires_at ON agent_auth_requests (expires_at)',
      'CREATE INDEX ix_agent_auth_requests_user_id ON agent_auth_requests (user_id)',

      /* One approval is one connection: the person, the client, how long it lasts. */
      `CREATE TABLE agent_connections (
        id ${d.id} NOT NULL,
        user_id ${d.id} NOT NULL,
        client_id VARCHAR(512) NOT NULL,
        client_name VARCHAR(120) NOT NULL,
        label VARCHAR(120) NOT NULL,
        created_at ${d.timestamp} NOT NULL,
        last_used_at ${d.timestamp},
        expires_at ${d.timestamp} NOT NULL,
        revoked_at ${d.timestamp},
        revoked_reason VARCHAR(40),
        CONSTRAINT pk_agent_connections PRIMARY KEY (id)
      )`,
      'CREATE INDEX ix_agent_connections_user_id ON agent_connections (user_id)',
      'CREATE INDEX ix_agent_connections_expires_at ON agent_connections (expires_at)',

      `CREATE TABLE agent_codes (
        id ${d.id} NOT NULL,
        code_hash CHAR(64)${d.caseSensitive} NOT NULL,
        request_id ${d.id} NOT NULL,
        connection_id ${d.id} NOT NULL,
        user_id ${d.id} NOT NULL,
        expires_at ${d.timestamp} NOT NULL,
        used_at ${d.timestamp},
        created_at ${d.timestamp} NOT NULL,
        CONSTRAINT pk_agent_codes PRIMARY KEY (id),
        CONSTRAINT uq_agent_codes_code_hash UNIQUE (code_hash),
        CONSTRAINT fk_agent_codes_connection_id FOREIGN KEY (connection_id)
          REFERENCES agent_connections (id) ON DELETE CASCADE
      )`,
      'CREATE INDEX ix_agent_codes_expires_at ON agent_codes (expires_at)',
      'CREATE INDEX ix_agent_codes_connection_id ON agent_codes (connection_id)',

      /* Access and refresh tokens. A refresh token rotates inside its family; showing a used one
         again revokes the whole family. */
      `CREATE TABLE agent_tokens (
        id ${d.id} NOT NULL,
        token_hash CHAR(64)${d.caseSensitive} NOT NULL,
        kind VARCHAR(8) NOT NULL,
        family_id ${d.id} NOT NULL,
        code_id ${d.id} NOT NULL,
        connection_id ${d.id} NOT NULL,
        user_id ${d.id} NOT NULL,
        client_id VARCHAR(512) NOT NULL,
        resource VARCHAR(512) NOT NULL,
        expires_at ${d.timestamp} NOT NULL,
        used_at ${d.timestamp},
        revoked_at ${d.timestamp},
        created_at ${d.timestamp} NOT NULL,
        CONSTRAINT pk_agent_tokens PRIMARY KEY (id),
        CONSTRAINT uq_agent_tokens_token_hash UNIQUE (token_hash),
        CONSTRAINT ck_agent_tokens_kind CHECK (kind IN ('access', 'refresh')),
        CONSTRAINT fk_agent_tokens_connection_id FOREIGN KEY (connection_id)
          REFERENCES agent_connections (id) ON DELETE CASCADE
      )`,
      'CREATE INDEX ix_agent_tokens_family_id ON agent_tokens (family_id)',
      'CREATE INDEX ix_agent_tokens_code_id ON agent_tokens (code_id)',
      'CREATE INDEX ix_agent_tokens_connection_id ON agent_tokens (connection_id)',
      'CREATE INDEX ix_agent_tokens_expires_at ON agent_tokens (expires_at)',

      /* A write action the person allowed for one connection. Reads need no row. */
      `CREATE TABLE agent_write_grants (
        id ${d.id} NOT NULL,
        connection_id ${d.id} NOT NULL,
        action VARCHAR(100) NOT NULL,
        granted_by ${d.id} NOT NULL,
        granted_at ${d.timestamp} NOT NULL,
        CONSTRAINT pk_agent_write_grants PRIMARY KEY (id),
        CONSTRAINT uq_agent_write_grants_connection_action UNIQUE (connection_id, action),
        CONSTRAINT fk_agent_write_grants_connection_id FOREIGN KEY (connection_id)
          REFERENCES agent_connections (id) ON DELETE CASCADE
      )`,

      /* Every agent call, written before the action runs and completed after. No foreign key:
         the record outlives the connection, for 90 days. */
      `CREATE TABLE agent_audit (
        id ${d.id} NOT NULL,
        connection_id ${d.id} NOT NULL,
        user_id ${d.id} NOT NULL,
        action VARCHAR(100) NOT NULL,
        effect VARCHAR(8) NOT NULL,
        input ${d.text} NOT NULL,
        outcome VARCHAR(16),
        code VARCHAR(64),
        duration_ms INTEGER,
        at ${d.timestamp} NOT NULL,
        CONSTRAINT pk_agent_audit PRIMARY KEY (id)
      )`,
      'CREATE INDEX ix_agent_audit_user_id_at ON agent_audit (user_id, at)',
      'CREATE INDEX ix_agent_audit_at ON agent_audit (at)',

      /* A fixed-window call counter shared by every instance. */
      `CREATE TABLE agent_rate (
        connection_id ${d.id} NOT NULL,
        window_start ${d.bigint} NOT NULL,
        calls INTEGER NOT NULL,
        CONSTRAINT pk_agent_rate PRIMARY KEY (connection_id, window_start)
      )`,
      'CREATE INDEX ix_agent_rate_window_start ON agent_rate (window_start)',
    ];
  },
};

/* The highest role this one connection's agent runs with (docs/AGENT-ACCESS.md, role cap). NULL:
   the app's default cap (`roleCap` on the door). Additive: nothing else changes. */
export const migration002: Migration = {
  id: '002_agent_role_cap',
  up: () => ['ALTER TABLE agent_connections ADD COLUMN role_cap VARCHAR(40)'],
};

/* An agent's request to run an action that asks the person first (`confirm`), through an approval
   link (docs/AGENT-ACCESS.md, "Approval link"). It stores the redacted input (the audit row's own
   redaction, never a secret) so the page shows what is being approved, and a SHA-256 of the exact
   input so only that call runs. Additive: nothing else changes. */
export const migration003: Migration = {
  id: '003_agent_approvals',
  up: (driver) => {
    const d = dialectFor(driver);
    return [
      `CREATE TABLE agent_approvals (
        id ${d.id} NOT NULL,
        connection_id ${d.id} NOT NULL,
        action VARCHAR(120) NOT NULL,
        input_digest CHAR(64) NOT NULL,
        input_summary ${d.text} NOT NULL,
        status VARCHAR(16) NOT NULL,
        created_at ${d.timestamp} NOT NULL,
        decided_at ${d.timestamp},
        expires_at ${d.timestamp} NOT NULL,
        CONSTRAINT pk_agent_approvals PRIMARY KEY (id),
        CONSTRAINT fk_agent_approvals_connection_id FOREIGN KEY (connection_id)
          REFERENCES agent_connections (id) ON DELETE CASCADE,
        CONSTRAINT ck_agent_approvals_status CHECK (status IN ('pending', 'approved', 'denied', 'used', 'expired'))
      )`,
      'CREATE INDEX ix_agent_approvals_connection_id ON agent_approvals (connection_id)',
      'CREATE INDEX ix_agent_approvals_expires_at ON agent_approvals (expires_at)',
    ];
  },
};

export const SERVER_MIGRATIONS: readonly Migration[] = [migration001, migration002, migration003];

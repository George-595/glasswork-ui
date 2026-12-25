import { SERVER_MIGRATIONS } from '@glassyard/server/agents';
import type { DbClient, MigrationSet, TableInfo } from '@glassyard/server/db';
import {
  checksum,
  introspect,
  migrate,
  SchemaBehindError,
  verifySchema,
} from '@glassyard/server/db';
import { openTestDb, TEST_TARGETS } from '@glassyard/server/db/testing';
import { ERROR_MIGRATIONS } from '@glassyard/server/errors';
import { checkPlatformSchema, PLATFORM_MIGRATIONS } from '@glassyard/server/platform';
import { describe, expect, it } from 'vitest';
import { MIGRATION_SETS, MIGRATIONS } from './infra/db/migrations/index.ts';

/* "An existing database migrates forward with no change in its tables"
   (docs/SERVER-PLATFORM.md section 5, steps 1 to 5), with the template's real MIGRATIONS and
   MIGRATION_SETS. An existing database is what this app's migrations made before the platform
   set was listed: the app's own and the package's agent tables, a row in every platform table.
   Listing the platform set then writes two ledger rows and changes nothing else. A downstream
   app copies this file against its own MIGRATIONS (docs/SERVER-PLATFORM.md, milestone 4). */

/** The sets before the platform set was listed: what a deployed database was migrated with. */
const BEFORE: readonly MigrationSet[] = [
  { namespace: 'app', migrations: MIGRATIONS },
  { namespace: 'server', migrations: SERVER_MIGRATIONS },
  // the error tables are not part of what this test is about: they are already there
  { namespace: 'errors', migrations: ERROR_MIGRATIONS },
];

const WHEN = new Date('2026-11-01T09:30:00.000Z');
const U1 = 'u-0001';

/** One row in every platform table, through plain SQL. */
async function seed(db: DbClient): Promise<void> {
  const ins = (sql: string, params: (string | number | Date | null)[]) => db.execute(sql, params);
  await ins(
    'INSERT INTO users (id, email, name, role, status, team, password_hash, avatar_file_id, last_active_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [U1, 'ada@example.test', 'Ada', 'admin', 'active', 'core', 'hash', null, WHEN, WHEN, WHEN],
  );
  await ins(
    'INSERT INTO files (id, owner_user_id, purpose, original_name, content_type, size_bytes, sha256, storage_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ['f-0001', U1, 'avatar', 'a.png', 'image/png', 12, 'a'.repeat(64), 'k/a.png', WHEN],
  );
  await ins('UPDATE users SET avatar_file_id = ? WHERE id = ?', ['f-0001', U1]);
  await ins(
    'INSERT INTO sessions (id, token_hash, user_id, user_agent, ip, created_at, last_seen_at, expires_at, revoked_at, acting_role) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ['s-0001', 'b'.repeat(64), U1, 'ua', '203.0.113.5', WHEN, WHEN, WHEN, null, 'viewer'],
  );
  await ins(
    'INSERT INTO auth_tokens (id, token_hash, user_id, purpose, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ['t-0001', 'c'.repeat(64), U1, 'invite', WHEN, WHEN, null],
  );
  await ins(
    'INSERT INTO audit_events (id, occurred_at, actor_user_id, actor_label, action, target, ip, outcome, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ['a-0001', WHEN, U1, 'Ada', 'view_as.start', 'viewer', null, 'success', 'd'],
  );
  await ins(
    'INSERT INTO notifications (id, user_id, kind, title, body, link, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ['n-0001', U1, 'system', 'Hello', 'body', '/x', WHEN, null],
  );
  await ins(
    'INSERT INTO notification_preferences (user_id, kind, in_app, email, updated_at) VALUES (?, ?, ?, ?, ?)',
    [U1, 'system', 1, 0, WHEN],
  );
  await ins(
    'INSERT INTO jobs (id, kind, payload, status, attempts, max_attempts, run_at, dedupe_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ['j-0001', 'mail:send', '{}', 'queued', 0, 3, WHEN, 'once', WHEN, WHEN],
  );
  await ins(
    'INSERT INTO outbound_emails (id, to_address, subject, template, body_text, body_html, status, provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ['e-0001', 'ada@example.test', 'Hi', 'invite', 'text', null, 'queued', 'log', WHEN],
  );
  await ins(
    'INSERT INTO app_settings (setting_key, value, updated_at, updated_by_user_id) VALUES (?, ?, ?, ?)',
    ['workspace.name', '"W"', WHEN, U1],
  );
}

const byName = (tables: TableInfo[]): TableInfo[] =>
  tables.toSorted((a, b) => a.name.localeCompare(b.name));

/** Every table's shape, every table's rows ordered by key, and the ledger. */
async function snapshot(db: DbClient) {
  const tables = byName(await introspect(db));
  const rows: Record<string, unknown[]> = {};
  for (const t of tables) {
    if (t.name === 'schema_migrations') continue; // the ledger is its own field
    const order = (t.primaryKey?.columns ?? t.columns.map((c) => c.name)).join(', ');
    rows[t.name] = await db.query(`SELECT * FROM ${t.name} ORDER BY ${order}`);
  }
  const ledger = await db.query<{ id: string; checksum: string; applied_at: string }>(
    'SELECT id, checksum, applied_at FROM schema_migrations ORDER BY id',
  );
  return { tables, rows, ledger };
}

/** Wraps a client so every statement it runs (inside a transaction too) is kept. */
function recording(db: DbClient): { db: DbClient; sql: string[] } {
  const sql: string[] = [];
  const wrap = (e: Pick<DbClient, 'driver' | 'query' | 'execute'>) => ({
    driver: e.driver,
    query: ((s, p) => {
      sql.push(s);
      return e.query(s, p);
    }) as DbClient['query'],
    execute: ((s, p) => {
      sql.push(s);
      return e.execute(s, p);
    }) as DbClient['execute'],
  });
  return {
    sql,
    db: {
      ...wrap(db),
      transaction: (fn) => db.transaction((tx) => fn({ ...wrap(tx) })),
      ping: () => db.ping(),
      close: () => db.close(),
    },
  };
}

const NEW_IDS = ['platform:001_platform', 'platform:002_view_as', 'platform:003_rate_limits'];
/** The one addition a forward migration makes: the rate-limit table and its indexes (job J7). */
const RATE_DDL =
  /^\s*CREATE (TABLE rate_limit_hits\b|INDEX ix_rate_limit_hits_\w+ ON rate_limit_hits\b)/i;
const withoutRate = (tables: TableInfo[]): TableInfo[] =>
  tables.filter((t) => t.name !== 'rate_limit_hits');

const WRITES = /^\s*(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|REPLACE|TRUNCATE|RENAME)\b/i;
const RUNNER_OWN =
  /^\s*(CREATE TABLE IF NOT EXISTS schema_migrations\b|INSERT INTO schema_migrations\b)/i;

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(
    `the template adopts the platform tables (${target.driver})`,
    () => {
      it('lists the platform set between the app and the server', () => {
        expect(MIGRATION_SETS.map((s) => s.namespace)).toEqual([
          'app',
          'platform',
          'server',
          'errors',
        ]);
      });

      it('an existing database migrates forward: ledger rows only, no table and no row changes', async () => {
        const t = await openTestDb(target, {});
        try {
          // 1. Before: what is deployed today, with a row in every platform table
          await migrate(t.db, BEFORE);
          await seed(t.db);
          // 2. Snapshot
          const was = await snapshot(t.db);
          await expect(verifySchema(t.db, MIGRATION_SETS)).rejects.toBeInstanceOf(
            SchemaBehindError,
          );

          // 3. Forward, with the sets the app now ships, through a client that records statements
          const rec = recording(t.db);
          expect(await migrate(rec.db, MIGRATION_SETS)).toEqual(NEW_IDS);

          // 4. Assert: ledger rows, and the rate-limit table with its two indexes, only
          const writes = rec.sql.filter((q) => WRITES.test(q));
          const ddl = writes.filter((q) => !RUNNER_OWN.test(q));
          expect(ddl).toHaveLength(3);
          for (const s of ddl) expect(s).toMatch(RATE_DDL);
          const now = await snapshot(t.db);
          expect(withoutRate(now.tables)).toEqual(was.tables);
          const { rate_limit_hits: noRows, ...otherRows } = now.rows;
          expect(noRows).toEqual([]);
          expect(otherRows).toEqual(was.rows);
          expect(now.ledger.filter((r) => was.ledger.some((o) => o.id === r.id))).toEqual(
            was.ledger,
          );
          expect(
            now.ledger.filter((r) => !was.ledger.some((o) => o.id === r.id)).map((r) => r.id),
          ).toEqual(NEW_IDS);
          for (const m of PLATFORM_MIGRATIONS) {
            expect(now.ledger.find((r) => r.id === `platform:${m.id}`)?.checksum).toBe(
              checksum(m.up(t.db.driver)),
            );
          }

          // 5. Again: nothing applied, the schema verifies, the tables are as the package declares
          const again = recording(t.db);
          expect(await migrate(again.db, MIGRATION_SETS)).toEqual([]);
          expect(again.sql.filter((q) => WRITES.test(q) && !RUNNER_OWN.test(q))).toEqual([]);
          expect(again.sql.filter((q) => /^\s*INSERT/i.test(q))).toEqual([]);
          expect(await verifySchema(t.db, MIGRATION_SETS)).toEqual({ newer: [] });
          expect(await checkPlatformSchema(t.db)).toEqual({
            missing: [],
            different: [],
            extra: [],
            ok: true,
          });
          expect(await snapshot(t.db)).toEqual(now);
        } finally {
          await t.close();
        }
      });

      it('a fresh database ends in the same state as an adopted one', async () => {
        const fresh = await openTestDb(target, { migrations: MIGRATION_SETS });
        const adopted = await openTestDb(target, {});
        try {
          await migrate(adopted.db, BEFORE);
          await migrate(adopted.db, MIGRATION_SETS);
          expect(byName(await introspect(fresh.db))).toEqual(byName(await introspect(adopted.db)));
          expect(await checkPlatformSchema(fresh.db)).toMatchObject({ ok: true, extra: [] });
        } finally {
          await fresh.close();
          await adopted.close();
        }
      });
    },
  );
}

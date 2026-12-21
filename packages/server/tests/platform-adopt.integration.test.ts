import { describe, expect, it, vi } from 'vitest';
import { SERVER_MIGRATIONS } from '../src/agents/migrations.ts';
import { dialectFor } from '../src/db/dialect.ts';
import { introspect, type TableInfo } from '../src/db/introspect.ts';
import {
  checksum,
  MigrationError,
  migrate,
  SchemaBehindError,
  verifySchema,
} from '../src/db/migrate.ts';
import type { Migration, MigrationSet } from '../src/db/migration.ts';
import { openTestDb, TEST_TARGETS } from '../src/db/test-databases.ts';
import type { DbClient } from '../src/db/types.ts';
import {
  BASELINE_PROVIDED_BY,
  PLATFORM_MIGRATIONS,
  platformSet,
} from '../src/platform/migrations.ts';
import { checkPlatformSchema } from '../src/platform/schema-check.ts';
import { recordingDb } from './fixtures/recording-db.ts';
import { TEMPLATE_V1_MIGRATIONS } from './fixtures/template-v1.ts';

/* "An existing database migrates forward with no change in its tables"
   (docs/SERVER-PLATFORM.md section 5), on every driver the environment provides. The existing
   database is what a template app has in production: the frozen template migrations
   (tests/fixtures/template-v1.ts) plus the package's agent tables, with a row in every
   platform table. After J7 the platform set has a third migration, `003_rate_limits`: the one
   addition a forward migration makes (a table and its two indexes, step 4), and step 7 proves an
   app that already made that table needs no DDL at all. */

const before: MigrationSet[] = [
  { namespace: 'app', migrations: TEMPLATE_V1_MIGRATIONS },
  { namespace: 'server', migrations: SERVER_MIGRATIONS },
];
const after = (
  over: { app?: readonly Migration[]; platform?: MigrationSet } = {},
): MigrationSet[] => [
  { namespace: 'app', migrations: over.app ?? TEMPLATE_V1_MIGRATIONS },
  over.platform ?? platformSet(),
  { namespace: 'server', migrations: SERVER_MIGRATIONS },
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

interface Snapshot {
  tables: TableInfo[];
  rows: Record<string, unknown[]>;
  ledger: { id: string; checksum: string; applied_at: string }[];
}

/** Every table's shape, every table's rows ordered by key, and the ledger. */
async function snapshot(db: DbClient): Promise<Snapshot> {
  const tables = byName(await introspect(db));
  const rows: Record<string, unknown[]> = {};
  for (const t of tables) {
    if (t.name === 'schema_migrations') continue; // the ledger is its own field
    const order = (t.primaryKey?.columns ?? t.columns.map((c) => c.name)).join(', ');
    rows[t.name] = await db.query(`SELECT * FROM ${t.name} ORDER BY ${order}`);
  }
  const ledger = await db.query<Snapshot['ledger'][number]>(
    'SELECT id, checksum, applied_at FROM schema_migrations ORDER BY id',
  );
  return { tables, rows, ledger };
}

const NEW_IDS = ['platform:001_platform', 'platform:002_view_as', 'platform:003_rate_limits'];
const RATE_TABLE = 'rate_limit_hits';
/** The only DDL a forward migration may run: J7's table and its indexes. */
const RATE_DDL =
  /^\s*CREATE (TABLE rate_limit_hits\b|INDEX ix_rate_limit_hits_(bucket_created_at|created_at) ON rate_limit_hits\b)/i;
const withoutRate = (tables: TableInfo[]): TableInfo[] =>
  tables.filter((t) => t.name !== RATE_TABLE);

const WRITES = /^\s*(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|REPLACE|TRUNCATE|RENAME)\b/i;
const RUNNER_OWN =
  /^\s*(CREATE TABLE IF NOT EXISTS schema_migrations\b|INSERT INTO schema_migrations\b)/i;

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`adopting an existing database (${target.driver})`, () => {
    it('steps 1 to 5: forward migration writes ledger rows only, and changes no table, no row', async () => {
      const t = await openTestDb(target, {});
      try {
        // 1. Before
        await migrate(t.db, before);
        await seed(t.db);
        // 2. Snapshot
        const was = await snapshot(t.db);
        expect(was.ledger.map((r) => r.id)).toEqual([
          '001_baseline',
          '002_agent',
          '003_view_as',
          'server:001_agent_access',
          'server:002_agent_role_cap',
          'server:003_agent_approvals',
        ]);
        // before: the platform set is pending (its two provided rows and the rate table), nothing else
        await expect(verifySchema(t.db, after())).rejects.toBeInstanceOf(SchemaBehindError);

        // 3. Forward, through a client that records every statement
        const rec = recordingDb(t.db);
        const applied = await migrate(rec.db, after());
        expect(applied).toEqual(NEW_IDS);

        // 4. Assert: the ledger, and J7's table with its two indexes, are the only writes
        const writes = rec.statements.filter((s) => WRITES.test(s.sql));
        const ddl = writes.filter((w) => !RUNNER_OWN.test(w.sql));
        expect(ddl.map((w) => w.sql.replace(/\s+/g, ' ').slice(0, 60))).toHaveLength(3);
        for (const w of ddl) expect(w.sql).toMatch(RATE_DDL);
        expect(writes.filter((w) => /^\s*INSERT/i.test(w.sql))).toHaveLength(3);
        const now = await snapshot(t.db);
        expect(withoutRate(now.tables)).toEqual(was.tables);
        const rate = now.tables.find((x) => x.name === RATE_TABLE);
        expect(rate?.columns.map((c) => [c.name, c.nullable])).toEqual([
          ['id', false],
          ['bucket', false],
          ['created_at', false],
        ]);
        expect(rate?.primaryKey?.columns).toEqual(['id']);
        expect(rate?.indexes.map((i) => i.name).toSorted()).toEqual([
          'ix_rate_limit_hits_bucket_created_at',
          'ix_rate_limit_hits_created_at',
        ]);
        expect(rate?.foreignKeys).toEqual([]);
        expect(now.rows[RATE_TABLE]).toEqual([]);
        const { [RATE_TABLE]: _none, ...rowsBefore } = now.rows;
        expect(rowsBefore).toEqual(was.rows);
        // every row that was there is untouched (id, checksum, time) ...
        expect(now.ledger.filter((r) => was.ledger.some((o) => o.id === r.id))).toEqual(was.ledger);
        // ... and the ledger gained exactly the provided rows
        expect(
          now.ledger.map((r) => r.id).filter((id) => !was.ledger.some((o) => o.id === id)),
        ).toEqual(NEW_IDS);
        // the new rows carry the platform migrations' own checksums, not the provider's
        const sum = (id: string) => now.ledger.find((r) => r.id === id)?.checksum;
        const [m1, m2, m3] = PLATFORM_MIGRATIONS as [Migration, Migration, Migration];
        expect(sum('platform:001_platform')).toBe(checksum(m1.up(t.db.driver)));
        expect(sum('platform:002_view_as')).toBe(checksum(m2.up(t.db.driver)));
        expect(sum('platform:003_rate_limits')).toBe(checksum(m3.up(t.db.driver)));

        // 5. Again: nothing applied, the schema verifies, the platform tables are as declared
        const again = recordingDb(t.db);
        expect(await migrate(again.db, after())).toEqual([]);
        expect(
          again.statements.filter((s) => WRITES.test(s.sql) && !RUNNER_OWN.test(s.sql)),
        ).toEqual([]);
        expect(again.statements.filter((s) => /^\s*INSERT/i.test(s.sql))).toEqual([]);
        expect(await verifySchema(t.db, after())).toEqual({ newer: [] });
        const report = await checkPlatformSchema(t.db);
        expect(report).toEqual({ missing: [], different: [], extra: [], ok: true });
        expect(await snapshot(t.db)).toEqual(now);
      } finally {
        await t.close();
      }
    });

    it('step 6: a fresh database migrated with the same sets is the adopted one', async () => {
      const fresh = await openTestDb(target, {});
      const adopted = await openTestDb(target, {});
      try {
        await migrate(fresh.db, after());
        await migrate(adopted.db, before);
        await migrate(adopted.db, after());
        expect(byName(await introspect(fresh.db))).toEqual(byName(await introspect(adopted.db)));
        const ids = async (db: DbClient) =>
          (await db.query<{ id: string }>('SELECT id FROM schema_migrations ORDER BY id')).map(
            (r) => r.id,
          );
        expect(await ids(fresh.db)).toEqual(await ids(adopted.db));
        expect(await checkPlatformSchema(fresh.db)).toMatchObject({ ok: true, extra: [] });
      } finally {
        await fresh.close();
        await adopted.close();
      }
    });

    it('step 7: a rate table the app already made, with 003 provided, runs no DDL at all', async () => {
      // an app whose own migration made `rate_limit_hits` in exactly 003's shape, by its own hand
      const d = dialectFor(target.driver);
      const appRateTable: Migration = {
        id: '004_rate_hits',
        up: () => [
          `CREATE TABLE rate_limit_hits (
            id ${d.id} NOT NULL,
            bucket VARCHAR(100) NOT NULL,
            created_at ${d.timestamp} NOT NULL,
            CONSTRAINT pk_rate_limit_hits PRIMARY KEY (id)
          )`,
          'CREATE INDEX ix_rate_limit_hits_bucket_created_at ON rate_limit_hits (bucket, created_at)',
          'CREATE INDEX ix_rate_limit_hits_created_at ON rate_limit_hits (created_at)',
        ],
      };
      const app = [...TEMPLATE_V1_MIGRATIONS, appRateTable];
      const provided = { ...BASELINE_PROVIDED_BY, '003_rate_limits': '004_rate_hits' };
      const t = await openTestDb(target, {});
      try {
        await migrate(t.db, [
          { namespace: 'app', migrations: app },
          { namespace: 'server', migrations: SERVER_MIGRATIONS },
        ]);
        await seed(t.db);
        await t.db.execute(
          'INSERT INTO rate_limit_hits (id, bucket, created_at) VALUES (?, ?, ?)',
          ['r-0001', 'login.0000', WHEN],
        );
        const was = await snapshot(t.db);
        const rec = recordingDb(t.db);
        expect(await migrate(rec.db, after({ app, platform: platformSet(provided) }))).toEqual(
          NEW_IDS,
        );
        // zero DDL: every write is the ledger's
        for (const w of rec.statements.filter((s) => WRITES.test(s.sql))) {
          expect(w.sql).toMatch(RUNNER_OWN);
        }
        const now = await snapshot(t.db);
        expect(now.tables).toEqual(was.tables);
        expect(now.rows).toEqual(was.rows);
        // and the shape is the one 003 makes on a fresh database
        const fresh = await openTestDb(target, { migrations: after() });
        try {
          const shape = (tables: TableInfo[]) => tables.find((x) => x.name === RATE_TABLE);
          expect(shape(now.tables)).toEqual(shape(await introspect(fresh.db)));
        } finally {
          await fresh.close();
        }
      } finally {
        await t.close();
      }
    });

    describe('step 8: refusals come from the code check, before the lock', () => {
      /** The platform set as the template declares it, with one thing wrong. */
      const refusals: [string, () => MigrationSet[], string][] = [
        [
          'a provider missing one platform statement',
          () =>
            after({
              app: TEMPLATE_V1_MIGRATIONS.map((m) =>
                m.id === '001_baseline'
                  ? {
                      id: m.id,
                      up: (d) =>
                        m.up(d).filter((s) => !s.includes('CREATE INDEX ix_sessions_expires_at')),
                    }
                  : m,
              ),
            }),
          'CREATE INDEX ix_sessions_expires_at',
        ],
        [
          'a provider id that is not in the code',
          () =>
            after({
              platform: platformSet({ ...BASELINE_PROVIDED_BY, '001_platform': '009_nope' }),
            }),
          '"009_nope", which is not a migration of the "app" set',
        ],
        [
          'a providedBy set listed before app',
          () => {
            const [app, platform, server] = after() as [MigrationSet, MigrationSet, MigrationSet];
            return [platform, app, server];
          },
          'listed before the "app" set',
        ],
      ];

      for (const [name, build, message] of refusals) {
        it(`${name}: on an empty database nothing is created, not even schema_migrations`, async () => {
          const t = await openTestDb(target, {});
          try {
            const rec = recordingDb(t.db);
            const err = await migrate(rec.db, build()).catch((e: unknown) => e);
            expect(err).toBeInstanceOf(MigrationError);
            expect((err as Error).message).toContain(message);
            expect(rec.statements).toEqual([]); // before the lock: not one statement ran
            expect((await introspect(t.db)).map((x) => x.name)).toEqual([]);
          } finally {
            await t.close();
          }
        });

        it(`${name}: an adopted database keeps every row, table and ledger row`, async () => {
          const t = await openTestDb(target, {});
          try {
            await migrate(t.db, before);
            await seed(t.db);
            const was = await snapshot(t.db);
            const rec = recordingDb(t.db);
            await expect(migrate(rec.db, build())).rejects.toBeInstanceOf(MigrationError);
            await expect(verifySchema(rec.db, build())).rejects.toBeInstanceOf(MigrationError);
            expect(rec.statements).toEqual([]);
            expect(await snapshot(t.db)).toEqual(was);
          } finally {
            await t.close();
          }
        });
      }
    });

    it('step 9: after adopting, the code before the platform set applies nothing, warns and does not throw', async () => {
      const t = await openTestDb(target, {});
      try {
        await migrate(t.db, before);
        await seed(t.db);
        await migrate(t.db, after());
        const was = await snapshot(t.db);
        const warn = vi.fn<(message: string, fields: Record<string, unknown>) => void>();
        expect(await migrate(t.db, before, undefined, { warn })).toEqual([]);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0]?.[1]).toEqual({
          newer: NEW_IDS,
        });
        const warnV = vi.fn<(message: string, fields: Record<string, unknown>) => void>();
        expect(await verifySchema(t.db, before, { warn: warnV })).toEqual({
          newer: NEW_IDS,
        });
        expect(warnV.mock.calls[0]).toEqual(warn.mock.calls[0]);
        expect(await snapshot(t.db)).toEqual(was);
      } finally {
        await t.close();
      }
    });
  });
}

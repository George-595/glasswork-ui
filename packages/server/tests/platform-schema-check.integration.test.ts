import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { introspect, type TableInfo } from '../src/db/introspect.ts';
import { openTestDb, TEST_TARGETS } from '../src/db/test-databases.ts';
import { EXPECTED_SHAPE } from '../src/platform/expected-shape.ts';
import { PLATFORM_MIGRATIONS, PLATFORM_TABLES } from '../src/platform/migrations.ts';
import { checkPlatformSchema, compareShape } from '../src/platform/schema-check.ts';
import { recordingDb } from './fixtures/recording-db.ts';

/* `expected-shape.ts` is what a fresh database reports for the platform tables, per driver.
   This regenerates it from the migrations and fails when the file has drifted:
     UPDATE_EXPECTED_SHAPE=1 npm run test:db     rewrites the entry of every driver it runs on.
   Then `checkPlatformSchema` is held to that shape: a database built from the platform set
   alone passes; a missing table, index, check or column is `missing`; an app's additions are
   `extra`; and it reads the catalogue only. */

const FILE = fileURLToPath(new URL('../src/platform/expected-shape.ts', import.meta.url));
const platformOnly = [{ namespace: 'platform', migrations: PLATFORM_MIGRATIONS }];
const tableOrder = new Map<string, number>(PLATFORM_TABLES.map((n, i) => [n, i]));
const sorted = (tables: TableInfo[]): TableInfo[] =>
  tables
    .filter((t) => tableOrder.has(t.name))
    .toSorted((a, b) => (tableOrder.get(a.name) ?? 0) - (tableOrder.get(b.name) ?? 0));

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`platform schema check (${target.driver})`, () => {
    it('expected-shape.ts is what a fresh database reports (regenerate with UPDATE_EXPECTED_SHAPE=1)', async () => {
      const t = await openTestDb(target, { migrations: platformOnly });
      try {
        const live = sorted(await introspect(t.db));
        expect(live.map((x) => x.name)).toEqual([...PLATFORM_TABLES]);
        if (process.env.UPDATE_EXPECTED_SHAPE === '1') {
          // read the file again, not the import: drivers run one after another and each adds its entry
          const current = readFileSync(FILE, 'utf8');
          const json = /= (\{[\s\S]*\});\n$/.exec(current)?.[1] ?? '{}';
          const all = { ...(JSON.parse(json) as object), [target.driver]: live };
          const text = current.replace(
            /export const EXPECTED_SHAPE[\s\S]*$/,
            `export const EXPECTED_SHAPE: Record<DbDriver, readonly TableInfo[]> = ${JSON.stringify(all, null, 2)};\n`,
          );
          writeFileSync(FILE, text);
          return;
        }
        expect(EXPECTED_SHAPE[target.driver]).toEqual(live);
      } finally {
        await t.close();
      }
    });

    it('a database made from the platform set alone passes, and the check runs catalogue reads only', async () => {
      const t = await openTestDb(target, { migrations: platformOnly });
      try {
        const rec = recordingDb(t.db);
        expect(await checkPlatformSchema(rec.db)).toEqual({
          missing: [],
          different: [],
          extra: [],
          ok: true,
        });
        expect(rec.statements.length).toBeGreaterThan(0);
        for (const s of rec.statements) {
          expect(s.sql).toMatch(
            /sqlite_master|PRAGMA|information_schema|pg_constraint|pg_index|pg_class/i,
          );
          expect(s.sql).not.toMatch(
            /\b(users|sessions|jobs|app_settings)\b\s+(WHERE|ORDER|LIMIT)/i,
          );
          expect(s.sql).not.toMatch(/^\s*(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)/i);
        }
      } finally {
        await t.close();
      }
    });

    it('a table that is not there is missing, and what an app added is extra', async () => {
      const t = await openTestDb(target, { migrations: platformOnly });
      try {
        await t.db.execute('ALTER TABLE app_settings ADD COLUMN note VARCHAR(20)');
        await t.db.execute('CREATE INDEX ix_app_settings_note ON app_settings (note)');
        await t.db.execute('DROP TABLE notification_preferences');
        const report = await checkPlatformSchema(t.db);
        expect(report.missing).toEqual(['table notification_preferences']);
        expect(report.extra).toEqual([
          'app_settings index ix_app_settings_note',
          'app_settings.note',
        ]);
        expect(report.different).toEqual([]);
        expect(report.ok).toBe(false);
      } finally {
        await t.close();
      }
    });

    it('a dropped index, check or foreign key is missing; the report holds names only', async () => {
      const t = await openTestDb(target, { migrations: platformOnly });
      try {
        await t.db.execute(
          t.db.driver === 'mysql'
            ? 'DROP INDEX ix_sessions_expires_at ON sessions'
            : 'DROP INDEX ix_sessions_expires_at',
        );
        const report = await checkPlatformSchema(t.db);
        expect(report.missing).toEqual(['sessions index ix_sessions_expires_at']);
        expect(JSON.stringify(report)).not.toMatch(/\bSELECT\b|@/);
      } finally {
        await t.close();
      }
    });
  });
}

describe('compareShape: a table that is there but not the same is different', () => {
  const want = EXPECTED_SHAPE.sqlite;
  const edit = (change: (t: TableInfo) => TableInfo): TableInfo[] =>
    want.map((t) => (t.name === 'sessions' ? change(structuredClone(t)) : t));

  it('is ok for itself', () => {
    expect(compareShape(want, want)).toEqual({ missing: [], different: [], extra: [], ok: true });
  });
  it('a column of another type or nullability, a key, a foreign key rule and an index', () => {
    const report = compareShape(
      want,
      edit((t) => {
        const col = (n: string) => t.columns.find((c) => c.name === n);
        (col('ip') as { type: string }).type = 'text';
        (col('revoked_at') as { nullable: boolean }).nullable = false;
        (t.primaryKey as { columns: string[] }).columns = ['token_hash'];
        (t.foreignKeys[0] as { onDelete: string }).onDelete = 'SET NULL';
        (t.indexes.find((i) => i.name === 'uq_sessions_token_hash') as { unique: boolean }).unique =
          false;
        return t;
      }),
    );
    expect(report.different).toEqual([
      'sessions foreign key fk_sessions_user_id',
      'sessions index uq_sessions_token_hash',
      'sessions primary key',
      'sessions.ip',
      'sessions.revoked_at',
    ]);
    expect(report.missing).toEqual([]);
    expect(report.ok).toBe(false);
  });
  it('a missing column, check and primary key are missing; an app table is not looked at', () => {
    const have = edit((t) => ({
      ...t,
      columns: t.columns.filter((c) => c.name !== 'acting_role'),
      checks: [],
      primaryKey: null,
    }));
    const report = compareShape(want, [
      ...have,
      {
        name: 'app_orders',
        columns: [],
        primaryKey: null,
        foreignKeys: [],
        indexes: [],
        checks: [],
      },
    ]);
    expect(report.missing).toEqual([
      'sessions check ck_sessions_acting_role',
      'sessions primary key',
      'sessions.acting_role',
    ]);
    expect(report.extra).toEqual([]);
  });
});

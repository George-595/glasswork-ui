import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withAfterCommit } from '../db/after-commit.ts';
import { migrate } from '../db/migrate.ts';
import { openTestDb, TEST_TARGETS, type TestDb } from '../db/test-databases.ts';
import type { DbClient } from '../db/types.ts';
import { CORE_SETTINGS, createSettingsService } from '../settings/index.ts';
import { appSettingsRepository } from './app-settings.ts';
import { PLATFORM_MIGRATIONS } from './migrations.ts';

/* The settings upsert (docs/SERVER-PLATFORM.md J6): one INSERT ... ON CONFLICT (MySQL: ON DUPLICATE
   KEY UPDATE) chosen by `db.driver`, never a caught duplicate, and the service writing inside a
   caller's transaction. On every driver the environment provides. */

const T0 = new Date('2026-12-01T10:00:00.000Z');
const T1 = new Date('2026-12-01T11:00:00.000Z');
const ADMIN = { id: 'admin-1', name: 'Ada Admin', role: 'admin' };

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`app settings (${target.driver})`, () => {
    let t: TestDb;
    let db: DbClient;
    const statements: string[] = [];
    beforeAll(async () => {
      t = await openTestDb(target, {});
      await migrate(t.db, [{ namespace: 'platform', migrations: PLATFORM_MIGRATIONS }]);
      // record every statement, to see what the repository sends
      db = {
        get driver() {
          return t.db.driver;
        },
        query: (sql, params) => {
          statements.push(sql);
          return t.db.query(sql, params);
        },
        execute: (sql, params) => {
          statements.push(sql);
          return t.db.execute(sql, params);
        },
        ping: () => t.db.ping(),
        close: () => t.db.close(),
        transaction: (fn) => t.db.transaction(fn),
      };
      await t.db.execute(
        `INSERT INTO users (id, email, name, role, status, team, created_at, updated_at)
         VALUES ('admin-1', 'ada@example.com', 'Ada Admin', 'admin', 'active', 'Ops', ?, ?)`,
        [T0, T0],
      );
    });
    afterAll(async () => {
      await t.close();
    });
    const repo = () => appSettingsRepository(db);
    const reset = async () => {
      await t.db.execute('DELETE FROM app_settings');
      await t.db.execute('DELETE FROM audit_events');
      statements.length = 0;
    };

    it('inserts a new key, then overwrites it, in one statement each, spelled for the driver', async () => {
      await reset();
      await repo().set('k', '"one"', T0, null);
      await repo().set('k', '"two"', T1, 'admin-1');
      expect(await repo().get('k')).toMatchObject({
        key: 'k',
        value: '"two"',
        updatedByUserId: 'admin-1',
      });
      expect(await t.db.query('SELECT 1 FROM app_settings')).toHaveLength(1);
      const writes = statements.filter((s) => s.includes('INSERT INTO app_settings'));
      expect(writes).toHaveLength(2);
      expect(statements.some((s) => /^\s*UPDATE app_settings/.test(s))).toBe(false);
      for (const w of writes) {
        expect(w).toContain(
          target.driver === 'mysql' ? 'ON DUPLICATE KEY UPDATE' : 'ON CONFLICT (setting_key)',
        );
      }
    });

    it('eight first writes of one key racing all succeed, and one row remains', async () => {
      await reset();
      await Promise.all(
        Array.from({ length: 8 }, (_, i) => repo().set('race', JSON.stringify(i), T0, null)),
      );
      const rows = await t.db.query('SELECT setting_key FROM app_settings');
      expect(rows).toHaveLength(1);
    });

    it('a repeated write inside a transaction does not abort it (no caught duplicate)', async () => {
      await reset();
      await t.db.transaction(async (tx) => {
        const r = appSettingsRepository(tx);
        await r.set('k', '1', T0, null);
        await r.set('k', '2', T0, null);
        await r.set('k', '3', T0, null);
        expect(await r.get('k')).toMatchObject({ value: '3' });
      });
      expect(await repo().get('k')).toMatchObject({ value: '3' });
    });

    describe('the service inside a caller transaction', () => {
      const registry = { ...CORE_SETTINGS };
      const sets = (client: DbClient, published: unknown[]) =>
        createSettingsService(client, {
          registry,
          cacheMs: 0,
          now: () => T0,
          publish: (to, event, data) => published.push([to, event, data]),
        });

      it('commits with the caller, and publishes only then', async () => {
        await reset();
        const client = withAfterCommit(t.db);
        const published: unknown[] = [];
        const s = sets(client, published);
        await client.transaction(async (tx) => {
          const out = await s.update({ 'workspace.name': 'Mine' }, ADMIN, 'ip', { tx });
          expect(out['workspace.name']).toBe('Mine');
          expect(published).toHaveLength(0);
          // the caller's own write sits in the same transaction
          await tx.execute(
            "INSERT INTO app_settings (setting_key, value, updated_at) VALUES ('other', '1', ?)",
            [T0],
          );
        });
        await new Promise((r) => setTimeout(r, 0));
        expect(published).toHaveLength(1);
        expect(await s.workspaceName()).toBe('Mine');
        expect(
          await t.db.query("SELECT 1 FROM audit_events WHERE action = 'settings.update'"),
        ).toHaveLength(1);
      });

      it('rolls back with the caller: nothing stored, audited or published', async () => {
        await reset();
        const client = withAfterCommit(t.db);
        const published: unknown[] = [];
        const s = sets(client, published);
        await expect(
          client.transaction(async (tx) => {
            await s.update({ 'workspace.name': 'Gone' }, ADMIN, 'ip', { tx });
            throw new Error('caller fails');
          }),
        ).rejects.toThrow('caller fails');
        await new Promise((r) => setTimeout(r, 0));
        expect(published).toHaveLength(0);
        expect(await s.workspaceName()).toBe('Workspace');
        expect(await t.db.query('SELECT 1 FROM app_settings')).toHaveLength(0);
        expect(await t.db.query('SELECT 1 FROM audit_events')).toHaveLength(0);
      });
    });
  });
}

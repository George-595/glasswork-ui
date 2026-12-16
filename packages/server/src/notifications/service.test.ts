import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withAfterCommit } from '../db/after-commit.ts';
import { migrate } from '../db/migrate.ts';
import { openTestDb, TEST_TARGETS, type TestDb } from '../db/test-databases.ts';
import { PLATFORM_MIGRATIONS } from '../platform/index.ts';
import {
  createNotificationsService,
  type KindInfo,
  NotificationsError,
  type NotifyContext,
} from './index.ts';

/* The notifications service on every driver the environment provides: the preferences upsert
   (one ON CONFLICT statement, also inside a Postgres transaction), a locked kind that cannot be
   switched off, and onNotify running inside the caller's transaction with nothing happening after
   a rollback. */

type Kind = 'account' | 'security' | 'system';
const KINDS: Record<Kind, KindInfo> = {
  account: {
    label: 'Account',
    description: 'Your account.',
    defaults: { inApp: true, email: true },
    inAppLocked: false,
  },
  security: {
    label: 'Security',
    description: 'Sign-ins.',
    defaults: { inApp: true, email: true },
    inAppLocked: true,
  },
  system: {
    label: 'System',
    description: 'Notices.',
    defaults: { inApp: true, email: false },
    inAppLocked: false,
  },
};

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`notifications service (${target.driver})`, () => {
    let t: TestDb;
    let db: ReturnType<typeof withAfterCommit>;
    const published: { userId: string; event: string; data: unknown }[] = [];
    const hooked: NotifyContext<Kind>[] = [];
    const mail: { to: string; template: string }[] = [];
    let hookFails = false;

    const service = () =>
      createNotificationsService<Kind>(db, {
        kinds: KINDS,
        publisher: {
          publish: (userId, event, data) => void published.push({ userId, event, data }),
        },
        outbox: { sendEmail: async (_tx, m) => void mail.push({ to: m.to, template: m.template }) },
        onNotify: async (tx, ctx) => {
          hooked.push(ctx);
          // a write through the transaction: it must roll back with the action
          await tx.execute(
            `INSERT INTO app_settings (setting_key, value, updated_at) VALUES (?, ?, ?)`,
            [`hook.${ctx.notification?.id ?? ctx.user.id}`, 'seen', new Date()],
          );
          if (hookFails) throw new Error('hook failed');
        },
      });

    beforeAll(async () => {
      t = await openTestDb(target, {});
      await migrate(t.db, [{ namespace: 'platform', migrations: PLATFORM_MIGRATIONS }]);
      db = withAfterCommit(t.db);
      const now = new Date();
      await t.db.execute(
        `INSERT INTO users (id, name, email, role, status, team, created_at, last_active_at, updated_at)
         VALUES ('u1', 'Una', 'una@example.test', 'viewer', 'active', 'x', ?, ?, ?)`,
        [now, now, now],
      );
    });
    afterAll(async () => {
      await t.close();
    });
    beforeEach(async () => {
      published.length = 0;
      hooked.length = 0;
      mail.length = 0;
      hookFails = false;
      await t.db.execute('DELETE FROM notifications');
      await t.db.execute('DELETE FROM notification_preferences');
      await t.db.execute("DELETE FROM app_settings WHERE setting_key LIKE 'hook.%'");
    });

    const hookRows = async () =>
      (await t.db.query("SELECT setting_key FROM app_settings WHERE setting_key LIKE 'hook.%'"))
        .length;
    const count = async () =>
      Number(
        (await t.db.query<{ n: number | string }>('SELECT COUNT(*) AS n FROM notifications'))[0]?.n,
      );

    it('saves a preference twice with one ON CONFLICT statement and keeps one row per kind', async () => {
      const s = service();
      await s.updatePreferences('u1', [{ kind: 'system', inApp: true, email: true }]);
      const after = await s.updatePreferences('u1', [
        { kind: 'system', inApp: false, email: false },
      ]);
      expect(after.find((p) => p.kind === 'system')).toMatchObject({ inApp: false, email: false });
      const rows = await t.db.query(
        "SELECT kind FROM notification_preferences WHERE user_id = 'u1'",
      );
      expect(rows).toHaveLength(1);
    });

    it('upserts inside a transaction without aborting it (no duplicate is caught)', async () => {
      const { notificationsRepository } = await import('../platform/notifications.ts');
      await db.transaction(async (tx) => {
        const repo = notificationsRepository(tx);
        const at = new Date();
        await repo.setPreference({ userId: 'u1', kind: 'team', inApp: true, email: false, at });
        await repo.setPreference({ userId: 'u1', kind: 'team', inApp: false, email: true, at });
        // on Postgres a caught duplicate would have aborted the transaction: this read would fail
        const [mine] = await repo.listPreferences('u1');
        expect(mine).toMatchObject({ kind: 'team', inApp: false, email: true });
      });
    });

    it('refuses to switch off a locked kind, and saves nothing from that request', async () => {
      const s = service();
      await expect(
        s.updatePreferences('u1', [
          { kind: 'system', inApp: false, email: false },
          { kind: 'security', inApp: false, email: true },
        ]),
      ).rejects.toMatchObject({ code: 'preference_locked' });
      await expect(
        s.updatePreferences('u1', [{ kind: 'security', inApp: false, email: true }]),
      ).rejects.toBeInstanceOf(NotificationsError);
      expect(await t.db.query('SELECT kind FROM notification_preferences')).toHaveLength(0);
      // switching only email off is allowed; in-app stays on
      const list = await s.updatePreferences('u1', [
        { kind: 'security', inApp: true, email: false },
      ]);
      expect(list.find((p) => p.kind === 'security')).toMatchObject({
        inApp: true,
        inAppLocked: true,
      });
    });

    it('a locked kind is delivered in-app even when a stored row says off', async () => {
      await t.db.execute(
        `INSERT INTO notification_preferences (user_id, kind, in_app, email, updated_at)
         VALUES ('u1', 'security', 0, 0, ?)`,
        [new Date()],
      );
      const s = service();
      await db.transaction((tx) =>
        s.notify(tx, { userId: 'u1', kind: 'security', title: 'New sign-in' }),
      );
      expect(await count()).toBe(1);
      expect((await s.preferences('u1')).find((p) => p.kind === 'security')?.inApp).toBe(true);
    });

    it('runs onNotify inside the transaction and publishes only after the commit', async () => {
      const s = service();
      await db.transaction(async (tx) => {
        await s.notify(tx, { userId: 'u1', kind: 'account', title: 'Role changed' });
        expect(hooked).toHaveLength(1);
        expect(hooked[0]).toMatchObject({
          user: { id: 'u1' },
          channels: { inApp: true, email: true },
          notification: { title: 'Role changed' },
        });
        expect(published).toHaveLength(0); // not yet: the transaction is still open
      });
      expect(published).toHaveLength(1);
      expect(published[0]).toMatchObject({ userId: 'u1', event: 'notification' });
      expect(mail).toEqual([{ to: 'una@example.test', template: 'notification' }]);
      expect(await hookRows()).toBe(1);
    });

    it('after a rollback: no row, no email, no onNotify write and no event', async () => {
      const s = service();
      await expect(
        db.transaction(async (tx) => {
          await s.notify(tx, { userId: 'u1', kind: 'account', title: 'Role changed' });
          expect(hooked).toHaveLength(1); // the hook did run, inside the transaction
          throw new Error('the business action failed');
        }),
      ).rejects.toThrow('the business action failed');
      expect(await count()).toBe(0);
      expect(await hookRows()).toBe(0);
      expect(published).toHaveLength(0);
    });

    it('refuses a bare transaction, which would publish before its commit', async () => {
      const s = service();
      published.length = 0;
      await expect(
        t.db.transaction((tx) => s.notify(tx, { userId: 'u1', kind: 'account', title: 'Hi' })),
      ).rejects.toThrow(/withAfterCommit/);
      expect(published).toHaveLength(0);
    });

    it('an onNotify that throws rolls the whole action back', async () => {
      const s = service();
      hookFails = true;
      await expect(
        db.transaction((tx) => s.notify(tx, { userId: 'u1', kind: 'account', title: 'Hi' })),
      ).rejects.toThrow('hook failed');
      expect(await count()).toBe(0);
      expect(published).toHaveLength(0);
    });

    it('does not call onNotify when every channel is off', async () => {
      const s = service();
      await s.updatePreferences('u1', [{ kind: 'system', inApp: false, email: false }]);
      await db.transaction((tx) => s.notify(tx, { userId: 'u1', kind: 'system', title: 'Quiet' }));
      expect(hooked).toHaveLength(0);
      expect(await count()).toBe(0);
    });
  });
}

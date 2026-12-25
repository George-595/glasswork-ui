import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../db/migrate.ts';
import { openTestDb, TEST_TARGETS, type TestDb } from '../db/test-databases.ts';
import type { DbExecutor } from '../db/types.ts';
import { memoryRateStore } from '../limits/index.ts';
import {
  type AgentRevoker,
  createPlatformRepositories,
  type Notifier,
  type Outbox,
  PLATFORM_MIGRATIONS,
} from '../platform/index.ts';
import { AuthError } from './errors.ts';
import {
  createAccountService,
  createAuthService,
  createCredentialsService,
  createTokenService,
} from './index.ts';
import { hashPassword } from './passwords.ts';

/* Account and credential flows: a password change, a reset and "sign out the others" cut off the
   person's agents twice (`durably`, in the transaction, and `revokeAll`, after the commit), and
   the policy, the wrong-password limit and the same-time forgot-password answer hold. */

const NOW = new Date('2026-12-16T10:00:00.000Z');
const OLD = 'correct horse battery staple';
const FRESH = 'quiet-harbour-lamp-4721';

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`account and credentials (${target.driver})`, () => {
    let t: TestDb;
    let events: string[];
    let mail: string[];
    let slept: number[];
    let pending: { tx: DbExecutor; reason: string }[];

    beforeAll(async () => {
      t = await openTestDb(target, {});
      await migrate(t.db, [{ namespace: 'platform', migrations: PLATFORM_MIGRATIONS }]);
    });
    afterAll(async () => {
      await t.close();
    });
    beforeEach(async () => {
      for (const table of ['audit_events', 'auth_tokens', 'sessions', 'users']) {
        await t.db.execute(`DELETE FROM ${table}`);
      }
      await createPlatformRepositories(t.db).users.insert(
        {
          id: 'u1',
          name: 'Una',
          email: 'una@example.test',
          role: 'editor',
          status: 'active',
          team: 'x',
          createdAt: NOW.toISOString(),
          lastActiveAt: NOW.toISOString(),
        },
        await hashPassword(OLD),
      );
      events = [];
      mail = [];
      slept = [];
      pending = [];
    });

    const agents: AgentRevoker = {
      durably: async (tx, userId, reason) => {
        pending.push({ tx, reason });
        events.push(`durably:${userId}:${reason}`);
      },
      revokeAll: async (userId, reason) => {
        events.push(`revokeAll:${userId}:${reason}`);
      },
    };
    const outbox: Outbox = { sendEmail: async (_tx, m) => void mail.push(m.template) };
    const notifier: Notifier = {
      notify: async () => undefined,
      notifyAdmins: async () => undefined,
    };
    const limits = () => memoryRateStore({ now: () => NOW });
    const auth = () =>
      createAuthService(t.db, { sessionTtlHours: 24, limits: limits(), now: () => NOW, notifier });
    const account = (over: { maxWrongPasswords?: number } = {}) =>
      createAccountService({
        db: t.db,
        limits: limits(),
        outbox,
        notifier,
        agents,
        now: () => NOW,
        ...over,
      });
    const credentials = (
      over: {
        tuning?: { forgotPerEmail?: number; forgotPerIp?: number; tokenPerIp?: number };
      } = {},
    ) =>
      createCredentialsService({
        db: t.db,
        limits: limits(),
        tokens: createTokenService({ now: () => NOW }),
        startSession: auth().startSession,
        appBaseUrl: 'http://localhost:5173',
        outbox,
        notifier,
        agents,
        now: () => NOW,
        forgotMinMs: 300,
        sleep: async (ms) => void slept.push(ms),
        ...over,
      });
    const liveSessions = async () =>
      Number(
        (
          await t.db.query<{ n: number | string }>(
            'SELECT COUNT(*) AS n FROM sessions WHERE revoked_at IS NULL',
          )
        )[0]?.n,
      );
    const signIn = (ua: string) => auth().login('una@example.test', OLD, '10.0.0.1', ua);
    const refusal = async (p: Promise<unknown>) => {
      const err = await p.then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(AuthError);
      return err as AuthError;
    };

    it('a password change revokes agents durably inside its transaction and again after the commit', async () => {
      const here = await signIn('curl/8');
      await signIn('curl/8');
      await account().changePassword(
        here.user,
        here.token,
        { currentPassword: OLD, newPassword: FRESH },
        '10.0.0.1',
      );
      expect(events).toEqual(['durably:u1:password_changed', 'revokeAll:u1:password_changed']);
      expect(pending[0]?.tx).not.toBe(t.db); // inside the change's own transaction
      expect(await liveSessions()).toBe(1); // this one stays
      expect(mail).toEqual(['password_changed']);
    });

    it('signing out the other sessions revokes agents the same two ways', async () => {
      const here = await signIn('curl/8');
      await signIn('curl/8');
      expect(await account().revokeOthers(here.user, here.token, '10.0.0.1')).toBe(1);
      expect(events).toEqual(['durably:u1:sessions_ended', 'revokeAll:u1:sessions_ended']);
      expect(pending[0]?.tx).not.toBe(t.db);
      expect(await liveSessions()).toBe(1);
    });

    it('a password reset revokes agents the same two ways, ends every session and signs this browser in fresh', async () => {
      await signIn('curl/8');
      await signIn('curl/8');
      const tokens = createTokenService({ now: () => NOW });
      const issued = await t.db.transaction((tx) => tokens.issue(tx, 'u1', 'password_reset'));
      const result = await credentials().resetPassword(
        { token: issued.token, password: FRESH },
        '10.0.0.9',
        'curl/8',
      );
      expect(events).toEqual(['durably:u1:password_reset', 'revokeAll:u1:password_reset']);
      expect(pending[0]?.tx).not.toBe(t.db);
      expect(await liveSessions()).toBe(1);
      expect(result.user).toMatchObject({ id: 'u1', actingRole: null });
      expect(result.user.effectiveRole).toBe(result.user.realRole);
      expect(mail).toEqual(['password_changed']);
      // the link is spent
      expect(
        (
          await refusal(
            credentials().resetPassword(
              { token: issued.token, password: FRESH },
              '10.0.0.9',
              'curl/8',
            ),
          )
        ).code,
      ).toBe('invalid_token');
    });

    it('a rejected new password revokes nothing', async () => {
      const here = await signIn('curl/8');
      const err = await refusal(
        account().changePassword(
          here.user,
          here.token,
          { currentPassword: OLD, newPassword: 'password123' },
          '10.0.0.1',
        ),
      );
      expect([err.code, err.field]).toEqual(['password_common', 'newPassword']);
      expect(events).toEqual([]);
    });

    it('wrong current passwords are counted per person and the limit answers 429-style', async () => {
      const here = await signIn('curl/8');
      const a = account({ maxWrongPasswords: 2 });
      for (let i = 0; i < 2; i++) {
        const err = await refusal(
          a.changePassword(
            here.user,
            here.token,
            { currentPassword: 'wrong guess here', newPassword: FRESH },
            '10.0.0.1',
          ),
        );
        expect(err.code).toBe('incorrect_password');
      }
      const err = await refusal(
        a.changePassword(
          here.user,
          here.token,
          { currentPassword: OLD, newPassword: FRESH },
          '10.0.0.1',
        ),
      );
      expect([err.kind, err.code]).toEqual(['rate_limited', 'too_many_attempts']);
    });

    it('forgot-password takes the floor for a known and an unknown address alike, and queues mail only for the known one', async () => {
      const c = credentials();
      await c.forgotPassword('una@example.test', '10.0.0.1');
      await c.forgotPassword('nobody@example.test', '10.0.0.1');
      expect(slept).toEqual([300, 300]);
      expect(mail).toEqual(['password_reset']);
    });

    it('forgot-password is limited per email without telling whether the address has an account', async () => {
      const c = credentials({ tuning: { forgotPerEmail: 1 } });
      for (const email of ['una@example.test', 'nobody@example.test']) {
        await c.forgotPassword(email, '10.0.0.1');
        expect((await refusal(c.forgotPassword(email, '10.0.0.2'))).code).toBe('too_many_attempts');
      }
    });

    it('counts one home on IPv6 as one address for reset requests and for guessing links', async () => {
      const c = credentials({ tuning: { forgotPerIp: 1, tokenPerIp: 1 } });
      await c.forgotPassword('a@example.test', '2001:db8:1:2::1');
      const again = c.forgotPassword('b@example.test', '2001:db8:1:2::2');
      expect((await refusal(again)).code).toBe('too_many_attempts');
      await c.forgotPassword('b@example.test', '2001:db8:1:3::1');

      const first = (await refusal(c.inviteInfo('no-such-link', '2001:db8:1:2::1'))).code;
      expect(first).not.toBe('too_many_attempts');
      const next = c.inviteInfo('no-such-link', '2001:db8:1:2::2');
      expect((await refusal(next)).code).toBe('too_many_attempts');
    });
  });
}

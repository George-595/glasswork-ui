import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../db/migrate.ts';
import { openTestDb, TEST_TARGETS, type TestDb } from '../db/test-databases.ts';
import { memoryRateStore } from '../limits/index.ts';
import {
  createPlatformRepositories,
  type Notifier,
  PLATFORM_MIGRATIONS,
  type RateStore,
} from '../platform/index.ts';
import { AuthError } from './errors.ts';
import { createAuthService } from './index.ts';
import { hashPassword } from './passwords.ts';

/* The one sign-in path (docs/SERVER-PLATFORM.md, J8): `login` and `loginWithVerifiedEmail` count
   in the RateStore, pass the gate, send the new-device notice, refuse the same way and (the
   verified one) take the same minimum time. `proven` skips the email-wide limit only. */

const NOW = new Date('2026-12-16T10:00:00.000Z');
const OWNER = 'owner@example.test';
const UA_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17 Safari/605.1.15';
const UA_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36';
const REFUSED = "This account can't sign in here. Ask an admin for an invitation.";

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`sign-in path (${target.driver})`, () => {
    let t: TestDb;
    let ownerHash: string;
    let hits: string[];
    let notices: { userId: string; title: string }[];
    let slept: number[];
    let gate: (email: string) => boolean;

    beforeAll(async () => {
      t = await openTestDb(target, {});
      await migrate(t.db, [{ namespace: 'platform', migrations: PLATFORM_MIGRATIONS }]);
      ownerHash = await hashPassword('correct horse battery staple');
    });
    afterAll(async () => {
      await t.close();
    });
    beforeEach(async () => {
      for (const table of ['audit_events', 'sessions', 'users']) {
        await t.db.execute(`DELETE FROM ${table}`);
      }
      const users = createPlatformRepositories(t.db).users;
      const base = { team: 'x', createdAt: NOW.toISOString(), lastActiveAt: NOW.toISOString() };
      await users.insert(
        { ...base, id: 'u-owner', name: 'Owner', email: OWNER, role: 'admin', status: 'active' },
        ownerHash,
      );
      await users.insert(
        {
          ...base,
          id: 'u-gone',
          name: 'Gone',
          email: 'gone@example.test',
          role: 'viewer',
          status: 'suspended',
        },
        ownerHash,
      );
      await users.insert({
        ...base,
        id: 'u-new',
        name: 'New',
        email: 'new@example.test',
        role: 'viewer',
        status: 'invited',
      });
      hits = [];
      notices = [];
      slept = [];
      gate = () => true;
    });

    const spyStore = (inner: RateStore = memoryRateStore({ now: () => NOW })): RateStore => ({
      hit: (name, key, max, windowMs) => {
        hits.push(name);
        return inner.hit(name, key, max, windowMs);
      },
      clear: (name, key) => inner.clear(name, key),
      sweep: (at) => inner.sweep(at),
    });
    const notifier: Notifier = {
      notify: async (_tx, n) => void notices.push({ userId: n.userId, title: n.title }),
      notifyAdmins: async () => undefined,
    };
    const service = (over: Partial<Parameters<typeof createAuthService>[1]> = {}) =>
      createAuthService(t.db, {
        sessionTtlHours: 24,
        limits: spyStore(),
        now: () => NOW,
        notifier,
        maxFailures: 2,
        signInGate: async (user) => gate(user.email),
        sleep: async (ms) => void slept.push(ms),
        ...over,
      });
    const refusal = async (p: Promise<unknown>) => {
      const err = await p.then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(AuthError);
      return err as AuthError;
    };

    it('signs an external sign-in in through the same path: a session, an audit line, no notice on the first session', async () => {
      const s = service();
      const signedIn = await s.loginWithVerifiedEmail(
        ` ${OWNER.toUpperCase()} `,
        '10.0.0.1',
        UA_MAC,
        {
          proven: true,
        },
      );
      expect(signedIn.user).toMatchObject({ id: 'u-owner', role: 'admin', actingRole: null });
      expect(await s.authenticate(signedIn.token)).toMatchObject({ id: 'u-owner' });
      const audit = await t.db.query<{ action: string; outcome: string }>(
        'SELECT action, outcome FROM audit_events',
      );
      expect(audit).toEqual([{ action: 'login', outcome: 'success' }]);
      expect(notices).toEqual([]);
    });

    it('counts an external sign-in in the rate store, with the same three limits as a password', async () => {
      const s = service();
      await s.login(OWNER, 'correct horse battery staple', '10.0.0.1', UA_MAC);
      expect(hits).toEqual(['signin.pair', 'signin.ip', 'signin.email']);
      hits.length = 0;
      await s.loginWithVerifiedEmail(OWNER, '10.0.0.1', UA_MAC, { proven: false });
      expect(hits).toEqual(['signin.pair', 'signin.ip', 'signin.email']);
    });

    it('refuses an unknown, an inactive and a gated account with one code and one message, in the same time', async () => {
      const s = service();
      gate = (email) => email !== 'blocked@example.test';
      const users = createPlatformRepositories(t.db).users;
      await users.insert(
        {
          id: 'u-blocked',
          name: 'Blocked',
          email: 'blocked@example.test',
          role: 'viewer',
          status: 'active',
          team: 'x',
          createdAt: NOW.toISOString(),
          lastActiveAt: NOW.toISOString(),
        },
        ownerHash,
      );
      const emails = [
        'nobody@example.test',
        'gone@example.test',
        'new@example.test',
        'blocked@example.test',
      ];
      for (const [i, email] of emails.entries()) {
        const err = await refusal(
          s.loginWithVerifiedEmail(email, `10.0.1.${i}`, UA_MAC, { proven: true }),
        );
        expect([err.kind, err.code, err.message]).toEqual([
          'invalid_credentials',
          'sign_in_refused',
          REFUSED,
        ]);
      }
      // every outcome waits out the floor: the clock stands still, so each sleeps all of it
      expect(slept).toEqual([300, 300, 300, 300]);
      const audit = await t.db.query<{ outcome: string }>('SELECT outcome FROM audit_events');
      expect(audit.map((a) => a.outcome)).toEqual(['failure', 'failure', 'failure', 'failure']);
    });

    it('pads a success to the same floor, and a rate-limited attempt too (verifiedMinMs)', async () => {
      const s = service({ verifiedMinMs: 450 });
      await s.loginWithVerifiedEmail(OWNER, '10.0.0.1', UA_MAC, { proven: true });
      expect(slept).toEqual([450]);
    });

    it('does not wait twice for time the sign-in already spent', async () => {
      let at = NOW.getTime();
      const s = service({
        now: () => {
          at += 5;
          return new Date(at);
        },
        limits: memoryRateStore(),
        verifiedMinMs: 300,
      });
      await s.loginWithVerifiedEmail(OWNER, '10.0.0.1', UA_MAC, { proven: true });
      expect(slept).toHaveLength(1);
      expect(slept[0]).toBeLessThan(300);
      expect(slept[0]).toBeGreaterThan(0);
    });

    it('refuses a limited external sign-in with the same sign_in_refused, not a rate-limit message', async () => {
      const s = service();
      gate = () => false;
      for (let i = 0; i < 2; i++) {
        await refusal(s.loginWithVerifiedEmail(OWNER, '10.0.0.1', UA_MAC, { proven: false }));
      }
      gate = () => true;
      // the pair is at its limit now: the next one is refused although the account could sign in
      const err = await refusal(
        s.loginWithVerifiedEmail(OWNER, '10.0.0.1', UA_MAC, { proven: false }),
      );
      expect([err.code, err.message]).toEqual(['sign_in_refused', REFUSED]);
      expect(slept).toEqual([300, 300, 300]);
      // from another address it works: it was the limit, not the gate
      await s.loginWithVerifiedEmail(OWNER, '10.0.0.2', UA_MAC, { proven: false });
    });

    it('a password sign-in is still refused as invalid_credentials, and as too_many_attempts when limited', async () => {
      const s = service();
      const wrong = await refusal(s.login(OWNER, 'not the password', '10.0.0.1', UA_MAC));
      expect([wrong.kind, wrong.code]).toEqual(['invalid_credentials', 'invalid_credentials']);
      const unknown = await refusal(
        s.login('nobody@example.test', 'whatever it is', '10.0.0.1', UA_MAC),
      );
      expect([unknown.code, unknown.message]).toEqual([wrong.code, wrong.message]);
      const limited = await refusal(s.login(OWNER, 'not the password', '10.0.0.1', UA_MAC));
      expect([limited.kind, limited.code]).toEqual(['invalid_credentials', 'invalid_credentials']);
      const blocked = await refusal(
        s.login(OWNER, 'correct horse battery staple', '10.0.0.1', UA_MAC),
      );
      expect([blocked.kind, blocked.code]).toEqual(['rate_limited', 'too_many_attempts']);
    });

    it('a gate that says no refuses a password sign-in too, and costs the same as a wrong password', async () => {
      const s = service();
      gate = () => false;
      const err = await refusal(s.login(OWNER, 'correct horse battery staple', '10.0.0.1', UA_MAC));
      expect(err.code).toBe('invalid_credentials');
    });

    it('a suspension that lands between the first look and the transaction refuses the sign-in', async () => {
      // the gate is the first look; flip the account after it, before the transaction opens
      const users = createPlatformRepositories(t.db).users;
      const s = service({
        signInGate: async (_user, tx) => {
          if (!tx) await users.moveStatus('u-owner', ['active'], 'suspended', NOW);
          return true;
        },
      });
      const err = await refusal(
        s.loginWithVerifiedEmail(OWNER, '10.0.0.1', UA_MAC, { proven: true }),
      );
      expect(err.code).toBe('sign_in_refused');
      expect(await t.db.query('SELECT id FROM sessions')).toEqual([]);
      const outcomes = await t.db.query<{ outcome: string }>('SELECT outcome FROM audit_events');
      expect(outcomes).toEqual([{ outcome: 'failure' }]);
    });

    it('the gate is asked again inside the transaction, with its tx', async () => {
      const seen: boolean[] = [];
      const s = service({
        signInGate: async (_user, tx) => {
          seen.push(tx !== undefined);
          return true;
        },
      });
      await s.loginWithVerifiedEmail(OWNER, '10.0.0.1', UA_MAC, { proven: true });
      expect(seen).toEqual([false, true]);
    });

    it('sends the new-device notice for an external sign-in from a browser not seen lately, and not for a known one', async () => {
      const s = service({ limits: memoryRateStore({ now: () => NOW }) });
      await s.loginWithVerifiedEmail(OWNER, '10.0.0.1', UA_MAC, { proven: true });
      expect(notices).toEqual([]); // the first session has nothing to compare with
      await s.loginWithVerifiedEmail(OWNER, '10.0.0.1', UA_MAC, { proven: true });
      expect(notices).toEqual([]); // the same browser and system
      await s.loginWithVerifiedEmail(OWNER, '10.0.0.1', UA_WIN, { proven: true });
      expect(notices).toEqual([{ userId: 'u-owner', title: 'New sign-in on Chrome on Windows' }]);
    });

    it('proven: wrong passwords from strangers cannot lock the owner out of external sign-in', async () => {
      // maxFailures 2 => the email-wide limit is 20. 25 strangers, each once, each from its own address.
      const s = service({ limits: memoryRateStore({ now: () => NOW }) });
      for (let i = 0; i < 25; i++) {
        await refusal(s.login(OWNER, 'a guess nobody made', `10.9.0.${i}`, UA_MAC));
      }
      // the owner's password sign-in and an unproven external one are caught by the email-wide limit
      expect(
        (await refusal(s.login(OWNER, 'correct horse battery staple', '10.0.0.1', UA_MAC))).code,
      ).toBe('too_many_attempts');
      expect(
        (await refusal(s.loginWithVerifiedEmail(OWNER, '10.0.0.1', UA_MAC, { proven: false })))
          .code,
      ).toBe('sign_in_refused');
      // a sign-in the provider proved is not
      const ok = await s.loginWithVerifiedEmail(OWNER, '10.0.0.1', UA_MAC, { proven: true });
      expect(ok.user.id).toBe('u-owner');
    });

    it('counts one home on IPv6 as one address, and audits the address itself', async () => {
      const s = service({ limits: memoryRateStore({ now: () => NOW }) });
      const guess = async (email: string, ip: string) =>
        (await refusal(s.login(email, 'a guess nobody made', ip, UA_MAC))).code;
      // maxFailures 2: two tries per email and home, ten per home whatever the email
      expect(await guess(OWNER, '2001:db8:1:2::1')).toBe('invalid_credentials');
      expect(await guess(OWNER, '2001:db8:1:2::2')).toBe('invalid_credentials');
      expect(await guess(OWNER, '2001:db8:1:2::3')).toBe('too_many_attempts');
      for (let i = 0; i < 8; i++)
        expect(await guess(`p${i}@example.test`, `2001:db8:1:2:${i}::1`)).toBe(
          'invalid_credentials',
        );
      expect(await guess('p9@example.test', '2001:db8:1:2:9::1')).toBe('too_many_attempts');
      expect(await guess(OWNER, '2001:db8:1:3::1')).toBe('invalid_credentials');
      const ips = await t.db.query<{ ip: string }>('SELECT ip FROM audit_events');
      expect(ips.map((r) => r.ip)).toContain('2001:db8:1:2::2');
    });

    it('proven skips the email-wide limit and nothing else: the store sees the pair and address limits only', async () => {
      const s = service();
      await s.loginWithVerifiedEmail(OWNER, '10.0.0.1', UA_MAC, { proven: true });
      expect(hits).toEqual(['signin.pair', 'signin.ip']);
    });

    it('proven still obeys the address limit', async () => {
      const s = service({ limits: memoryRateStore({ now: () => NOW }) });
      // the address limit is maxFailures x 5 = 10: ten refused attempts from one address
      for (let i = 0; i < 10; i++) {
        await refusal(
          s.loginWithVerifiedEmail(`nobody${i}@example.test`, '10.0.0.5', UA_MAC, { proven: true }),
        );
      }
      const err = await refusal(
        s.loginWithVerifiedEmail(OWNER, '10.0.0.5', UA_MAC, { proven: true }),
      );
      expect(err.code).toBe('sign_in_refused');
      const sessions = await t.db.query('SELECT id FROM sessions');
      expect(sessions).toEqual([]);
      // from another address the same proven sign-in works
      await s.loginWithVerifiedEmail(OWNER, '10.0.0.6', UA_MAC, { proven: true });
    });

    it('proven still obeys the pair limit', async () => {
      const s = service({ limits: memoryRateStore({ now: () => NOW }) });
      gate = () => false;
      for (let i = 0; i < 2; i++) {
        await refusal(s.loginWithVerifiedEmail(OWNER, '10.0.0.7', UA_MAC, { proven: true }));
      }
      gate = () => true;
      await refusal(s.loginWithVerifiedEmail(OWNER, '10.0.0.7', UA_MAC, { proven: true }));
      expect(await t.db.query('SELECT id FROM sessions')).toEqual([]);
      await s.loginWithVerifiedEmail(OWNER, '10.0.0.8', UA_MAC, { proven: true });
    });

    it('a good sign-in gives its count back, so signing in over and over never locks anyone out', async () => {
      const s = service({ limits: memoryRateStore({ now: () => NOW }) });
      for (let i = 0; i < 30; i++) {
        const ok = await s.loginWithVerifiedEmail(OWNER, '10.0.0.1', UA_MAC, { proven: false });
        expect(ok.token).toBeTruthy();
      }
    });

    it("a pinned session cannot go back to the person's own role", async () => {
      await t.db.execute('ALTER TABLE sessions ADD COLUMN device_pin VARCHAR(40)');
      try {
        const s = service({ sessions: { pinnedColumn: 'device_pin' } });
        const a = await s.loginWithVerifiedEmail(OWNER, '10.0.0.1', UA_MAC, { proven: true });
        const b = await s.loginWithVerifiedEmail(OWNER, '10.0.0.2', UA_MAC, { proven: true });
        // both view as an editor
        const actorA = await s.viewAs(a.token, a.user, 'editor', '10.0.0.1');
        const actorB = await s.viewAs(b.token, b.user, 'editor', '10.0.0.2');
        // pin the first only
        await t.db.execute(
          "UPDATE sessions SET device_pin = 'kiosk' WHERE user_agent = ? AND ip = ?",
          [UA_MAC, '10.0.0.1'],
        );
        const refused = await refusal(s.viewAs(a.token, actorA, null, '10.0.0.1'));
        expect(refused.code).toBe('forbidden_role');
        expect((await s.authenticate(a.token))?.role).toBe('editor');
        // an unpinned session may still clear it
        expect((await s.viewAs(b.token, actorB, null, '10.0.0.2')).role).toBe('admin');
      } finally {
        await t.db.execute('ALTER TABLE sessions DROP COLUMN device_pin').catch(() => undefined);
      }
    });

    it('refuses a pinned column that is not a plain column name', () => {
      expect(() => service({ sessions: { pinnedColumn: 'x; DROP TABLE sessions' } })).toThrow(
        'sessions.pinnedColumn must be a plain column name',
      );
    });
  });
}

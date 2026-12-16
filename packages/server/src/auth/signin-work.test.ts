import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrate } from '../db/migrate.ts';
import { openTestDb, TEST_TARGETS, type TestDb } from '../db/test-databases.ts';
import type { DbClient } from '../db/types.ts';
import { memoryRateStore } from '../limits/index.ts';
import { createPlatformRepositories, PLATFORM_MIGRATIONS } from '../platform/index.ts';

/* The slow, constant-time work of a sign-in: scrypt never runs inside a transaction (SQLite has
   one connection, so a held transaction would stall every other request for its length), and an
   unknown, an inactive and a wrong-password account all cost one scrypt, so the time does not say
   which. */

const state = vi.hoisted(() => ({
  inTx: false,
  calls: [] as { fn: 'verify' | 'burn'; inTx: boolean }[],
}));

vi.mock('./passwords.ts', async (original) => {
  const real = await original<typeof import('./passwords.ts')>();
  return {
    ...real,
    verifyPassword: async (password: string, stored: string) => {
      state.calls.push({ fn: 'verify', inTx: state.inTx });
      return real.verifyPassword(password, stored);
    },
    burnPasswordCheck: async (password: string) => {
      state.calls.push({ fn: 'burn', inTx: state.inTx });
      return real.burnPasswordCheck(password);
    },
  };
});

const { createAuthService } = await import('./auth.ts');
const { hashPassword } = await import('./passwords.ts');

const NOW = new Date('2026-12-16T10:00:00.000Z');
const target = TEST_TARGETS[0];
if (!target) throw new Error('no test target');

describe('sign-in work', () => {
  let t: TestDb;
  let db: DbClient;
  beforeAll(async () => {
    t = await openTestDb(target, {});
    await migrate(t.db, [{ namespace: 'platform', migrations: PLATFORM_MIGRATIONS }]);
    // the same client, with the transaction marked for as long as it is open
    db = {
      ...t.db,
      driver: t.db.driver,
      transaction: async (fn) => {
        return t.db.transaction(async (tx) => {
          state.inTx = true;
          try {
            return await fn(tx);
          } finally {
            state.inTx = false;
          }
        });
      },
    } as DbClient;
    const hash = await hashPassword('correct horse battery staple');
    const users = createPlatformRepositories(t.db).users;
    const base = { team: 'x', createdAt: NOW.toISOString(), lastActiveAt: NOW.toISOString() };
    await users.insert(
      {
        ...base,
        id: 'u1',
        name: 'One',
        email: 'one@example.test',
        role: 'viewer',
        status: 'active',
      },
      hash,
    );
    await users.insert(
      {
        ...base,
        id: 'u2',
        name: 'Two',
        email: 'two@example.test',
        role: 'viewer',
        status: 'suspended',
      },
      hash,
    );
  });
  afterAll(async () => {
    await t.close();
  });

  it('checks the password before the transaction opens, and an unknown or inactive account burns one check too', async () => {
    const s = createAuthService(db, {
      sessionTtlHours: 1,
      limits: memoryRateStore({ now: () => NOW }),
      now: () => NOW,
    });
    const tries = [
      ['one@example.test', 'correct horse battery staple'], // known, right: a real check, then a session
      ['one@example.test', 'a wrong password entirely'], // known, wrong: a real check
      ['two@example.test', 'correct horse battery staple'], // suspended: a burned check
      ['nobody@example.test', 'correct horse battery staple'], // unknown: a burned check
    ] as const;
    for (const [email, password] of tries) {
      state.calls.length = 0;
      await s.login(email, password, '10.0.0.1', 'curl/8').catch(() => undefined);
      expect(state.calls).toHaveLength(1); // always exactly one scrypt
      expect(state.calls[0]?.inTx).toBe(false);
    }
    state.calls.length = 0;
    await s.login('two@example.test', 'x'.repeat(12), '10.0.0.2', 'curl/8').catch(() => undefined);
    await s
      .login('nobody@example.test', 'x'.repeat(12), '10.0.0.3', 'curl/8')
      .catch(() => undefined);
    expect(state.calls.map((c) => c.fn)).toEqual(['burn', 'burn']);
  });
});

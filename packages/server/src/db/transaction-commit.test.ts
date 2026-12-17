import { describe, expect, it, vi } from 'vitest';
import { createMysqlClient } from './mysql.ts';
import { createPostgresClient } from './postgres.ts';
import type { DbExecutor } from './types.ts';

const { begin, commit, execute, rollback } = vi.hoisted(() => ({
  begin: vi.fn<() => Promise<void>>(),
  commit: vi.fn<() => Promise<void>>(),
  execute: vi.fn<() => Promise<unknown>>(),
  rollback: vi.fn<() => Promise<void>>(),
}));

vi.mock('pg', () => ({
  default: {
    Pool: class {
      on() {}
      async connect() {
        return {
          query(sql: string) {
            if (sql === 'BEGIN') return begin();
            if (sql === 'COMMIT') return commit();
            if (sql === 'ROLLBACK') return rollback();
            return execute();
          },
          release() {},
        };
      }
    },
  },
}));

vi.mock('mysql2/promise', () => ({
  default: {
    createPool: () => ({
      getConnection: async () => ({
        beginTransaction: begin,
        commit,
        execute,
        rollback,
        release() {},
      }),
    }),
  },
}));

describe.each([
  ['postgres', () => createPostgresClient('postgres://test')],
  ['mysql', () => createMysqlClient('mysql://test')],
] as const)('commit arbitration on %s', (driver, client) => {
  it('rolls back instead of dispatching COMMIT if the callback cancels', async () => {
    vi.clearAllMocks();
    const db = await client();
    const ctl = new AbortController();
    const reason = new Error('cancel before commit');
    await expect(
      db.transaction(
        async () => {
          ctl.abort(reason);
          return 'ok';
        },
        { signal: ctl.signal },
      ),
    ).rejects.toBe(reason);
    expect(commit).not.toHaveBeenCalled();
    expect(rollback).toHaveBeenCalledOnce();
  });

  it('seals the transaction before sending COMMIT, whose acknowledgment decides its outcome', async () => {
    vi.clearAllMocks();
    const db = await client();
    const ctl = new AbortController();
    let submit = () => {};
    const submitted = new Promise<void>((resolve) => {
      submit = resolve;
    });
    let acknowledge = () => {};
    const acknowledged = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    commit.mockImplementationOnce(() => {
      submit();
      return acknowledged;
    });
    execute.mockResolvedValueOnce(driver === 'mysql' ? [[]] : { rows: [] });
    let kept: DbExecutor | undefined;
    const tx = db.transaction(
      async (executor) => {
        kept = executor;
        return 'ok';
      },
      { signal: ctl.signal },
    );
    await submitted;
    try {
      await expect(kept?.query('SELECT 1')).rejects.toThrow('transaction is over');
      expect(execute).not.toHaveBeenCalled();
      ctl.abort(new Error('cancel after submission'));
    } finally {
      acknowledge();
      await tx;
    }
    await expect(tx).resolves.toBe('ok');
    expect(rollback).not.toHaveBeenCalled();
  });
});

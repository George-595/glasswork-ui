import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { DbQueryError } from './errors.ts';
import { createDbClient } from './index.ts';
import type { DbClient } from './types.ts';

async function memoryDb(): Promise<DbClient> {
  const db = await createDbClient('sqlite::memory:');
  await db.execute(
    'CREATE TABLE item (id INTEGER PRIMARY KEY, name TEXT NOT NULL, active INTEGER, seen TEXT)',
  );
  return db;
}

describe('sqlite client', () => {
  it('enables fullfsync and truncates the WAL before closing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'server-sqlite-'));
    const file = join(root, 'home.db');
    const db = await createDbClient(`sqlite://${file}`);
    const reader = new DatabaseSync(file);
    try {
      expect(await db.query('PRAGMA checkpoint_fullfsync')).toEqual([{ checkpoint_fullfsync: 1 }]);
      await db.execute('CREATE TABLE example (id INTEGER)');
      reader.prepare('SELECT * FROM example').all();
      expect((await stat(`${file}-wal`)).size).toBeGreaterThan(0);
      await db.close();
      expect((await stat(`${file}-wal`)).size).toBe(0);
    } finally {
      reader.close();
      await db.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    { code: 'EIO' },
    { code: 'ENXIO' },
    { code: 'ENODEV' },
    { code: 'ERR_SQLITE_ERROR', errcode: 778 },
  ])('reports a database write failure before its rejection ($code)', async (code) => {
    const onIoError = vi.fn<(err: unknown) => void>();
    const db = await createDbClient('sqlite::memory:', { onIoError });
    await db.execute('CREATE TABLE example (id INTEGER)');
    const error = Object.assign(new Error('write failure'), code);
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementationOnce(() => {
      throw error;
    });
    try {
      const reported = vi.fn<() => void>();
      onIoError.mockImplementation(reported);
      const rejected = vi.fn<(err: unknown) => void>();
      await db.execute('INSERT INTO example VALUES (1)').catch(rejected);
      expect(onIoError).toHaveBeenCalledExactlyOnceWith(error);
      expect(reported).toHaveBeenCalledBefore(rejected);
      expect(rejected).toHaveBeenCalledWith(expect.objectContaining({ cause: error }));
    } finally {
      prepare.mockRestore();
      await db.close();
    }
  });

  it('reports its driver', async () => {
    const db = await memoryDb();
    expect(db.driver).toBe('sqlite');
    await db.close();
  });

  it('inserts and reads typed rows', async () => {
    const db = await memoryDb();
    const res = await db.execute('INSERT INTO item (name) VALUES (?)', ['apple']);
    expect(res.rowsAffected).toBe(1);
    expect(res.lastInsertId).toBe(1);

    const rows = await db.query<{ id: number; name: string }>('SELECT id, name FROM item');
    expect(rows).toEqual([{ id: 1, name: 'apple' }]);
    await db.close();
  });

  it('reports rowsAffected for update and delete', async () => {
    const db = await memoryDb();
    await db.execute('INSERT INTO item (name) VALUES (?), (?)', ['a', 'b']);
    expect((await db.execute('UPDATE item SET name = ?', ['z'])).rowsAffected).toBe(2);
    expect((await db.execute('DELETE FROM item WHERE name = ?', ['z'])).rowsAffected).toBe(2);
    await db.close();
  });

  it('stores booleans as 1/0 and Dates as ISO text', async () => {
    const db = await memoryDb();
    const when = new Date('2026-10-11T09:30:00.000Z');
    await db.execute('INSERT INTO item (name, active, seen) VALUES (?, ?, ?)', ['x', true, when]);
    const rows = await db.query<{ active: number; seen: string }>('SELECT active, seen FROM item');
    expect(rows[0]).toEqual({ active: 1, seen: '2026-10-11T09:30:00.000Z' });
    await db.close();
  });

  it('commits a transaction that resolves', async () => {
    const db = await memoryDb();
    await db.transaction(async (tx) => {
      await tx.execute('INSERT INTO item (name) VALUES (?)', ['kept']);
    });
    expect(await db.query('SELECT name FROM item')).toEqual([{ name: 'kept' }]);
    await db.close();
  });

  it('rolls back a transaction that throws and rethrows the error', async () => {
    const db = await memoryDb();
    await expect(
      db.transaction(async (tx) => {
        await tx.execute('INSERT INTO item (name) VALUES (?)', ['gone']);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await db.query('SELECT name FROM item')).toEqual([]);
    await db.close();
  });

  it('wraps a bad statement in DbQueryError without the SQL text', async () => {
    const db = await memoryDb();
    const err = await db.query('SELECT * FROM missing_table').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DbQueryError);
    expect((err as DbQueryError).driver).toBe('sqlite');
    expect((err as DbQueryError).code).toBe('ERR_SQLITE_ERROR');
    expect((err as Error).message).toBe('sqlite query failed (ERR_SQLITE_ERROR)');
    expect((err as Error).message).not.toContain('missing_table');
    await db.close();
  });

  it('answers ping with a latency', async () => {
    const db = await memoryDb();
    const { latencyMs } = await db.ping();
    expect(latencyMs).toBeGreaterThanOrEqual(0);
    await db.close();
  });

  it('refuses queries after close', async () => {
    const db = await memoryDb();
    await db.close();
    await expect(db.query('SELECT 1')).rejects.toBeInstanceOf(DbQueryError);
  });
});

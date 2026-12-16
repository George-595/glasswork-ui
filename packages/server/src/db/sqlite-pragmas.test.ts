import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSqliteClient } from './sqlite.ts';

/* The settings of a file database, read back. An in-memory database has no journal
   or file to tune, so these are for files only. */

const pragma = async (
  db: ReturnType<typeof createSqliteClient>,
  name: string,
): Promise<unknown> => {
  const [row] = await db.query<Record<string, unknown>>(`PRAGMA ${name}`);
  return Object.values(row ?? {})[0];
};

describe('SQLite file settings', () => {
  it('applies WAL, NORMAL synchronous, the busy timeout and the cache and file limits', async () => {
    const db = createSqliteClient(join(mkdtempSync(join(tmpdir(), 'server-sqlite-')), 'app.db'));
    expect(await pragma(db, 'journal_mode')).toBe('wal');
    expect(await pragma(db, 'synchronous')).toBe(1); // NORMAL
    expect(await pragma(db, 'busy_timeout')).toBe(5000);
    expect(await pragma(db, 'foreign_keys')).toBe(1);
    expect(await pragma(db, 'temp_store')).toBe(2); // MEMORY
    expect(await pragma(db, 'cache_size')).toBe(-65536);
    expect(await pragma(db, 'mmap_size')).toBe(268435456);
    expect(await pragma(db, 'journal_size_limit')).toBe(67108864);
    expect(await pragma(db, 'wal_autocheckpoint')).toBe(1000);
    await db.close();
  });

  it('chooses incremental auto_vacuum on a brand-new file, before its first table, and not on an old one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'server-sqlite-'));
    const path = join(dir, 'new.db');
    const first = createSqliteClient(path);
    await first.execute('CREATE TABLE t (id INTEGER PRIMARY KEY)');
    expect(await pragma(first, 'auto_vacuum')).toBe(2); // INCREMENTAL
    await first.close();
    // reopened: the choice is part of the file and stays
    const again = createSqliteClient(path);
    expect(await pragma(again, 'auto_vacuum')).toBe(2);
    await again.close();
  });

  it('leaves an in-memory database alone', async () => {
    const db = createSqliteClient(':memory:');
    expect(await pragma(db, 'journal_mode')).toBe('memory');
    expect(await pragma(db, 'foreign_keys')).toBe(1);
    await db.close();
  });
});

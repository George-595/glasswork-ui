import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  type Stats,
  statSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { DbQueryError } from './errors.ts';
import { createTxGuard } from './transaction-signal.ts';
import type {
  DbClient,
  DbExecutor,
  ExecResult,
  Row,
  SqlParam,
  TransactionOptions,
} from './types.ts';

type NativeParam = string | number | bigint | Uint8Array | null;

export class UnsafeDatabasePath extends Error {}

function withinDatabaseDirectory<T>(
  path: string,
  volume: { root: string; assert(): void },
  open: (file: string, fresh: boolean, verify: () => void) => T,
): T {
  const root = resolve(volume.root);
  const parent = dirname(resolve(path));
  if (parent !== join(root, 'db'))
    throw new UnsafeDatabasePath('Database is outside the storage database directory.');
  const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;
  const original = process.cwd();
  try {
    volume.assert();
    process.chdir(root);
    const mounted = statSync('.');
    volume.assert();
    if (!same(mounted, statSync(root))) throw new UnsafeDatabasePath('Storage root was replaced.');
    try {
      mkdirSync('db', { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const directory = lstatSync('db');
    if (!directory.isDirectory() || directory.dev !== mounted.dev)
      throw new UnsafeDatabasePath('Database directory is not on the verified volume.');
    process.chdir('db');
    const verify = () => {
      volume.assert();
      const current = lstatSync(parent, { throwIfNoEntry: false });
      if (!current?.isDirectory() || !same(directory, current) || !same(directory, statSync('.')))
        throw new UnsafeDatabasePath('Database directory was replaced.');
    };
    verify();
    const name = basename(path);
    let file = lstatSync(name, { throwIfNoEntry: false });
    if (!file) {
      let fd: number;
      try {
        fd = openSync(
          name,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
          0o600,
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST')
          throw new UnsafeDatabasePath('Database file appeared during creation.');
        throw error;
      }
      try {
        file = fstatSync(fd);
      } finally {
        closeSync(fd);
      }
    }
    const identity = file;
    const verifyFile = () => {
      verify();
      const current = lstatSync(name, { throwIfNoEntry: false });
      if (!current?.isFile() || current.dev !== mounted.dev || !same(identity, current))
        throw new UnsafeDatabasePath('Database file is not the verified regular file.');
    };
    verifyFile();
    return open(
      `file:${encodeURIComponent(name)}?mode=rw&nofollow=1`,
      identity.size === 0,
      verifyFile,
    );
  } finally {
    process.chdir(original);
  }
}

/** node:sqlite has no boolean or Date type: booleans become 1/0, dates become ISO text. */
function toNativeParam(p: SqlParam): NativeParam {
  if (typeof p === 'boolean') return p ? 1 : 0;
  if (p instanceof Date) return p.toISOString();
  return p;
}

/** The settings of a file database, applied before any other statement. WAL lets readers run
    beside the writer; NORMAL synchronous is durable across a process crash (a power cut may lose
    the last second, accepted); the cache, mmap and journal limits suit a server that keeps one
    busy database open for years. `auto_vacuum = INCREMENTAL` only takes effect on a
    brand-new file, before its first table, so retention can return space a little at a time. */
function applyFilePragmas(db: DatabaseSync, fresh: boolean): void {
  if (fresh) db.exec('PRAGMA auto_vacuum = INCREMENTAL');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA checkpoint_fullfsync = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA temp_store = MEMORY');
  db.exec('PRAGMA cache_size = -65536');
  db.exec('PRAGMA mmap_size = 268435456');
  db.exec('PRAGMA journal_size_limit = 67108864');
  db.exec('PRAGMA wal_autocheckpoint = 1000');
}

export function isStorageIoError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, errcode } = error as { code?: unknown; errcode?: unknown };
  return (
    code === 'EIO' ||
    code === 'ENXIO' ||
    code === 'ENODEV' ||
    (code === 'ERR_SQLITE_ERROR' && typeof errcode === 'number' && (errcode & 255) === 10)
  );
}

/**
 * Opens a SQLite database with the built-in node:sqlite module. `path` is ':memory:' or a
 * filesystem path; for a file, its parent directory is created if missing.
 */
export interface SqliteOptions {
  /** Told about a storage I/O failure (a disk gone, a full volume), for an alarm. */
  onIoError?: (err: unknown) => void;
  /** Keep the database file inside `<root>/db` of a verified volume: the path, its directory
      and the file are checked (no symlinks, same device, not replaced while opening), and
      `assert()` is the app's own check that the volume is the one it mounted. */
  databaseVolume?: { root: string; assert(): void };
}

export function createSqliteClient(path: string, options?: SqliteOptions): DbClient {
  const report = (err: unknown) => {
    if (isStorageIoError(err)) options?.onIoError?.(err);
  };
  const isFile = path !== ':memory:';
  const volume = isFile ? options?.databaseVolume : undefined;
  let opened: DatabaseSync | undefined;
  const openDatabase = (file: string, fresh: boolean, verify?: () => void) => {
    try {
      opened = verify
        ? new DatabaseSync(file, { enableForeignKeyConstraints: false })
        : new DatabaseSync(file);
    } catch (error) {
      verify?.();
      throw error;
    }
    verify?.();
    const db = opened;
    db.exec('PRAGMA foreign_keys = ON');
    if (isFile) applyFilePragmas(db, fresh);
    verify?.();
    return db;
  };
  let db: DatabaseSync;
  try {
    if (volume) db = withinDatabaseDirectory(path, volume, openDatabase);
    else {
      if (isFile) mkdirSync(dirname(path), { recursive: true });
      db = openDatabase(path, isFile && (!existsSync(path) || statSync(path).size === 0));
    }
  } catch (error) {
    report(error);
    opened?.close();
    throw error;
  }
  const exec = (sql: string) => {
    try {
      db.exec(sql);
    } catch (err) {
      report(err);
      throw err;
    }
  };
  let closed = false;

  // node:sqlite is synchronous, so the lock only orders async callers. A transaction holds
  // it for its whole duration; statements inside the transaction bypass it (see `txExec`).
  let lock: Promise<void> = Promise.resolve();
  const withLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const result = lock.then(fn);
    lock = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  const assertOpen = (): void => {
    if (closed) throw new DbQueryError('sqlite', new Error('database is closed'));
  };

  const runQuery = <T extends Row>(sql: string, params: readonly SqlParam[] = []): T[] => {
    assertOpen();
    try {
      const stmt = db.prepare(sql);
      return stmt.all(...params.map(toNativeParam)) as T[];
    } catch (err) {
      report(err);
      throw new DbQueryError('sqlite', err);
    }
  };

  const runExecute = (sql: string, params: readonly SqlParam[] = []): ExecResult => {
    assertOpen();
    try {
      const result = db.prepare(sql).run(...params.map(toNativeParam));
      return { rowsAffected: Number(result.changes), lastInsertId: result.lastInsertRowid };
    } catch (err) {
      report(err);
      throw new DbQueryError('sqlite', err);
    }
  };

  const txExec: DbExecutor = {
    driver: 'sqlite',
    query: async <T extends Row = Row>(sql: string, params?: readonly SqlParam[]) =>
      runQuery<T>(sql, params),
    execute: async (sql, params) => runExecute(sql, params),
  };

  return {
    driver: 'sqlite',
    async snapshotTo(file) {
      if (!isFile) {
        await withLock(async () => {
          assertOpen();
          await backup(db, file, { rate: 500 });
        });
        return;
      }
      const source = new DatabaseSync(path, { readOnly: true });
      try {
        await backup(source, file, { rate: 500 });
      } finally {
        source.close();
      }
    },
    query: <T extends Row = Row>(sql: string, params?: readonly SqlParam[]) =>
      withLock(async () => runQuery<T>(sql, params)),
    execute: (sql, params) => withLock(async () => runExecute(sql, params)),
    transaction: async <T>(fn: (tx: DbExecutor) => Promise<T>, options?: TransactionOptions) => {
      const signal = options?.signal;
      signal?.throwIfAborted();
      return withLock(async () => {
        signal?.throwIfAborted();
        assertOpen();
        const guard = signal ? createTxGuard(signal) : undefined;
        exec('BEGIN');
        try {
          const out = guard ? await guard.run(() => fn(guard.wrap(txExec))) : await fn(txExec);
          guard?.beginCommit();
          exec('COMMIT');
          return out;
        } catch (err) {
          // fn may already have ended the transaction; keep the original error.
          if (db.isTransaction) {
            try {
              exec('ROLLBACK');
            } catch {
              // Preserve the original failure.
            }
          }
          throw err;
        } finally {
          guard?.end();
        }
      });
    },
    ping: () =>
      withLock(async () => {
        const started = performance.now();
        runQuery('SELECT 1 AS ok');
        return { latencyMs: performance.now() - started };
      }),
    close: () =>
      withLock(async () => {
        if (closed) return;
        closed = true;
        try {
          if (isFile) exec('PRAGMA wal_checkpoint(TRUNCATE)');
        } finally {
          db.close();
        }
      }),
  };
}

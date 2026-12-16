import type { DbClient } from '../db/types.ts';
import { newId } from '../ids.ts';
import type { Logger } from '../log/logger.ts';
import type { RateHit, RateStore } from '../platform/types.ts';
import { bucketOf, LONGEST_WINDOW_MS } from './keys.ts';
import { rateLimitHitsRepository } from './repository.ts';

/* The database store: one budget shared by every instance of a host.

   `hit` inserts the attempt's row first, then counts the bucket's rows in the window, its own
   included. Over `max`, it deletes its own row and refuses, so a refused attempt keeps nothing and
   hammering cannot hold a bucket shut. Each insert is its own autocommit statement and commits
   before its count runs, so of any set of parallel attempts the last to commit counts all of
   them: the limit is never exceeded, on SQLite, Postgres and MySQL alike. Under a burst several
   may be refused that a strict order would have admitted: the safe side.

   Hits go through the root client, never a caller's `tx`, so a rolled-back sign-in keeps its
   count. Count before you open your transaction (on SQLite one connection serves everything, so
   a write through the root client inside a transaction would wait for it forever).

   When the database errors, a limit named in `failOpen` lets the attempt through (logged
   `rate_limit.unavailable` at warn); every other limit refuses. */
export interface DatabaseRateStoreOptions {
  db: DbClient;
  /** Limit names that let an attempt through when the database is down. Default: none. */
  failOpen?: readonly string[];
  now?: () => Date;
  log?: Pick<Logger, 'warn'>;
}

const PASSED: RateHit = { undo: async () => undefined };

export function databaseRateStore(opts: DatabaseRateStoreOptions): RateStore {
  const repo = rateLimitHitsRepository(opts.db);
  const now = opts.now ?? (() => new Date());
  const failOpen = new Set(opts.failOpen ?? []);
  const warn = (name: string, op: string, err: unknown): void =>
    opts.log?.warn('rate_limit.unavailable', {
      name,
      op,
      failOpen: failOpen.has(name),
      error: err instanceof Error ? err.message : String(err),
    });

  return {
    async hit(name, key, max, windowMs): Promise<RateHit | null> {
      const bucket = bucketOf(name, key);
      const id = newId();
      try {
        const at = now();
        await repo.insert(id, bucket, at);
        const n = await repo.countSince(bucket, new Date(at.getTime() - windowMs));
        if (n > max) {
          await repo.deleteById(id);
          return null;
        }
        return {
          undo: async () => {
            try {
              await repo.deleteById(id);
            } catch (err) {
              warn(name, 'undo', err); // the count stays: the safe side
            }
          },
        };
      } catch (err) {
        warn(name, 'hit', err);
        // the row may be there if only the count failed: take it back, if the database allows
        await repo.deleteById(id).catch(() => undefined);
        return failOpen.has(name) ? PASSED : null;
      }
    },
    async clear(name, key) {
      try {
        await repo.deleteBucket(bucketOf(name, key));
      } catch (err) {
        warn(name, 'clear', err);
      }
    },
    async sweep(at) {
      return repo.deleteBefore(new Date(at.getTime() - LONGEST_WINDOW_MS));
    },
  };
}

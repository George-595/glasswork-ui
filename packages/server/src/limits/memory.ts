import { newId } from '../ids.ts';
import type { RateHit, RateStore } from '../platform/types.ts';
import { bucketOf, LONGEST_WINDOW_MS } from './keys.ts';

/* The in-memory store: one process, nothing shared. For tests, local runs and a single-instance
   host. The map is capped (oldest buckets first) so random keys cannot grow it without bound. */
export interface MemoryRateStoreOptions {
  now?: () => Date;
  maxKeys?: number;
}

interface Entry {
  id: string;
  at: number;
}

export function memoryRateStore(opts: MemoryRateStoreOptions = {}): RateStore {
  const now = opts.now ?? (() => new Date());
  const maxKeys = opts.maxKeys ?? 10_000;
  const buckets = new Map<string, Entry[]>();

  const put = (bucket: string, list: Entry[]): void => {
    buckets.delete(bucket); // re-insert so the map stays oldest-touched first
    buckets.set(bucket, list);
    while (buckets.size > maxKeys) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  };

  return {
    async hit(name, key, max, windowMs): Promise<RateHit | null> {
      const bucket = bucketOf(name, key);
      const t = now().getTime();
      const list = (buckets.get(bucket) ?? []).filter((e) => e.at > t - windowMs);
      if (list.length >= max) {
        put(bucket, list);
        return null;
      }
      const entry: Entry = { id: newId(), at: t };
      put(bucket, [...list, entry]);
      return {
        undo: async () => {
          const cur = buckets.get(bucket);
          if (cur)
            put(
              bucket,
              cur.filter((e) => e.id !== entry.id),
            );
        },
      };
    },
    async clear(name, key) {
      buckets.delete(bucketOf(name, key));
    },
    async sweep(at) {
      const cutoff = at.getTime() - LONGEST_WINDOW_MS;
      let removed = 0;
      for (const [bucket, list] of buckets) {
        const keep = list.filter((e) => e.at >= cutoff);
        removed += list.length - keep.length;
        if (keep.length === 0) buckets.delete(bucket);
        else if (keep.length !== list.length) buckets.set(bucket, keep);
      }
      return removed;
    },
  };
}

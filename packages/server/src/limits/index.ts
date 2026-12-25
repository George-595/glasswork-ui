/* @glassyard/server/limits: the rate-limit stores (docs/SERVER-PLATFORM.md, job J7).

   - `RateStore` (from the platform's types): `hit` / `clear` / `sweep`.
   - `memoryRateStore`: one process, for tests and single-instance hosts.
   - `databaseRateStore`: one budget shared by every instance, in `rate_limit_hits`.
   - `createRateLimiter`: the synchronous in-memory counter the uploads use.
   - `visitorKey`: the key for a limit per address, which counts a home's IPv6 block as one. */
export type { RateHit, RateStore } from '../platform/types.ts';
export { createRateLimiter, type RateLimiter, type RateLimiterOptions } from './counter.ts';
export { type DatabaseRateStoreOptions, databaseRateStore } from './database.ts';
export { bucketOf, LONGEST_WINDOW_MS } from './keys.ts';
export { type MemoryRateStoreOptions, memoryRateStore } from './memory.ts';
export { type RateLimitHitsRepository, rateLimitHitsRepository } from './repository.ts';
export { visitorKey } from './visitor.ts';

/* The synchronous in-memory counter for the endpoints that cost something or can be guessed at
   (forgot password, token links, password change, uploads) is `@apps/server/limits`. One process,
   which is what the template runs; the shared `RateStore` (`databaseRateStore`) takes over the
   limits that must hold across instances when the app is wired to it. */
export {
  createRateLimiter,
  type RateLimiter,
  type RateLimiterOptions,
} from '@apps/server/limits';

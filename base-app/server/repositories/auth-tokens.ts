/* The SQL lives in @apps/server/platform (the package owns these tables); this file keeps the
   template's import path. */
export {
  type AuthTokenRecord,
  type AuthTokensRepository,
  authTokensRepository,
  type TokenPurpose,
} from '@apps/server/platform';

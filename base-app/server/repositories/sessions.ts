/* The SQL lives in @apps/server/platform (the package owns these tables); this file keeps the
   template's import path. */
export {
  type SessionRecord,
  type SessionsRepository,
  sessionsRepository,
} from '@apps/server/platform';

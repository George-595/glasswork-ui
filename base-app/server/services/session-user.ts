/* The one place a SessionUser is built from an account ("View as"). The code lives in
   `@apps/server/auth` (read `toSessionUser` there for what `role` means); this file keeps the
   template's import path. */
export { toSessionUser } from '@apps/server/auth';

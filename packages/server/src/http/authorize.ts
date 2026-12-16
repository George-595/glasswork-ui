import { HttpError } from './errors.ts';
import type { AuthorizePolicy } from './types.ts';

/* The default policy, for the levels `public`, `user` and `admin`. Any other level fails
   closed (403): an app that registers more levels passes its own policy. */
export const standardPolicy: AuthorizePolicy = (route, principal) => {
  const level: string = route.auth;
  if (level === 'public') return;
  if (!principal) throw new HttpError(401, 'unauthenticated', 'Sign in to use this.');
  if (level === 'user') return;
  if (level === 'admin' && principal.role === 'admin') return;
  if (level === 'admin') throw new HttpError(403, 'forbidden', 'This needs an admin account.');
  throw new HttpError(403, 'forbidden', 'This route needs a level this server does not know.');
};

import type { Role } from '../shared/api.ts';

/* Tells @apps/server this app's role union, so `Principal.role` is `Role` everywhere the server
   reads it (the package's register.ts explains the pattern). Type-only: nothing runs. */
declare module '@apps/server/register' {
  interface Register {
    role: Role;
  }
}

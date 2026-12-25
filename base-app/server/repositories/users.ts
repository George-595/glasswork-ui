import type {
  AuditEvent as PlatformAuditEvent,
  PlatformRole,
  User as PlatformUser,
} from '@glassyard/server/platform';
import type { AuditEvent, Role, User } from '../../shared/api.ts';

/* The SQL lives in @glassyard/server/platform (the package owns these tables); this file keeps the
   template's import path. */
export { type UsersRepository, usersRepository } from '@glassyard/server/platform';

/* The package declares its own copy of the wire types its repositories return, and shared/api.ts
   keeps its own (it imports nothing). This fails the typecheck the moment the two drift: the
   role vocabulary (a CHECK in every database), the user and the audit event. */
type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type MustBeTrue<T extends true> = T;
export type PlatformWireTypesMatch = [
  MustBeTrue<Same<Role, PlatformRole>>,
  MustBeTrue<Same<User, PlatformUser>>,
  MustBeTrue<Same<AuditEvent, PlatformAuditEvent>>,
];

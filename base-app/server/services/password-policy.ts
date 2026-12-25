import {
  assertPasswordPolicy as assertPackagePolicy,
  checkPasswordPolicy,
  PASSWORD_MAX,
  PASSWORD_MIN,
  type PasswordProblem,
} from '@glassyard/server/auth';
import { createServiceError } from './platform-deps.ts';

/* The one password policy: every place a password is set goes through `assertPasswordPolicy`.
   The rules and the list of common passwords live in `@glassyard/server/auth` (read its
   `password-policy.ts` header); this file adds the app's own name to the blocked words, keeps
   the template's names and signatures, and throws ServiceError. */
export { PASSWORD_MAX, PASSWORD_MIN, type PasswordProblem };

/** The words this app adds to the bundled list: its own name. */
export const EXTRA_BLOCKED_PASSWORDS: readonly string[] = ['baseapp'];

/** What is wrong with a password, or null when it is acceptable. */
export const checkPassword = (password: string, email: string): PasswordProblem | null =>
  checkPasswordPolicy(password, email, { extraBlocked: EXTRA_BLOCKED_PASSWORDS });

/** Throws a 400 ServiceError (code from `PasswordProblem`, `field` for the form) when the
    password is not acceptable. */
export function assertPasswordPolicy(password: string, email: string, field: string): void {
  assertPackagePolicy(password, email, field, {
    extraBlocked: EXTRA_BLOCKED_PASSWORDS,
    createError: createServiceError,
  });
}

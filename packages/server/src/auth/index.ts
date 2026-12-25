/* @glassyard/server/auth: sign-in, sessions, tokens, passwords, the password policy, the credential
   flows (accept an invitation, forgot and reset a password) and the signed-in person's own
   account (docs/SERVER-PLATFORM.md job J8).

   - `createAuthService`: `login` and `loginWithVerifiedEmail` share one path (limits through a
     `RateStore`, a gate, the new-device notice, audit); `authenticate`, `viewAs`, `logout`.
   - `createTokenService`, `createCredentialsService`, `createAccountService`.
   - `hashPassword`, `verifyPassword`, `checkPasswordPolicy`, `assertPasswordPolicy`.
   - `toSessionUser`, `effectiveRole`.
   Every refusal is built by the app's `createError` (default `AuthError`). */
export {
  type AccountDeps,
  type AccountProfile,
  type AccountService,
  type AccountSession,
  createAccountService,
} from './account.ts';
export { type AuthOptions, type AuthService, createAuthService, type SignedIn } from './auth.ts';
export { COMMON_PASSWORDS } from './common-passwords.ts';
export {
  type CredentialsDeps,
  type CredentialsService,
  createCredentialsService,
  formatWhen,
} from './credentials.ts';
export { AuthError, type AuthErrorKind, type CreateAuthError } from './errors.ts';
export {
  assertPasswordPolicy,
  checkPasswordPolicy,
  PASSWORD_MAX,
  PASSWORD_MESSAGES,
  PASSWORD_MIN,
  type PasswordPolicyOptions,
  type PasswordProblem,
} from './password-policy.ts';
export { burnPasswordCheck, hashPassword, verifyPassword } from './passwords.ts';
export {
  canViewAs,
  effectiveRole,
  isPlatformRole,
  ROLE_LABELS,
  type SessionUser,
  toSessionUser,
} from './session-user.ts';
export {
  createTokenService,
  emailLink,
  INVALID_TOKEN_MESSAGE,
  type IssuedToken,
  invalidTokenError,
  sha256Hex,
  TOKEN_TTL_MS,
  TOKEN_TTL_WORDS,
  type TokenService,
  type TokenServiceOptions,
  type ValidToken,
} from './tokens.ts';
export { describeUserAgent } from './user-agent.ts';

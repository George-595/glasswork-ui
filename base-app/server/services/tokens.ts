import {
  createTokenService as createPackageTokenService,
  type TokenService,
} from '@glassyard/server/auth';
import { createServiceError } from './platform-deps.ts';

/* Single-use tokens for the links in invitation and password-reset emails (OWASP ASVS V2.5).
   The service lives in `@glassyard/server/auth` (read its `tokens.ts` header for the rules: 32 random
   bytes, only the SHA-256 stored, one live token per user and purpose, `consume` is one
   conditional UPDATE in the transaction of the action it unlocks); this file makes it throw
   ServiceError. */
export {
  emailLink,
  sha256Hex,
  TOKEN_TTL_MS,
  TOKEN_TTL_WORDS,
  type TokenService,
} from '@glassyard/server/auth';

export interface TokenServiceOptions {
  now?: () => Date;
}

export function createTokenService(opts: TokenServiceOptions = {}): TokenService {
  return createPackageTokenService({ ...opts, createError: createServiceError });
}

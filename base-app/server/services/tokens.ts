import {
  createTokenService as createPackageTokenService,
  emailLink,
  INVALID_TOKEN_MESSAGE,
  type IssuedToken,
  invalidTokenError as invalidPackageTokenError,
  sha256Hex,
  TOKEN_TTL_MS,
  TOKEN_TTL_WORDS,
  type TokenService,
  type ValidToken,
} from '@apps/server/auth';
import type { ServiceError } from './errors.ts';
import { createServiceError } from './platform-deps.ts';

/* Single-use tokens for the links in invitation and password-reset emails (OWASP ASVS V2.5).
   The service lives in `@apps/server/auth` (read its `tokens.ts` header for the rules: 32 random
   bytes, only the SHA-256 stored, one live token per user and purpose, `consume` is one
   conditional UPDATE in the transaction of the action it unlocks); this file keeps the
   template's names and signatures, and throws ServiceError. */
export {
  emailLink,
  INVALID_TOKEN_MESSAGE,
  type IssuedToken,
  sha256Hex,
  TOKEN_TTL_MS,
  TOKEN_TTL_WORDS,
  type TokenService,
  type ValidToken,
};

export function invalidTokenError(): ServiceError {
  return invalidPackageTokenError(createServiceError) as ServiceError;
}

export interface TokenServiceOptions {
  now?: () => Date;
}

export function createTokenService(opts: TokenServiceOptions = {}): TokenService {
  return createPackageTokenService({ ...opts, createError: createServiceError });
}

import {
  createCredentialsService as createPackageCredentials,
  formatWhen,
  type CredentialsDeps as PackageDeps,
} from '@apps/server/auth';
import type { DbClient, DbExecutor } from '@apps/server/db';
import { memoryRateStore, type RateStore } from '@apps/server/limits';
import type { SessionUser } from '../../shared/api.ts';
import type { SignedIn } from './auth.ts';
import { EXTRA_BLOCKED_PASSWORDS } from './password-policy.ts';
import {
  type AgentRevoker,
  createServiceError,
  type Notifier,
  type Outbox,
  type StreamDisconnector,
} from './platform-deps.ts';
import type { TokenService } from './tokens.ts';

/* The credential flows that start from an emailed link or a forgotten password: accepting an
   invitation, asking for a reset link, and using one. The service lives in `@apps/server/auth`
   (read the header of its `credentials.ts` for the security decisions: the same answer and a
   floor on the time for a known and an unknown address, tokens spent in the transaction of the
   change, every session and agent connection ended by a reset); this file keeps the template's
   names and signatures, counts attempts in memory unless given a shared `rateStore`, and throws
   ServiceError. */
export { formatWhen };

export interface CredentialsDeps {
  db: DbClient;
  tokens: TokenService;
  /** Opens a session (from the auth service) in the transaction it is given. */
  startSession: (
    tx: DbExecutor,
    user: SessionUser,
    ip: string,
    userAgent: string | undefined,
  ) => Promise<SignedIn>;
  appBaseUrl: string;
  outbox?: Outbox;
  notifier?: Notifier;
  streams?: StreamDisconnector;
  /** A password reset ends the person's agent connections too. */
  agents?: AgentRevoker;
  now?: () => Date;
  /** How long forgot-password takes at least, so a known address cannot be told by speed. */
  forgotMinMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Limits (per window); tests lower them. */
  limits?: {
    forgotPerEmail?: number;
    forgotPerIp?: number;
    tokenPerIp?: number;
    windowMs?: number;
  };
  /** Where attempts are counted. Default: in memory. */
  rateStore?: RateStore;
}

export function createCredentialsService(deps: CredentialsDeps) {
  const { limits, rateStore, ...rest } = deps;
  const options: PackageDeps = {
    ...rest,
    limits: rateStore ?? memoryRateStore(deps.now ? { now: deps.now } : {}),
    createError: createServiceError,
    passwordPolicy: { extraBlocked: EXTRA_BLOCKED_PASSWORDS },
    ...(limits ? { tuning: limits } : {}),
  };
  return createPackageCredentials(options);
}
export type CredentialsService = ReturnType<typeof createCredentialsService>;

import {
  type AuthOptions,
  createAuthService as createPackageAuth,
  type SignedIn,
} from '@apps/server/auth';
import type { DbClient, DbExecutor } from '@apps/server/db';
import { memoryRateStore, type RateStore } from '@apps/server/limits';
import type { Role, SessionUser } from '../../shared/api.ts';
import { createServiceError, type Notifier } from './platform-deps.ts';

/* Sign-in, sessions and sign-out. The service lives in `@apps/server/auth` (read the header of
   its `auth.ts`: one sign-in path for a password and for an email an external provider verified,
   three counted limits taken before the transaction, a sign-in gate, the new-device notice, the
   audit lines, "View as"); this file keeps the template's names and signatures, counts sign-ins
   in memory (one process, which is what this template runs) unless given a shared `rateStore`,
   and throws ServiceError. */
export type { SignedIn };

export interface AuthServiceOptions {
  sessionTtlHours: number;
  /** Failed attempts allowed per window, per email and per address. */
  maxFailures?: number;
  failureWindowMs?: number;
  now?: () => Date;
  notifier?: Notifier;
  /** Told, after the change is saved, that a session now views as another role: the live
      streams of that session count as `role` from then on (the realtime hub). */
  onViewAs?: (sessionId: string, role: Role, actingRole: Role | null) => void;
  /** Where attempts are counted. Default: in memory. */
  rateStore?: RateStore;
  /** The app's own rule for who may sign in, beyond "active". */
  signInGate?: (user: SessionUser, tx?: DbExecutor) => Promise<boolean>;
  /** Least time an external sign-in takes (default 300) and the sleep it waits with. */
  verifiedMinMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export function createAuthService(db: DbClient, opts: AuthServiceOptions) {
  const options: AuthOptions = {
    sessionTtlHours: opts.sessionTtlHours,
    limits: opts.rateStore ?? memoryRateStore(opts.now ? { now: opts.now } : {}),
    createError: createServiceError,
    ...(opts.maxFailures !== undefined ? { maxFailures: opts.maxFailures } : {}),
    ...(opts.failureWindowMs !== undefined ? { windowMs: opts.failureWindowMs } : {}),
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.notifier ? { notifier: opts.notifier } : {}),
    ...(opts.onViewAs ? { onViewAs: opts.onViewAs } : {}),
    ...(opts.signInGate ? { signInGate: opts.signInGate } : {}),
    ...(opts.verifiedMinMs !== undefined ? { verifiedMinMs: opts.verifiedMinMs } : {}),
    ...(opts.sleep ? { sleep: opts.sleep } : {}),
  };
  return createPackageAuth(db, options);
}
export type AuthService = ReturnType<typeof createAuthService>;

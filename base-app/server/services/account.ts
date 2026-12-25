import {
  createAccountService as createPackageAccount,
  type AccountDeps as PackageDeps,
} from '@glassyard/server/auth';
import type { DbClient } from '@glassyard/server/db';
import type { RateStore } from '@glassyard/server/limits';
import { EXTRA_BLOCKED_PASSWORDS } from './password-policy.ts';
import {
  type AgentRevoker,
  createServiceError,
  type Notifier,
  type Outbox,
  type StreamDisconnector,
} from './platform-deps.ts';

/* The signed-in person's own account: profile, password, and where they are signed in. The
   service lives in `@glassyard/server/auth` (read the header of its `account.ts`: every method is
   about the caller and nothing else; changing the password needs the current one, counts wrong
   guesses per person, ends every OTHER session, and cuts off the person's agents; a session id
   from the URL is matched against the caller's own sessions in the same statement); this file
   keeps the template's names and signatures, counts wrong passwords in the `rateStore` it is given, and throws ServiceError. */
export interface AccountDeps {
  db: DbClient;
  outbox?: Outbox;
  notifier?: Notifier;
  streams?: StreamDisconnector;
  /** Ends the person's agent connections: a changed password or "sign out others" must cut off
      every agent too (services/agent-access.ts). */
  agents?: AgentRevoker;
  now?: () => Date;
  /** Wrong current passwords allowed per person per window. */
  maxWrongPasswords?: number;
  windowMs?: number;
  /** Where wrong passwords are counted (the database store in createServices). */
  rateStore: RateStore;
}

export function createAccountService(deps: AccountDeps) {
  const { rateStore, ...rest } = deps;
  const options: PackageDeps = {
    ...rest,
    limits: rateStore,
    createError: createServiceError,
    passwordPolicy: { extraBlocked: EXTRA_BLOCKED_PASSWORDS },
  };
  return createPackageAccount(options);
}
export type AccountService = ReturnType<typeof createAccountService>;

import type { DbExecutor } from '../db/types.ts';
import type {
  PLATFORM_AUDIT_ACTIONS,
  PLATFORM_ROLES,
  PLATFORM_USER_STATUSES,
} from './migrations.ts';

/* The wire types the platform repositories return, and the collaborator interfaces the services
   built on them take. An app's `shared/api.ts` keeps its own copy of the wire types (it imports
   nothing), and one type test per pair proves they are the same shape. */

/** `users.role`: the platform owns the vocabulary (a CHECK in every app's database). */
export type PlatformRole = (typeof PLATFORM_ROLES)[number];
export type UserStatus = (typeof PLATFORM_USER_STATUSES)[number];
export type AuditAction = (typeof PLATFORM_AUDIT_ACTIONS)[number];

export type User = {
  id: string;
  name: string;
  email: string;
  role: PlatformRole;
  status: UserStatus;
  team: string;
  createdAt: string;
  lastActiveAt: string;
  /** `/api/files/<id>` while the user has a picture, null without one. */
  avatarUrl?: string | null;
};

export type AuditEvent = {
  id: string;
  at: string;
  actor: string;
  action: AuditAction;
  target: string;
  ip: string;
  outcome: 'success' | 'failure';
};

/* ---- collaborators ---- */

export interface EmailMessage<Template extends string = string> {
  to: string;
  template: Template;
  data: Record<string, string>;
}
/** Enqueues an email in the caller's transaction: a rolled-back change sends nothing. */
export interface Outbox<Template extends string = string> {
  sendEmail(tx: DbExecutor, msg: EmailMessage<Template>): Promise<void>;
}

export interface NotifyInput<Kind extends string = string> {
  userId: string;
  kind: Kind;
  title: string;
  body?: string;
  link?: string;
}
/** Writes in-app notifications in the caller's transaction. */
export interface Notifier<Kind extends string = string> {
  notify(tx: DbExecutor, input: NotifyInput<Kind>): Promise<void>;
  notifyAdmins(
    tx: DbExecutor,
    input: Omit<NotifyInput<Kind>, 'userId'>,
    opts?: { exceptUserId?: string },
  ): Promise<void>;
}

/** Closes open event streams when the session or the person behind them is revoked. */
export interface StreamDisconnector {
  disconnectSession(sessionId: string): void;
  disconnectUser(userId: string): void;
}

/** Ends every agent connection of a person (a password change, signing out other sessions, a
    suspension): an agent is never signed in longer than the person's own account is.
    `durably` runs inside the change's transaction and queues an idempotent job, so the revoke
    happens even if the process dies right after the commit; `revokeAll` runs after the commit
    so it takes effect at once, and never fails the request (the job is the backstop). */
export interface AgentRevoker {
  durably(tx: DbExecutor, userId: string, reason: string): Promise<void>;
  revokeAll(userId: string, reason: string): Promise<void>;
}

/** Sends an event to one user, or to every signed-in user with target '*'. */
export type Publish = (target: string, event: string, data: unknown) => void;

/** A counted attempt. A good sign-in takes its count back. */
export interface RateHit {
  undo(): Promise<void>;
}
export interface RateStore {
  /** Counts an attempt; null when over `max` in the last `windowMs` (the attempt is not kept). */
  hit(name: string, key: string, max: number, windowMs: number): Promise<RateHit | null>;
  clear(name: string, key: string): Promise<void>;
  /** Deletes rows older than the longest window (24 h); returns how many. */
  sweep(now: Date): Promise<number>;
}

/* What each collaborator does when an app passes nothing: nothing, and never a refusal. */
export const noopOutbox: Outbox = { sendEmail: async () => undefined };
export const noopNotifier: Notifier = {
  notify: async () => undefined,
  notifyAdmins: async () => undefined,
};
export const noopStreams: StreamDisconnector = {
  disconnectSession: () => undefined,
  disconnectUser: () => undefined,
};
export const noopAgents: AgentRevoker = {
  durably: async () => undefined,
  revokeAll: async () => undefined,
};
export const noopPublish: Publish = () => undefined;
const noopHit: RateHit = { undo: async () => undefined };
/** Admits every attempt and keeps nothing. */
export const noopRateStore: RateStore = {
  hit: async () => noopHit,
  clear: async () => undefined,
  sweep: async () => 0,
};

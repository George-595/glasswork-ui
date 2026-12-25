import type { DbExecutor } from '@glassyard/server/db';
import {
  noopNotifier as platformNoopNotifier,
  noopOutbox as platformNoopOutbox,
} from '@glassyard/server/platform';
import { ServiceError, type ServiceErrorKind } from './errors.ts';

/* The collaborators the account and sign-in services use but do not own. Each is a structural
   copy of the interface its owner exports (the mail outbox in outbox.ts, the notifier in
   notifications.ts, the realtime hub in events.ts), so these services compile and are tested
   alone, with fakes; createServices wires the real ones. The no-op versions below are what
   createServices uses until something real is passed in. */

export type EmailTemplate = 'invite' | 'password_reset' | 'password_changed' | 'notification';
export interface EmailMessage {
  to: string;
  template: EmailTemplate;
  data: Record<string, string>;
}
/** Enqueues an email in the caller's transaction: a rolled-back change sends nothing. */
export interface Outbox {
  sendEmail(tx: DbExecutor, msg: EmailMessage): Promise<void>;
}

export type NotificationKind = 'account' | 'security' | 'team' | 'system';
export interface NotifyInput {
  userId: string;
  kind: NotificationKind;
  title: string;
  body?: string;
  link?: string;
}
/** Writes in-app notifications in the caller's transaction. */
export interface Notifier {
  notify(tx: DbExecutor, input: NotifyInput): Promise<void>;
  notifyAdmins(
    tx: DbExecutor,
    input: Omit<NotifyInput, 'userId'>,
    opts?: { exceptUserId?: string },
  ): Promise<void>;
}

/* The rest are the package's, unchanged (`@glassyard/server/platform`). */
export type { AgentRevoker, StreamDisconnector } from '@glassyard/server/platform';
export { noopAgents, noopStreams } from '@glassyard/server/platform';

export const noopOutbox: Outbox = platformNoopOutbox;
export const noopNotifier: Notifier = platformNoopNotifier;

/** Builds the template's ServiceError for the package's auth services, so every refusal they
    throw reaches the routes as it always did. */
export const createServiceError = (
  kind: ServiceErrorKind,
  code: string,
  message: string,
  field?: string,
): ServiceError => new ServiceError(kind, code, message, field);

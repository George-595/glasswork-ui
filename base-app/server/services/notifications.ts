import type { DbClient, DbExecutor } from '@apps/server/db';
import {
  createNotificationsService as createPackageService,
  type KindInfo,
  NotificationsError,
  type NotifyContext,
  type NotifyInput as PackageNotifyInput,
  type Publisher,
} from '@apps/server/notifications';
import type {
  MarkAllReadResponse,
  MarkReadResponse,
  NotificationKind,
  NotificationPreference,
  NotificationsResponse,
  SessionUser,
} from '../../shared/api.ts';
import { ServiceError } from './errors.ts';

/* Notifications: the in-app inbox, each user's choices about how to be told, and the one
   door (Notifier) the rest of the server uses to tell someone something. The service lives in
   `@apps/server/notifications` (read its header for what notify() does inside the caller's
   transaction); this file keeps the template's kinds, names and signatures, and maps the
   package's errors to ServiceError. The kinds, their defaults and what may be switched off are
   in NOTIFICATION_KINDS below. */

export { decodeCursor, encodeCursor } from '@apps/server/notifications';
export type { NotificationKind } from '../../shared/api.ts';
export type { KindInfo, NotifyContext, Publisher };

export interface NotifyInput extends PackageNotifyInput<NotificationKind> {}

/** What services hand a notification to. AUTH and the users service depend on this shape only. */
export interface Notifier {
  notify(tx: DbExecutor, input: NotifyInput): Promise<void>;
  /** Every active admin, or all but `exceptUserId` (the admin who did the thing). */
  notifyAdmins(
    tx: DbExecutor,
    input: Omit<NotifyInput, 'userId'>,
    opts?: { exceptUserId?: string },
  ): Promise<void>;
}

/** The mail outbox, as far as this service uses it (the same shape as services/outbox.ts). */
export interface EmailMessage {
  to: string;
  template: 'invite' | 'password_reset' | 'password_changed' | 'notification';
  data: Record<string, string>;
}
export interface Outbox {
  sendEmail(tx: DbExecutor, msg: EmailMessage): Promise<void>;
}

/* The registry. The database holds `kind` as free text (adding a kind is code only); the code
   decides which exist. Add a kind here, and in the shared NotificationKind type. */
export const NOTIFICATION_KINDS: Readonly<Record<NotificationKind, KindInfo>> = {
  account: {
    label: 'Account',
    description: 'Changes to your account: your role, your status, your profile.',
    defaults: { inApp: true, email: true },
    inAppLocked: false,
  },
  security: {
    label: 'Security',
    description: 'New sign-ins, password changes and anything that affects how you get in.',
    defaults: { inApp: true, email: true },
    inAppLocked: true,
  },
  team: {
    label: 'Team',
    description: 'What happens around you: invitations sent, people who joined.',
    defaults: { inApp: true, email: false },
    inAppLocked: false,
  },
  system: {
    label: 'System',
    description: 'Announcements and notices from the workspace.',
    defaults: { inApp: true, email: false },
    inAppLocked: false,
  },
};

export interface NotificationsServiceDeps {
  /** Tells the browser; defaults to nobody (tests of rules alone). */
  publisher?: Publisher;
  /** The mail outbox; without one, email preferences are respected but nothing is sent. */
  outbox?: Outbox;
  /** Absolute origin for links in emails, e.g. http://localhost:5173. */
  appBaseUrl?: string;
  /** A push hook: runs inside the notifying transaction (see @apps/server/notifications). */
  onNotify?(tx: DbExecutor, ctx: NotifyContext<NotificationKind>): Promise<void>;
  now?: () => Date;
}

const asServiceError = (err: unknown): unknown =>
  err instanceof NotificationsError
    ? new ServiceError(err.kind, err.code, err.message, err.field)
    : err;

/** Runs a service call and maps the package's refusals to the template's ServiceError. */
async function mapped<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw asServiceError(err);
  }
}

export function createNotificationsService(db: DbClient, deps: NotificationsServiceDeps = {}) {
  const inner = createPackageService<NotificationKind>(db, {
    kinds: NOTIFICATION_KINDS,
    systemKind: 'system',
    ...(deps.publisher ? { publisher: deps.publisher } : {}),
    ...(deps.outbox ? { outbox: deps.outbox } : {}),
    ...(deps.appBaseUrl ? { appBaseUrl: deps.appBaseUrl } : {}),
    ...(deps.onNotify ? { onNotify: deps.onNotify } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });
  return {
    notify: inner.notify,
    notifyAdmins: inner.notifyAdmins,
    list: (
      userId: string,
      query: { cursor?: string; unreadOnly?: boolean; limit?: number } = {},
    ): Promise<Omit<NotificationsResponse, 'ok'>> => mapped(() => inner.list(userId, query)),
    unreadCount: inner.unreadCount,
    markRead: (userId: string, id: string): Promise<Omit<MarkReadResponse, 'ok'>> =>
      mapped(() => inner.markRead(userId, id)),
    markAllRead: (userId: string): Promise<Omit<MarkAllReadResponse, 'ok'>> =>
      inner.markAllRead(userId),
    preferences: (userId: string): Promise<NotificationPreference[]> => inner.preferences(userId),
    /** Saves the given kinds (the others keep their value). Returns the full list. */
    updatePreferences: (
      userId: string,
      items: readonly unknown[],
    ): Promise<NotificationPreference[]> => mapped(() => inner.updatePreferences(userId, items)),
    /** An admin's test: a system notification to themself. Goes through the same rules as any other. */
    sendTest: (actor: SessionUser): Promise<void> => inner.sendTest(actor),
    /** A system notification to every active user, audited. Returns the recipients. */
    broadcast: (
      actor: SessionUser,
      body: { title: string; body?: string },
      ip: string,
    ): Promise<number> => mapped(() => inner.broadcast(actor, body, ip)),
  };
}
export type NotificationsService = ReturnType<typeof createNotificationsService>;

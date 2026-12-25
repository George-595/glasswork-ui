import { afterCommit, isAfterCommitTx } from '../db/after-commit.ts';
import type { DbClient, DbExecutor } from '../db/types.ts';
import { newId } from '../ids.ts';
import { createPlatformRepositories } from '../platform/index.ts';
import type { Notifier, NotifyInput, Outbox } from '../platform/types.ts';

/* @glassyard/server/notifications: the in-app inbox, each user's choices about how to be told, and
   the one door (`Notifier`) the rest of the server uses to tell someone something.

   notify(tx, input), called inside the caller's transaction:
     1. looks up the user's preference for that kind (the kind's default when they never chose);
     2. inserts the inbox row when in-app is on (a locked kind is always on);
     3. enqueues an email through the Outbox (the `notification` template) when email is on;
     4. runs `onNotify(tx, ...)` (a push hook) in the same transaction, so what it writes commits
        or rolls back with the notification, and an error from it rolls the whole action back;
     5. queues the realtime publish with afterCommit(tx, ...): the browser hears about it only if
        the transaction committed. A rolled-back business action leaves no row, no email job, no
        hook write and no event.
   The kinds, their defaults and which may not be switched off are the app's `kinds` option. */

/** A request the service refuses; the app maps `kind` to its own error class. */
export class NotificationsError extends Error {
  readonly kind: 'invalid' | 'not_found';
  readonly code: string;
  readonly field: string | undefined;
  constructor(kind: 'invalid' | 'not_found', code: string, message: string, field?: string) {
    super(message);
    this.name = 'NotificationsError';
    this.kind = kind;
    this.code = code;
    this.field = field;
  }
}

export interface KindInfo {
  label: string;
  description: string;
  defaults: { inApp: boolean; email: boolean };
  /** In-app cannot be switched off (a user must always be able to see it). */
  inAppLocked: boolean;
}

export type { Notifier, NotifyInput };

/** How the service tells the browser. The realtime hub satisfies it. */
export interface Publisher {
  publish(userId: string, event: string, data?: unknown): void;
}

export type Notification<Kind extends string = string> = {
  id: string;
  kind: Kind;
  title: string;
  body: string | null;
  link: string | null;
  createdAt: string;
  readAt: string | null;
};

export type NotificationPreference<Kind extends string = string> = {
  kind: Kind;
  label: string;
  description: string;
  inApp: boolean;
  email: boolean;
  inAppLocked: boolean;
};

/** What `onNotify` is given: the person, what was said, and the channels that are on for them. */
export interface NotifyContext<Kind extends string = string> {
  user: { id: string; name: string; email: string };
  input: NotifyInput<Kind>;
  channels: { inApp: boolean; email: boolean };
  /** The inbox row, when in-app is on. */
  notification: Notification<Kind> | null;
}

export interface NotificationsOptions<Kind extends string> {
  /** Every kind that exists, with its label, description, defaults and lock. Required. */
  kinds: Readonly<Record<Kind, KindInfo>>;
  /** Called inside the caller's transaction after the row (and email job) are written, once per
      notification that is delivered on at least one channel. Writes through `tx` commit or roll
      back with the action; a throw rolls the action back. Never talk to the network here: queue a
      job through `tx` instead. */
  onNotify?(tx: DbExecutor, ctx: NotifyContext<Kind>): Promise<void>;
  /** The kind `broadcast`, `sendTest` and unknown stored kinds use. Default: `system` when the
      registry has it, else the first kind. */
  systemKind?: Kind;
  /** Tells the browser; without one nobody is told. */
  publisher?: Publisher;
  /** The mail outbox; without one, email preferences are respected but nothing is sent. */
  outbox?: Outbox<'notification'>;
  /** Absolute origin for links in emails, e.g. http://localhost:5173. */
  appBaseUrl?: string;
  now?: () => Date;
}

export type NotificationsPage<Kind extends string = string> = {
  notifications: Notification<Kind>[];
  nextCursor: string | null;
};

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
export const TITLE_MAX = 200;
export const BODY_MAX = 1000;
const LINK_MAX = 300;

/* The cursor is opaque to the client: the last row's (createdAt, id), base64url JSON. */
export function encodeCursor(row: { createdAt: string; id: string }): string {
  return Buffer.from(JSON.stringify([row.createdAt, row.id])).toString('base64url');
}
export function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  const bad = () =>
    new NotificationsError('invalid', 'invalid_cursor', 'That page marker is not valid.', 'cursor');
  if (cursor.length > 200) throw bad();
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 2) throw bad();
    const [at, id] = parsed as unknown[];
    if (typeof at !== 'string' || typeof id !== 'string' || id.length > 36) throw bad();
    const createdAt = new Date(at);
    if (Number.isNaN(createdAt.getTime())) throw bad();
    return { createdAt, id };
  } catch (err) {
    throw err instanceof NotificationsError ? err : bad();
  }
}

export function createNotificationsService<Kind extends string>(
  db: DbClient,
  options: NotificationsOptions<Kind>,
) {
  const { kinds, publisher, onNotify } = options;
  const now = options.now ?? (() => new Date());
  const base = options.appBaseUrl?.replace(/\/+$/, '');
  const KIND_IDS = Object.keys(kinds) as Kind[];
  const isKind = (value: unknown): value is Kind =>
    typeof value === 'string' && (KIND_IDS as string[]).includes(value);
  /* A stored kind the code no longer knows reads as the system kind. */
  const fallbackKind: Kind =
    options.systemKind ??
    ((KIND_IDS as string[]).includes('system') ? ('system' as Kind) : (KIND_IDS[0] as Kind));

  const repos = (x: DbExecutor) => createPlatformRepositories(x);

  /* The effective choice for one user and kind: their saved row, else the kind's default; a
     locked in-app channel is always on. */
  async function channelsFor(
    r: ReturnType<typeof repos>,
    userId: string,
    kind: Kind,
  ): Promise<{ inApp: boolean; email: boolean }> {
    const info = kinds[kind];
    const saved = (await r.notifications.listPreferences(userId)).find((p) => p.kind === kind);
    return {
      inApp: info.inAppLocked ? true : (saved?.inApp ?? info.defaults.inApp),
      email: saved?.email ?? info.defaults.email,
    };
  }

  function checkInput(input: NotifyInput<Kind>): void {
    if (!isKind(input.kind)) throw new Error(`Unknown notification kind "${String(input.kind)}".`);
    if (input.title.trim() === '' || input.title.length > TITLE_MAX) {
      throw new Error(`A notification title is 1 to ${TITLE_MAX} characters.`);
    }
    if ((input.body?.length ?? 0) > BODY_MAX) {
      throw new Error(`A notification body is at most ${BODY_MAX} characters.`);
    }
    if (input.link !== undefined) {
      // an in-app path only: never an address that could send someone elsewhere
      if (!/^\/(?!\/)[^\s]*$/.test(input.link) || input.link.length > LINK_MAX) {
        throw new Error('A notification link is an in-app path starting with "/".');
      }
    }
  }

  async function notify(tx: DbExecutor, input: NotifyInput<Kind>): Promise<void> {
    checkInput(input);
    if (publisher && tx !== db && !isAfterCommitTx(tx)) {
      // a bare transaction would publish at once, before a rollback could take the row back
      throw new Error(
        'notify: pass the client or a transaction from withAfterCommit(db).transaction',
      );
    }
    const r = repos(tx);
    const user = await r.users.findById(input.userId);
    if (!user) return;
    const channels = await channelsFor(r, user.id, input.kind);

    let notification: Notification<Kind> | null = null;
    let unreadCount = 0;
    if (channels.inApp) {
      const createdAt = now();
      const id = newId();
      await r.notifications.insert({
        id,
        userId: user.id,
        kind: input.kind,
        title: input.title,
        body: input.body ?? null,
        link: input.link ?? null,
        createdAt,
      });
      unreadCount = await r.notifications.countUnread(user.id);
      notification = {
        id,
        kind: input.kind,
        title: input.title,
        body: input.body ?? null,
        link: input.link ?? null,
        createdAt: createdAt.toISOString(),
        readAt: null,
      };
    }

    if (channels.email && options.outbox) {
      await options.outbox.sendEmail(tx, {
        to: user.email,
        template: 'notification',
        data: {
          name: user.name,
          title: input.title,
          body: input.body ?? '',
          link: input.link && base ? `${base}/#${input.link}` : '',
        },
      });
    }

    if (onNotify && (channels.inApp || channels.email)) {
      await onNotify(tx, {
        user: { id: user.id, name: user.name, email: user.email },
        input,
        channels,
        notification,
      });
    }

    if (publisher && notification) {
      // Only if the surrounding transaction commits (checked at the top of notify).
      afterCommit(tx, () =>
        publisher.publish(user.id, 'notification', { notification, unreadCount }),
      );
    }
  }

  async function notifyAdmins(
    tx: DbExecutor,
    input: Omit<NotifyInput<Kind>, 'userId'>,
    opts: { exceptUserId?: string } = {},
  ): Promise<void> {
    const ids = await repos(tx).users.activeIds({
      role: 'admin',
      ...(opts.exceptUserId ? { exceptId: opts.exceptUserId } : {}),
    });
    for (const userId of ids) await notify(tx, { ...input, userId });
  }

  async function preferences(userId: string): Promise<NotificationPreference<Kind>[]> {
    const saved = await repos(db).notifications.listPreferences(userId);
    return KIND_IDS.map((kind) => {
      const info = kinds[kind];
      const mine = saved.find((p) => p.kind === kind);
      return {
        kind,
        label: info.label,
        description: info.description,
        inApp: info.inAppLocked ? true : (mine?.inApp ?? info.defaults.inApp),
        email: mine?.email ?? info.defaults.email,
        inAppLocked: info.inAppLocked,
      };
    });
  }

  const toWire = (n: {
    id: string;
    kind: string;
    title: string;
    body: string | null;
    link: string | null;
    createdAt: string;
    readAt: string | null;
  }): Notification<Kind> => ({
    id: n.id,
    kind: isKind(n.kind) ? n.kind : fallbackKind,
    title: n.title,
    body: n.body,
    link: n.link,
    createdAt: n.createdAt,
    readAt: n.readAt,
  });

  const notFound = () =>
    new NotificationsError('not_found', 'notification_not_found', 'No such notification.');

  return {
    notify,
    notifyAdmins,

    /** The caller's notifications, newest first, one keyset page. */
    async list(
      userId: string,
      query: { cursor?: string; unreadOnly?: boolean; limit?: number } = {},
    ): Promise<NotificationsPage<Kind>> {
      const limit = query.limit ?? DEFAULT_LIMIT;
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        throw new NotificationsError(
          'invalid',
          'invalid_limit',
          `"limit" must be a whole number from 1 to ${MAX_LIMIT}.`,
          'limit',
        );
      }
      const after = query.cursor ? decodeCursor(query.cursor) : undefined;
      // one extra row says whether there is a next page
      const rows = await repos(db).notifications.listForUser(userId, {
        limit: limit + 1,
        ...(query.unreadOnly ? { unreadOnly: true } : {}),
        ...(after ? { after } : {}),
      });
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        notifications: page.map(toWire),
        nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
      };
    },

    unreadCount: (userId: string): Promise<number> => repos(db).notifications.countUnread(userId),

    async markRead(userId: string, id: string): Promise<{ unreadCount: number }> {
      const repo = repos(db).notifications;
      // someone else's id and a missing one are the same answer
      if (!(await repo.findForUser(userId, id))) throw notFound();
      await repo.markRead(userId, id, now());
      const unreadCount = await repo.countUnread(userId);
      publisher?.publish(userId, 'notifications.read', { unreadCount });
      return { unreadCount };
    },

    async markAllRead(userId: string): Promise<{ marked: number; unreadCount: number }> {
      const marked = await repos(db).notifications.markAllRead(userId, now());
      publisher?.publish(userId, 'notifications.read', { unreadCount: 0 });
      return { marked, unreadCount: 0 };
    },

    preferences,

    /** Saves the given kinds (the others keep their value). Returns the full list. A locked
        kind cannot have in-app switched off: the whole request is refused, nothing is saved. */
    async updatePreferences(
      userId: string,
      items: readonly unknown[],
    ): Promise<NotificationPreference<Kind>[]> {
      if (!Array.isArray(items) || items.length === 0 || items.length > KIND_IDS.length) {
        throw new NotificationsError(
          'invalid',
          'invalid_preferences',
          'Send one entry per kind to change.',
        );
      }
      const valid: { kind: Kind; inApp: boolean; email: boolean }[] = [];
      for (const raw of items) {
        const item = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<
          string,
          unknown
        >;
        const { kind, inApp, email } = item;
        if (
          !isKind(kind) ||
          typeof inApp !== 'boolean' ||
          typeof email !== 'boolean' ||
          valid.some((v) => v.kind === kind)
        ) {
          throw new NotificationsError(
            'invalid',
            'invalid_preferences',
            'Each entry needs a known kind, once, and inApp and email as true or false.',
          );
        }
        if (kinds[kind].inAppLocked && !inApp) {
          throw new NotificationsError(
            'invalid',
            'preference_locked',
            `${kinds[kind].label} notifications always show in the app.`,
          );
        }
        valid.push({ kind, inApp, email });
      }
      const at = now();
      await db.transaction(async (tx) => {
        const repo = repos(tx).notifications;
        for (const item of valid) {
          await repo.setPreference({
            userId,
            kind: item.kind,
            inApp: item.inApp,
            email: item.email,
            at,
          });
        }
      });
      return preferences(userId);
    },

    /** An admin's test: a notification of `kind` (default `system`) to themself. Goes through
        the same rules as any other. */
    async sendTest(actor: { id: string }, kind?: Kind): Promise<void> {
      await db.transaction((tx) =>
        notify(tx, {
          userId: actor.id,
          kind: kind ?? fallbackKind,
          title: 'Test notification',
          body: 'If you can read this, the notification network works: it was saved, then pushed to your open tabs.',
          link: '/notifications',
        }),
      );
    },

    /** A `system` notification to every active user, audited. One transaction: at a few thousand
        users make this a job instead (the rows are written one by one). Returns the recipients. */
    async broadcast(
      actor: { id: string; name: string },
      body: { title: string; body?: string },
      ip: string,
    ): Promise<number> {
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const text = typeof body.body === 'string' ? body.body.trim() : '';
      if (title === '' || title.length > TITLE_MAX) {
        throw new NotificationsError(
          'invalid',
          'invalid_title',
          `Enter a title of up to ${TITLE_MAX} characters.`,
          'title',
        );
      }
      if (text.length > BODY_MAX) {
        throw new NotificationsError(
          'invalid',
          'invalid_body',
          `The message can be up to ${BODY_MAX} characters.`,
          'body',
        );
      }
      return db.transaction(async (tx) => {
        const r = repos(tx);
        const ids = await r.users.activeIds();
        for (const userId of ids) {
          await notify(tx, {
            userId,
            kind: fallbackKind,
            title,
            ...(text ? { body: text } : {}),
          });
        }
        await r.audit.insert({
          id: newId(),
          at: now().toISOString(),
          actorUserId: actor.id,
          actor: actor.name,
          action: 'notification.broadcast',
          target: `${title.slice(0, 120)} (${ids.length} recipients)`,
          ip,
          outcome: 'success',
        });
        return ids.length;
      });
    },
  };
}
export type NotificationsService<Kind extends string = string> = ReturnType<
  typeof createNotificationsService<Kind>
>;

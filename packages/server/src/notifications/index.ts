/* @glassyard/server/notifications: the in-app inbox, per-kind delivery preferences and the notifier
   (docs/SERVER-PLATFORM.md job J5). The app passes its `kinds` registry (label, description,
   defaults, `inAppLocked`) and may pass `onNotify(tx, ...)`, a push hook that runs inside the
   caller's transaction. The realtime publish waits for the commit. */

export {
  BODY_MAX,
  createNotificationsService,
  decodeCursor,
  encodeCursor,
  type KindInfo,
  type Notification,
  type NotificationPreference,
  NotificationsError,
  type NotificationsOptions,
  type NotificationsPage,
  type NotificationsService,
  type Notifier,
  type NotifyContext,
  type NotifyInput,
  type Publisher,
  TITLE_MAX,
} from './service.ts';

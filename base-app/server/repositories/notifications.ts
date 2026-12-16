/* The SQL lives in @apps/server/platform (the package owns these tables); this file keeps the
   template's import path. */
export {
  type NotificationRecord,
  type NotificationsRepository,
  notificationsRepository,
  type PreferenceRecord,
} from '@apps/server/platform';

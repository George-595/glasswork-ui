/* The SQL lives in @apps/server/platform (the package owns these tables); this file keeps the
   template's import path. */
export {
  type AppSettingsRepository,
  appSettingsRepository,
  type SettingRecord,
} from '@apps/server/platform';

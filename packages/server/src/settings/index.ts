/* @glassyard/server/settings: the settings service and its registry types (docs/SERVER-PLATFORM.md J6).
   The registry of keys stays in each app; CORE_SETTINGS holds the three every app has. */
export {
  booleanParser,
  CORE_SETTINGS,
  type CoreSettingsValues,
  createSettingsService,
  DEFAULT_LEVELS,
  DEFAULT_MAINTENANCE_MESSAGE,
  MAINTENANCE_MESSAGE_MAX,
  type SettingDef,
  SettingError,
  type SettingsActor,
  type SettingsLevels,
  type SettingsOptions,
  type SettingsRegistry,
  type SettingsService,
  type SettingsUpdateOptions,
  textParser,
  WORKSPACE_NAME_MAX,
} from './service.ts';

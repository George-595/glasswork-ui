import type { DbClient, DbExecutor } from '@apps/server/db';
import {
  booleanParser,
  CORE_SETTINGS,
  createSettingsService as createPackageSettingsService,
  DEFAULT_MAINTENANCE_MESSAGE,
  MAINTENANCE_MESSAGE_MAX,
  type SettingDef as PackageSettingDef,
  SettingError,
  WORKSPACE_NAME_MAX,
} from '@apps/server/settings';
import type { SessionUser, SettingKey, SettingsValues } from '../../shared/api.ts';
import { ServiceError } from './errors.ts';

/* Server-side settings: the machinery (levels, parse, cache, transaction, audit, publish) lives in
   `@apps/server/settings` (docs/SERVER-PLATFORM.md J6); this file keeps the template's registry, its
   names and its signatures, and maps the package's SettingError to a ServiceError.

   A typed registry (key -> default, who may see it, how to validate it)
   over the app_settings table, one JSON value per key.

   - `public` keys are sent to every signed-in user (GET /api/settings); `admin` keys only to
     admins. The registry below has three public keys; add a key by adding a line here and its
     type to SettingsValues in shared/api.ts.
   - A stored value that no longer validates (a hand-edited row) reads as the default.
   - Reads come from a small in-memory snapshot of the whole table, refreshed after `cacheMs`
     (2 s) and dropped at once by an update in this process. The maintenance gate asks on every
     request, so it must not cost a query each time. Another instance sees a change within
     `cacheMs`, which is fine for a switch an admin flips by hand.
   - An update is one transaction (the rows and one `settings.update` audit event) and then, in
     this process, a `settings` event through the injected `publish` to every signed-in user
     ('*'). The event carries the public settings only. */

export { DEFAULT_MAINTENANCE_MESSAGE, MAINTENANCE_MESSAGE_MAX, SettingError, WORKSPACE_NAME_MAX };

export type SettingVisibility = 'public' | 'admin';

export interface SettingDef<T> extends PackageSettingDef<T> {
  visibility: SettingVisibility;
}

export type SettingsRegistry = { [K in SettingKey]: SettingDef<SettingsValues[K]> };

/** The registry stays here: the package holds the three core keys, and this app adds its own. */
export const SETTINGS: SettingsRegistry = {
  ...CORE_SETTINGS,
  'workspace.name': { ...CORE_SETTINGS['workspace.name'], default: 'Base app' },
  // Agent access is the owner's choice: off until an admin switches it on, and never public.
  'agents.enabled': {
    default: false,
    visibility: 'admin',
    parse: booleanParser('Agent access'),
  },
  // Error alerts. The template has no outward sink, so these matter only to an app that adds one;
  // they are here so the same keys exist in every app built from it.
  'errors.quiet_hours': { default: '', visibility: 'admin', parse: quietHoursParser },
  'errors.quiet_zone': { default: 'UTC', visibility: 'admin', parse: ianaZoneParser },
} as SettingsRegistry;

/** '' (no quiet hours) or "HH:MM-HH:MM", 24-hour, in the zone below. */
export function quietHoursParser(raw: unknown): string {
  if (typeof raw !== 'string') throw new SettingError('Quiet hours must be text.');
  const value = raw.trim();
  if (value === '') return '';
  const m = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!m) throw new SettingError('Quiet hours are two times like 22:00-07:00, or empty for none.');
  return value;
}

/** An IANA zone name the runtime knows ("Europe/London"). */
export function ianaZoneParser(raw: unknown): string {
  if (typeof raw !== 'string') throw new SettingError('The quiet-hours zone must be text.');
  const value = raw.trim();
  if (value.length === 0 || value.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(value)) {
    throw new SettingError('The quiet-hours zone must be a time zone name like Europe/London.');
  }
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: value });
  } catch {
    throw new SettingError('The quiet-hours zone must be a time zone name like Europe/London.');
  }
  return value;
}

/** Sends an event to one user, or to every signed-in user with target '*'. The realtime hub
    (services/events.ts) satisfies it; main.ts wires it, tests pass a fake. */
export type Publish = (target: string, event: string, data: unknown) => void;

export interface SettingsOptions {
  now?: () => Date;
  publish?: Publish;
  registry?: SettingsRegistry;
  cacheMs?: number;
}

/** What `update` may be told beyond the template's three arguments. */
export interface SettingsUpdateOptions {
  internal?: boolean;
  tx?: DbExecutor;
  ctx?: unknown;
}

export function createSettingsService(db: DbClient, opts: SettingsOptions = {}) {
  const inner = createPackageSettingsService<SettingsValues>(db, {
    registry: opts.registry ?? SETTINGS,
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.publish ? { publish: opts.publish } : {}),
    ...(opts.cacheMs !== undefined ? { cacheMs: opts.cacheMs } : {}),
  });
  return {
    ...inner,
    /** Validates and stores the keys in `body`, audits it, and tells every signed-in user.
        All or nothing: one bad value stores none. */
    async update(
      body: Partial<Record<string, unknown>>,
      actor: SessionUser,
      ip: string,
      o?: SettingsUpdateOptions,
    ): Promise<Partial<SettingsValues>> {
      try {
        return await inner.update(body, actor, ip, o);
      } catch (err) {
        if (!(err instanceof SettingError)) throw err;
        throw new ServiceError(err.kind, err.code, err.message, err.field);
      }
    },
  };
}
export type SettingsService = ReturnType<typeof createSettingsService>;

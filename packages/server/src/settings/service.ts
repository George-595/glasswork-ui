import { afterCommit, isAfterCommitTx } from '../db/after-commit.ts';
import type { DbClient, DbExecutor } from '../db/types.ts';
import { newId } from '../ids.ts';
import { createPlatformRepositories, type Publish } from '../platform/index.ts';

/* Server-side settings: a typed registry (key -> default, who may see it, how to validate it) over
   the app_settings table, one JSON value per key. The registry is the app's; this is the machinery.

   - Each key has a visibility LEVEL. `levels.order` lists them lowest first and `levels.rankOf(role)`
     says how high a role reads: a viewer sees every key whose level is at or below its rank. The
     default is `public` < `admin`, with admins at the top.
   - A stored value that no longer validates (a hand-edited row) reads as the default. A key's
     `parseStored` (else its `parse`) decides what "validates" means for a stored value, so a rule can
     be tightened for new writes without blanking what is already stored.
   - Reads come from a small in-memory snapshot of the whole table, refreshed after `cacheMs` and
     dropped at once by an update. The maintenance gate asks on every request, so it must not cost a
     query each time. Another instance sees a change within `cacheMs`.
   - An update is one transaction (the rows and one `settings.update` audit event), either its own or
     the caller's (`tx`). Then, only once that transaction has committed, a `settings` event goes out
     through `publish` to each audience the changed keys' levels name. */

export const DEFAULT_MAINTENANCE_MESSAGE =
  'We are making some improvements and will be back soon. Thank you for your patience.';
export const WORKSPACE_NAME_MAX = 60;
export const MAINTENANCE_MESSAGE_MAX = 300;

/** A refusal fit to show. `kind` tells the app which of its own error kinds to map it to. */
export class SettingError extends Error {
  readonly code: string;
  readonly field: string | undefined;
  readonly kind: 'invalid' | 'forbidden';
  constructor(
    message: string,
    opts: { code?: string; field?: string; kind?: 'invalid' | 'forbidden' } = {},
  ) {
    super(message);
    this.name = 'SettingError';
    this.code = opts.code ?? 'invalid_setting';
    this.field = opts.field;
    this.kind = opts.kind ?? 'invalid';
  }
}

export interface SettingDef<T> {
  default: T;
  /** A level name from `levels.order` ('public' or 'admin' by default). */
  visibility: string;
  /** Returns the clean value, or throws SettingError with a message fit to show. */
  parse(raw: unknown): T;
  /** A stored value read more leniently than a new one. Defaults to `parse`. */
  parseStored?(raw: unknown): T;
  /** Refused from the settings route (code `use_action`): only the action that owns the key writes
      it, by calling `update(..., { internal: true })`. */
  writeBy?: 'action';
  /** A name the app's `guard` option understands (keys changed only from some origins). */
  guard?: string;
}

export interface SettingsLevels {
  /** Level names, lowest first. */
  order: readonly string[];
  /** How high this role reads: an index into `order`. */
  rankOf(role: string): number;
  /** Where a change at this level is published: '*' (every signed-in user), a role group the app's
      `publish` understands, or null (never). */
  audience(level: string): string | null;
}

export const DEFAULT_LEVELS: SettingsLevels = {
  order: ['public', 'admin'],
  rankOf: (role) => (role === 'admin' ? 1 : 0),
  audience: (level) => (level === 'public' ? '*' : null),
};

/** The keys every app has: the maintenance gate and the workspace name read them. */
export interface CoreSettingsValues {
  'workspace.name': string;
  'maintenance.enabled': boolean;
  'maintenance.message': string;
}

export type SettingsRegistry<V> = { [K in keyof V & string]: SettingDef<V[K]> };

/** A parser for trimmed text of `min` to `max` characters; `name` opens its messages. */
export const textParser = (name: string, min: number, max: number) => (raw: unknown) => {
  if (typeof raw !== 'string') throw new SettingError(`${name} must be text.`);
  const value = raw.trim();
  if (value.length < min) throw new SettingError(`Enter ${name.toLowerCase()}.`);
  if (value.length > max) throw new SettingError(`${name} can be at most ${max} characters.`);
  return value;
};

/** A parser for a boolean; `name` opens its message ("Agent access must be on or off."). */
export const booleanParser = (name: string) => (raw: unknown) => {
  if (typeof raw !== 'boolean') throw new SettingError(`${name} must be on or off.`);
  return raw;
};

/** The registry entries every app shares; an app spreads its own keys beside them (and may override
    one, such as the workspace name's default). */
export const CORE_SETTINGS: SettingsRegistry<CoreSettingsValues> = {
  'workspace.name': {
    default: 'Workspace',
    visibility: 'public',
    parse: textParser('The workspace name', 1, WORKSPACE_NAME_MAX),
  },
  'maintenance.enabled': {
    default: false,
    visibility: 'public',
    parse: booleanParser('Maintenance mode'),
  },
  'maintenance.message': {
    default: DEFAULT_MAINTENANCE_MESSAGE,
    visibility: 'public',
    // empty means "the default message", so every reader gets words to show
    parse: (raw) =>
      textParser('The maintenance message', 0, MAINTENANCE_MESSAGE_MAX)(raw) ||
      DEFAULT_MAINTENANCE_MESSAGE,
  },
};

export interface SettingsOptions<V> {
  /** The app's keys, spread over CORE_SETTINGS. */
  registry: SettingsRegistry<V>;
  levels?: SettingsLevels;
  /** Called for each key being written that names a `guard`, with the caller's `ctx` (where the
      change comes from). Return a refusal, or null to allow. Not called for keys without a guard. */
  guard?(name: string, ctx: unknown): { code: string; message: string } | null;
  /** Called with the values as they would stand after the update, inside its transaction. */
  validate?(merged: V): { key: keyof V & string; message: string } | null;
  publish?: Publish;
  now?: () => Date;
  cacheMs?: number;
}

export interface SettingsActor {
  id: string;
  name: string;
  role: string;
}

export interface SettingsUpdateOptions {
  /** The caller is the action that owns the keys: `writeBy: 'action'` keys may be written. */
  internal?: boolean;
  /** Write inside the caller's transaction instead of opening one. Nothing is published, and the
      cache is not trusted, until that transaction commits (it must come from `withAfterCommit`). */
  tx?: DbExecutor;
  /** Passed to the app's `guard`. */
  ctx?: unknown;
}

export function createSettingsService<V extends CoreSettingsValues>(
  db: DbClient,
  opts: SettingsOptions<V>,
) {
  const now = opts.now ?? (() => new Date());
  const registry = opts.registry as Record<string, SettingDef<unknown>>;
  const levels = opts.levels ?? DEFAULT_LEVELS;
  const cacheMs = opts.cacheMs ?? 2_000;
  const repos = createPlatformRepositories(db);
  const keys = Object.keys(registry) as (keyof V & string)[];

  const rankOfKey = new Map<string, number>();
  for (const key of keys) {
    const rank = levels.order.indexOf(registry[key]?.visibility ?? '');
    if (rank < 0) {
      throw new Error(`Setting "${key}" has a visibility that is not in levels.order.`);
    }
    rankOfKey.set(key, rank);
  }
  const audienceOfKey = (key: string): string | null =>
    levels.audience(registry[key]?.visibility ?? '');

  let snapshot: { at: number; values: V } | null = null;
  let generation = 0;
  const invalidate = () => {
    snapshot = null;
    generation++;
  };

  /* Reads the whole table through `exec`. Always fresh. */
  async function read(exec: DbExecutor): Promise<V> {
    const source = exec === db ? repos : createPlatformRepositories(exec);
    const stored = new Map((await source.appSettings.list()).map((r) => [r.key, r.value]));
    const values: Record<string, unknown> = {};
    for (const key of keys) {
      const def = registry[key] as SettingDef<unknown>;
      let value = def.default;
      const raw = stored.get(key);
      if (raw !== undefined) {
        try {
          value = (def.parseStored ?? def.parse)(JSON.parse(raw));
        } catch {
          // a row that no longer validates: the default
        }
      }
      values[key] = value;
    }
    return values as V;
  }

  /* `exec` is the caller's transaction when it has one: on SQLite a transaction holds the only
     connection, so a read through the client from inside it would wait for itself. A read through a
     transaction is not cached (it may be looking at rows that never commit). */
  async function load(exec?: DbExecutor): Promise<V> {
    const t = now().getTime();
    if (snapshot && t - snapshot.at < cacheMs) return snapshot.values;
    if (exec) return read(exec);
    const startedIn = generation;
    const values = await read(db);
    if (generation === startedIn) snapshot = { at: t, values };
    return values;
  }

  const visibleTo = (values: V, rank: number): Partial<V> =>
    Object.fromEntries(
      keys.filter((k) => (rankOfKey.get(k) ?? Infinity) <= rank).map((k) => [k, values[k]]),
    ) as Partial<V>;

  /** The keys an event to `audience` may carry: those published to everyone, and its own. */
  const forAudience = (values: V, audience: string): Partial<V> =>
    Object.fromEntries(
      keys
        .filter((k) => {
          const a = audienceOfKey(k);
          return a === '*' || a === audience;
        })
        .map((k) => [k, values[k]]),
    ) as Partial<V>;

  return {
    /** The settings this role may see. */
    async forViewer(role: string): Promise<Partial<V>> {
      return visibleTo(await load(), levels.rankOf(role));
    },

    async get<K extends keyof V & string>(key: K): Promise<V[K]> {
      return (await load())[key];
    },

    /** The workspace name. Pass the transaction you are in, if any (see `load`). */
    async workspaceName(exec?: DbExecutor): Promise<string> {
      return (await load(exec))['workspace.name'];
    },

    /** Whether maintenance mode is on, and what to tell people. Cheap enough for every request. */
    async maintenance(): Promise<{ enabled: boolean; message: string }> {
      const v = await load();
      return {
        enabled: v['maintenance.enabled'],
        message: v['maintenance.message'] || DEFAULT_MAINTENANCE_MESSAGE,
      };
    },

    /** Validates and stores the keys in `body`, audits it, and tells each audience. All or nothing:
        one bad value stores none. Returns the settings the actor may see. */
    async update(
      body: Partial<Record<string, unknown>>,
      actor: SettingsActor,
      ip: string,
      o: SettingsUpdateOptions = {},
    ): Promise<Partial<V>> {
      const entries = Object.entries(body).filter(([, v]) => v !== undefined);
      if (entries.length === 0) {
        throw new SettingError('Send at least one setting.', { code: 'invalid_body' });
      }
      const clean: [string, unknown][] = [];
      for (const [key, raw] of entries) {
        const def = registry[key];
        if (!Object.hasOwn(registry, key) || !def) {
          throw new SettingError(`Unknown setting "${key.slice(0, 60)}".`, { field: key });
        }
        if (def.writeBy === 'action' && !o.internal) {
          throw new SettingError('This setting is changed from its own action, not here.', {
            code: 'use_action',
            field: key,
            kind: 'forbidden',
          });
        }
        if (def.guard !== undefined) {
          // fails closed: a guarded key with no guard to ask, or a guard that throws, is refused
          let refused: { code: string; message: string } | null;
          try {
            refused = opts.guard
              ? opts.guard(def.guard, o.ctx)
              : { code: 'guarded', message: 'This setting cannot be changed here.' };
          } catch {
            refused = { code: 'guarded', message: 'This setting cannot be changed here.' };
          }
          if (refused) {
            throw new SettingError(refused.message, {
              code: refused.code,
              field: key,
              kind: 'forbidden',
            });
          }
        }
        try {
          clean.push([key, def.parse(raw)]);
        } catch (err) {
          if (!(err instanceof SettingError)) throw err;
          throw new SettingError(err.message, { field: key });
        }
      }

      const at = now();
      const work = async (tx: DbExecutor): Promise<V> => {
        if (opts.validate) {
          const merged = { ...(await read(tx)), ...Object.fromEntries(clean) } as V;
          const bad = opts.validate(merged);
          if (bad) throw new SettingError(bad.message, { field: bad.key });
        }
        const r = createPlatformRepositories(tx);
        for (const [key, value] of clean) {
          await r.appSettings.set(key, JSON.stringify(value), at, actor.id);
        }
        await r.audit.insert({
          id: newId(),
          at: at.toISOString(),
          actorUserId: actor.id,
          actor: actor.name,
          action: 'settings.update',
          target: clean.map(([k]) => k).join(', '),
          ip,
          outcome: 'success',
          detail: JSON.stringify(
            Object.fromEntries(clean.filter(([k]) => audienceOfKey(k) === '*')),
          ),
        });
        invalidate();
        return read(tx);
      };

      // After the commit: a rolled-back change must never reach a browser or the cache.
      const afterwards = (after: V) => {
        invalidate();
        if (!opts.publish) return;
        const publish = opts.publish;
        const audiences = new Set<string>();
        for (const [key] of clean) {
          const a = audienceOfKey(key);
          if (a !== null) audiences.add(a);
        }
        for (const a of audiences) publish(a, 'settings', forAudience(after, a));
      };

      let after: V;
      if (o.tx) {
        // the cache reset and the publish must wait for the commit; a bare transaction would run
        // them at once, and a rollback would leave an event with no row behind it
        if (!isAfterCommitTx(o.tx)) {
          throw new Error(
            'settings.update: pass a transaction from withAfterCommit(db).transaction',
          );
        }
        after = await work(o.tx);
        const committed = after;
        afterCommit(o.tx, () => afterwards(committed));
      } else {
        after = await db.transaction(work);
        afterwards(after);
      }
      return visibleTo(after, levels.rankOf(actor.role));
    },
  };
}
export type SettingsService<V extends CoreSettingsValues = CoreSettingsValues> = ReturnType<
  typeof createSettingsService<V>
>;

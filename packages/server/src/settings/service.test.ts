import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withAfterCommit } from '../db/after-commit.ts';
import { createDbClient } from '../db/index.ts';
import { migrate } from '../db/migrate.ts';
import type { DbClient } from '../db/types.ts';
import { PLATFORM_MIGRATIONS } from '../platform/migrations.ts';
import {
  booleanParser,
  CORE_SETTINGS,
  type CoreSettingsValues,
  createSettingsService,
  DEFAULT_MAINTENANCE_MESSAGE,
  SettingError,
  type SettingsLevels,
  type SettingsOptions,
  type SettingsRegistry,
  textParser,
} from './index.ts';

const T0 = new Date('2026-12-01T10:00:00.000Z');
const ADMIN = { id: 'admin-1', name: 'Ada Admin', role: 'admin' };

let raw: DbClient;
let db: DbClient;
let clock: Date;
const now = () => clock;

beforeEach(async () => {
  clock = new Date(T0);
  raw = await createDbClient('sqlite::memory:');
  await migrate(raw, [{ namespace: 'platform', migrations: PLATFORM_MIGRATIONS }]);
  await raw.execute(
    `INSERT INTO users (id, email, name, role, status, team, created_at, updated_at)
     VALUES ('admin-1', 'ada@example.com', 'Ada Admin', 'admin', 'active', 'Ops', ?, ?)`,
    [T0, T0],
  );
  db = withAfterCommit(raw);
});
afterEach(async () => {
  await raw.close();
});

type Publishes = [string, string, unknown][];
const recorder = () => {
  const calls: Publishes = [];
  return { calls, publish: (to: string, ev: string, data: unknown) => calls.push([to, ev, data]) };
};
const settle = () => new Promise((r) => setTimeout(r, 0));

/* An app with a middle level between public and admin, like a private app's registry. */
interface Values extends CoreSettingsValues {
  'team.motd': string;
  'billing.plan': string;
  'agents.enabled': boolean;
  'door.code': string;
  'window.start': number;
  'window.end': number;
}
const THREE: SettingsLevels = {
  order: ['public', 'staff', 'admin'],
  rankOf: (role) => ({ viewer: 0, editor: 1, admin: 2 })[role] ?? 0,
  audience: (level) => ({ public: '*', staff: 'staff', admin: null })[level] ?? null,
};
const num = (value: unknown) => {
  if (typeof value !== 'number') throw new SettingError('Must be a number.');
  return value;
};
const registry: SettingsRegistry<Values> = {
  ...CORE_SETTINGS,
  'team.motd': { default: 'hello', visibility: 'staff', parse: textParser('The note', 0, 50) },
  'billing.plan': { default: 'free', visibility: 'admin', parse: textParser('The plan', 1, 20) },
  'agents.enabled': {
    default: false,
    visibility: 'admin',
    parse: booleanParser('Agent access'),
    writeBy: 'action',
  },
  'door.code': {
    default: '0000',
    visibility: 'admin',
    parse: textParser('The code', 1, 8),
    guard: 'local-only',
  },
  'window.start': { default: 1, visibility: 'admin', parse: num },
  'window.end': { default: 2, visibility: 'admin', parse: num },
};
const make = (extra: Partial<SettingsOptions<Values>> = {}) =>
  createSettingsService<Values>(db, { registry, levels: THREE, now, cacheMs: 0, ...extra });

describe('core defaults', () => {
  it('serve the workspace name and maintenance from the default two levels', async () => {
    const s = createSettingsService(db, { registry: CORE_SETTINGS, now });
    expect(await s.forViewer('viewer')).toEqual({
      'workspace.name': 'Workspace',
      'maintenance.enabled': false,
      'maintenance.message': DEFAULT_MAINTENANCE_MESSAGE,
    });
    expect(await s.maintenance()).toEqual({ enabled: false, message: DEFAULT_MAINTENANCE_MESSAGE });
  });

  it('an app overrides a core default by spreading', async () => {
    const s = createSettingsService(db, {
      registry: {
        ...CORE_SETTINGS,
        'workspace.name': { ...CORE_SETTINGS['workspace.name'], default: 'Acme' },
      },
    });
    expect(await s.workspaceName()).toBe('Acme');
  });
});

describe('levels ranked by role', () => {
  it('shows each role the keys at or below its rank', async () => {
    const s = make();
    const keysFor = async (role: string) => Object.keys(await s.forViewer(role)).toSorted();
    expect(await keysFor('viewer')).toEqual([
      'maintenance.enabled',
      'maintenance.message',
      'workspace.name',
    ]);
    expect(await keysFor('editor')).toEqual([
      'maintenance.enabled',
      'maintenance.message',
      'team.motd',
      'workspace.name',
    ]);
    expect(await keysFor('admin')).toHaveLength(Object.keys(registry).length);
  });

  it('returns from update only what the actor may see', async () => {
    const s = make();
    const editor = { id: 'admin-1', name: 'Ada', role: 'editor' };
    const out = await s.update({ 'team.motd': 'hi' }, editor, 'ip');
    expect(out).toMatchObject({ 'team.motd': 'hi' });
    expect(out).not.toHaveProperty('billing.plan');
  });

  it('refuses a registry whose visibility is not one of the levels', () => {
    expect(() =>
      make({
        registry: { ...registry, 'team.motd': { ...registry['team.motd'], visibility: 'nope' } },
      }),
    ).toThrow(/not in levels.order/);
  });

  it('publishes to the audience of each changed key, carrying only what that audience may see', async () => {
    const { calls, publish } = recorder();
    const s = make({ publish });
    await s.update(
      { 'team.motd': 'new', 'billing.plan': 'pro', 'workspace.name': 'Acme' },
      ADMIN,
      'ip',
    );
    expect(calls.map(([to]) => to).toSorted()).toEqual(['*', 'staff']);
    const everyone = calls.find(([to]) => to === '*')?.[2] as Record<string, unknown>;
    const staff = calls.find(([to]) => to === 'staff')?.[2] as Record<string, unknown>;
    expect(everyone).not.toHaveProperty('team.motd');
    expect(everyone).toMatchObject({ 'workspace.name': 'Acme' });
    expect(staff).toMatchObject({ 'team.motd': 'new', 'workspace.name': 'Acme' });
    expect(JSON.stringify(calls)).not.toContain('billing.plan');
  });

  it('publishes nothing for a key whose level has no audience', async () => {
    const { calls, publish } = recorder();
    await make({ publish }).update({ 'billing.plan': 'pro' }, ADMIN, 'ip');
    expect(calls).toHaveLength(0);
  });

  it('the audit detail carries only the keys published to everyone', async () => {
    await make().update({ 'billing.plan': 'pro', 'workspace.name': 'Acme' }, ADMIN, 'ip');
    const [row] = await raw.query<{ detail: string }>(
      "SELECT detail FROM audit_events WHERE action = 'settings.update'",
    );
    expect(JSON.parse(row?.detail ?? '{}')).toEqual({ 'workspace.name': 'Acme' });
  });
});

describe('writeBy: action', () => {
  it('is refused from the settings route with use_action, and stores nothing', async () => {
    const s = make();
    const err = await s
      .update({ 'agents.enabled': true, 'team.motd': 'x' }, ADMIN, 'ip')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SettingError);
    expect(err).toMatchObject({ code: 'use_action', field: 'agents.enabled', kind: 'forbidden' });
    expect(await raw.query('SELECT 1 FROM app_settings')).toHaveLength(0);
  });

  it('is written by its own action with internal: true', async () => {
    const s = make();
    await s.update({ 'agents.enabled': true }, ADMIN, 'ip', { internal: true });
    expect(await s.get('agents.enabled')).toBe(true);
  });
});

describe('guard', () => {
  const guard = vi.fn<(name: string, ctx: unknown) => { code: string; message: string } | null>(
    (name, ctx) =>
      name === 'local-only' && ctx !== 'console'
        ? { code: 'wrong_origin', message: 'Change this from the console.' }
        : null,
  );

  it('refuses a guarded key from the wrong origin, naming the code and key', async () => {
    const s = make({ guard });
    const err = await s
      .update({ 'door.code': '1234' }, ADMIN, 'ip', { ctx: 'web' })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({
      code: 'wrong_origin',
      field: 'door.code',
      kind: 'forbidden',
      message: 'Change this from the console.',
    });
    expect(guard).toHaveBeenCalledWith('local-only', 'web');
    expect(await s.get('door.code')).toBe('0000');
  });

  it('allows it from the right origin, and ignores keys with no guard', async () => {
    guard.mockClear();
    const s = make({ guard });
    await s.update({ 'door.code': '1234', 'team.motd': 'x' }, ADMIN, 'ip', { ctx: 'console' });
    expect(await s.get('door.code')).toBe('1234');
    expect(guard).toHaveBeenCalledTimes(1);
  });

  it('fails closed: with no guard option, or a guard that throws, a guarded key is refused', async () => {
    await expect(make().update({ 'door.code': '9' }, ADMIN, 'ip')).rejects.toMatchObject({
      kind: 'forbidden',
      field: 'door.code',
    });
    const throwing = make({
      guard: () => {
        throw new Error('guard broke');
      },
    });
    await expect(throwing.update({ 'door.code': '9' }, ADMIN, 'ip')).rejects.toMatchObject({
      kind: 'forbidden',
    });
    expect(await make().get('door.code')).not.toBe('9');
  });

  it('refuses a caller transaction that would publish before its commit', async () => {
    await expect(
      raw.transaction((tx) => make().update({ 'workspace.name': 'x' }, ADMIN, 'ip', { tx })),
    ).rejects.toThrow(/withAfterCommit/);
  });
});

const validate = (m: Values) =>
  m['window.end'] <= m['window.start']
    ? { key: 'window.end' as const, message: 'The end must come after the start.' }
    : null;

describe('validate (cross-key)', () => {
  it('sees the stored values merged with the update, and refuses the whole update', async () => {
    const s = make({ validate });
    await s.update({ 'window.start': 5, 'window.end': 9 }, ADMIN, 'ip');
    // only the end changes: it is checked against the stored start
    const err = await s
      .update({ 'window.end': 4, 'team.motd': 'x' }, ADMIN, 'ip')
      .catch((e: unknown) => e);
    expect(err).toMatchObject({
      field: 'window.end',
      code: 'invalid_setting',
      message: 'The end must come after the start.',
    });
    expect(await s.get('window.end')).toBe(9);
    expect(await s.get('team.motd')).toBe('hello');
    expect(await s.update({ 'window.start': 1, 'window.end': 2 }, ADMIN, 'ip')).toMatchObject({
      'window.end': 2,
    });
  });
});

describe('parseStored', () => {
  it('reads a stored value more leniently than a new one', async () => {
    const lenient: SettingsRegistry<Values> = {
      ...registry,
      'team.motd': {
        ...registry['team.motd'],
        parse: textParser('The note', 0, 5),
        parseStored: textParser('The note', 0, 100),
      },
    };
    await raw.execute(
      "INSERT INTO app_settings (setting_key, value, updated_at) VALUES ('team.motd', '\"a long note from before\"', ?)",
      [T0],
    );
    const s = make({ registry: lenient });
    expect(await s.get('team.motd')).toBe('a long note from before');
    await expect(s.update({ 'team.motd': 'a long note again' }, ADMIN, 'ip')).rejects.toMatchObject(
      { field: 'team.motd' },
    );
  });

  it('without it, a stored value that fails parse reads as the default', async () => {
    await raw.execute(
      "INSERT INTO app_settings (setting_key, value, updated_at) VALUES ('team.motd', '\"far too long to be accepted by the parser as it stands\"', ?)",
      [T0],
    );
    const strict: SettingsRegistry<Values> = {
      ...registry,
      'team.motd': { ...registry['team.motd'], parse: textParser('The note', 0, 10) },
    };
    expect(await make({ registry: strict }).get('team.motd')).toBe('hello');
  });
});

describe('writing inside the caller transaction', () => {
  it('uses the caller tx, so SQLite does not wait for itself, and publishes after its commit', async () => {
    const { calls, publish } = recorder();
    const s = make({ publish });
    await db.transaction(async (tx) => {
      await s.update({ 'workspace.name': 'Acme' }, ADMIN, 'ip', { tx });
      expect(await s.workspaceName(tx)).toBe('Acme');
      expect(calls).toHaveLength(0);
    });
    await settle();
    expect(calls).toHaveLength(1);
    expect(await s.workspaceName()).toBe('Acme');
  });

  it('a rollback leaves no row, no audit, no event, and the cache does not keep the value', async () => {
    const { calls, publish } = recorder();
    const s = make({ publish, cacheMs: 60_000 });
    expect(await s.workspaceName()).toBe('Workspace'); // warm the cache
    await expect(
      db.transaction(async (tx) => {
        await s.update({ 'workspace.name': 'Gone' }, ADMIN, 'ip', { tx });
        throw new Error('caller fails');
      }),
    ).rejects.toThrow('caller fails');
    await settle();
    expect(calls).toHaveLength(0);
    expect(await s.workspaceName()).toBe('Workspace');
    expect(await raw.query('SELECT 1 FROM app_settings')).toHaveLength(0);
    expect(await raw.query('SELECT 1 FROM audit_events')).toHaveLength(0);
  });

  it('a refused update inside the caller tx leaves the caller free to carry on', async () => {
    const s = make();
    await db.transaction(async (tx) => {
      await expect(s.update({ 'workspace.name': '' }, ADMIN, 'ip', { tx })).rejects.toBeInstanceOf(
        SettingError,
      );
      await s.update({ 'workspace.name': 'Fine' }, ADMIN, 'ip', { tx });
    });
    expect(await s.workspaceName()).toBe('Fine');
  });
});

describe('cache', () => {
  it('serves a snapshot for cacheMs and drops it on update', async () => {
    const s = make({ cacheMs: 2_000 });
    expect(await s.workspaceName()).toBe('Workspace');
    await raw.execute(
      "INSERT INTO app_settings (setting_key, value, updated_at) VALUES ('workspace.name', '\"Other\"', ?)",
      [T0],
    );
    expect(await s.workspaceName()).toBe('Workspace');
    clock = new Date(T0.getTime() + 2_001);
    expect(await s.workspaceName()).toBe('Other');
    await s.update({ 'workspace.name': 'Mine' }, ADMIN, 'ip');
    expect(await s.workspaceName()).toBe('Mine');
  });
});

describe('errors', () => {
  it('names the key for an unknown key, a bad value and an empty body', async () => {
    const s = make();
    const bad = (body: Record<string, unknown>) =>
      s.update(body, ADMIN, 'ip').catch((e: unknown) => e);
    expect(await bad({ nope: 1 })).toMatchObject({
      code: 'invalid_setting',
      field: 'nope',
      kind: 'invalid',
    });
    expect(await bad({ toString: 1 })).toMatchObject({ field: 'toString' });
    expect(await bad({ 'workspace.name': 5 })).toMatchObject({ field: 'workspace.name' });
    expect(await bad({})).toMatchObject({ code: 'invalid_body' });
    expect(await raw.query('SELECT 1 FROM app_settings')).toHaveLength(0);
  });
});

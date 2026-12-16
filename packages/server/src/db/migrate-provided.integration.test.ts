import { describe, expect, it, vi } from 'vitest';
import { dialectFor } from './dialect.ts';
import { createDbClient } from './index.ts';
import { introspect } from './introspect.ts';
import { MigrationError, migrate, SchemaBehindError, verifySchema } from './migrate.ts';
import type { Migration, MigrationSet } from './migration.ts';
import { openTestDb, TEST_TARGETS } from './test-databases.ts';
import type { DbClient } from './types.ts';

/* Adoption (SERVER-PLATFORM.md section 3), on every driver the environment provides (SQLite
   always; Postgres and MySQL under `npm run test:db`). An "app" whose own baseline already made
   the "platform" tables, and a "platform" set that declares the same tables and says which of
   its migrations the app already ran. */

const APP: readonly Migration[] = [
  {
    id: '001_baseline',
    up: (driver) => [
      `CREATE TABLE pv_users (id VARCHAR(36) NOT NULL, email VARCHAR(200) NOT NULL, created_at ${dialectFor(driver).timestamp} NOT NULL, CONSTRAINT pk_pv_users PRIMARY KEY (id))`,
      'CREATE TABLE pv_sessions (id VARCHAR(36) NOT NULL, user_id VARCHAR(36) NOT NULL, CONSTRAINT pk_pv_sessions PRIMARY KEY (id))',
      'CREATE INDEX ix_pv_sessions_user ON pv_sessions (user_id)',
      'CREATE TABLE pv_notes (id VARCHAR(36) NOT NULL, CONSTRAINT pk_pv_notes PRIMARY KEY (id))',
    ],
  },
  { id: '002_agent', up: () => ['CREATE TABLE pv_agent (id VARCHAR(36) NOT NULL)'] },
  { id: '003_view_as', up: () => ['ALTER TABLE pv_sessions ADD COLUMN view_as VARCHAR(36)'] },
];

const PLATFORM: readonly Migration[] = [
  {
    id: '001_platform',
    // the same statements as the app's baseline, spelled with other whitespace
    up: (driver) => [
      `CREATE\n TABLE pv_users (id VARCHAR(36) NOT  NULL, email VARCHAR(200) NOT NULL, created_at ${dialectFor(driver).timestamp} NOT NULL, CONSTRAINT pk_pv_users PRIMARY KEY (id))`,
      'CREATE   TABLE pv_sessions (id VARCHAR(36) NOT NULL, user_id VARCHAR(36) NOT NULL, CONSTRAINT pk_pv_sessions PRIMARY KEY (id))',
      '  CREATE INDEX ix_pv_sessions_user ON pv_sessions (user_id)  ',
    ],
  },
  { id: '002_view_as', up: () => ['ALTER TABLE pv_sessions ADD COLUMN view_as VARCHAR(36)'] },
  {
    id: '003_rate_limits',
    up: () => [
      'CREATE TABLE pv_rate_hits (id VARCHAR(36) NOT NULL, bucket VARCHAR(100) NOT NULL, CONSTRAINT pk_pv_rate_hits PRIMARY KEY (id))',
    ],
  },
];

const PROVIDED_BY = { '001_platform': '001_baseline', '002_view_as': '003_view_as' };
const SERVER: readonly Migration[] = [
  { id: '001_server', up: () => ['CREATE TABLE pv_server (id VARCHAR(36) NOT NULL)'] },
];

function sets(over: Partial<{ platform: MigrationSet; app: MigrationSet }> = {}): MigrationSet[] {
  return [
    over.app ?? { namespace: 'app', migrations: APP },
    over.platform ?? { namespace: 'platform', migrations: PLATFORM, providedBy: PROVIDED_BY },
    { namespace: 'server', migrations: SERVER },
  ];
}

const platformWith = (
  migrations: readonly Migration[],
  providedBy: Record<string, string>,
): MigrationSet => ({ namespace: 'platform', migrations, providedBy });

type Ledger = { id: string; checksum: string; applied_at: string }[];
const ledger = (db: DbClient): Promise<Ledger> =>
  db.query('SELECT id, checksum, applied_at FROM schema_migrations ORDER BY id');
const shape = async (db: DbClient): Promise<string> =>
  JSON.stringify(
    (await introspect(db))
      .filter((t) => t.name !== 'schema_migrations')
      .toSorted((a, b) => a.name.localeCompare(b.name)),
  );
const tableNames = async (db: DbClient): Promise<string[]> =>
  (await introspect(db)).map((t) => t.name).toSorted();

for (const target of TEST_TARGETS) {
  describe.skipIf(!target.available)(`providedBy (${target.driver})`, () => {
    // Rule 1: code checks first, before schema_migrations, the lock or any set.
    describe('rule 1: code checks refuse before anything is touched', () => {
      const refusals: [string, () => MigrationSet[], string][] = [
        [
          'providedBy on the app set',
          () => sets({ app: { namespace: 'app', migrations: APP, providedBy: PROVIDED_BY } }),
          'not allowed on the "app" set',
        ],
        [
          'a providedBy set listed before app',
          () => [sets()[1] as MigrationSet, sets()[0] as MigrationSet],
          'listed before the "app" set',
        ],
        [
          'a value that names no migration in the app set',
          () => sets({ platform: platformWith(PLATFORM, { '001_platform': '009_nope' }) }),
          '"009_nope", which is not a migration of the "app" set',
        ],
        [
          'a key that names no migration of the set',
          () => sets({ platform: platformWith(PLATFORM, { '009_zz': '001_baseline' }) }),
          'names "009_zz", which is not in that set',
        ],
        [
          'provided ids that are not a prefix of the set',
          () => sets({ platform: platformWith(PLATFORM, { '002_view_as': '003_view_as' }) }),
          'must be a prefix of the set',
        ],
        [
          'a provided migration with a statement the provider lacks',
          () =>
            sets({
              platform: platformWith(
                [
                  {
                    id: '001_platform',
                    up: (d) => [
                      ...(PLATFORM[0] as Migration).up(d),
                      'CREATE TABLE pv_ghost (id INTEGER NOT NULL)',
                    ],
                  },
                ],
                { '001_platform': '001_baseline' },
              ),
            }),
          'CREATE TABLE pv_ghost (id INTEGER NOT NULL)',
        ],
        [
          'statements that appear in the provider but out of order',
          () =>
            sets({
              platform: platformWith(
                [
                  {
                    id: '001_platform',
                    up: (d) => (PLATFORM[0] as Migration).up(d).toReversed(),
                  },
                ],
                { '001_platform': '001_baseline' },
              ),
            }),
          'out of order',
        ],
      ];

      for (const [name, build, message] of refusals) {
        it(`${name}: MigrationError, on an empty database schema_migrations is not even created`, async () => {
          const t = await openTestDb(target, {});
          try {
            const err = await migrate(t.db, build()).catch((e: unknown) => e);
            expect(err).toBeInstanceOf(MigrationError);
            expect((err as Error).message).toContain(message);
            expect(await tableNames(t.db)).toEqual([]);
            // verifySchema refuses the same way, before it reads anything
            const verr = await verifySchema(t.db, build()).catch((e: unknown) => e);
            expect(verr).toBeInstanceOf(MigrationError);
            expect(verr).not.toBeInstanceOf(SchemaBehindError);
          } finally {
            await t.close();
          }
        });

        it(`${name}: an adopted database keeps every row and table unchanged`, async () => {
          const t = await openTestDb(target, {});
          try {
            await migrate(t.db, [{ namespace: 'app', migrations: APP }]);
            const rows = await ledger(t.db);
            const tables = await shape(t.db);
            const names = await tableNames(t.db);
            await expect(migrate(t.db, build())).rejects.toBeInstanceOf(MigrationError);
            expect(await ledger(t.db)).toEqual(rows);
            expect(await shape(t.db)).toBe(tables);
            expect(await tableNames(t.db)).toEqual(names);
          } finally {
            await t.close();
          }
        });
      }
    });

    // Rules 2 and 3: never runs; the row follows the provider's, with the provided migration's own checksum.
    it('rules 2, 3: a fresh database never runs a provided migration and records its row after the provider', async () => {
      const t = await openTestDb(target, {});
      try {
        const applied = await migrate(t.db, sets());
        expect(applied).toEqual([
          '001_baseline',
          'platform:001_platform',
          '002_agent',
          '003_view_as',
          'platform:002_view_as',
          'platform:003_rate_limits',
          'server:001_server',
        ]);
        const rows = await ledger(t.db);
        const sum = (id: string) => rows.find((r) => r.id === id)?.checksum;
        // its own checksum: the statements it declares, not the provider's
        expect(sum('platform:001_platform')).not.toBe(sum('001_baseline'));
        expect(sum('platform:001_platform')).toMatch(/^[0-9a-f]{64}$/);
        // running 001_platform for real would have failed on "table already exists"
        expect(await migrate(t.db, sets())).toEqual([]);
        expect(await verifySchema(t.db, sets())).toEqual({ newer: [] });
      } finally {
        await t.close();
      }
    });

    // Rules 3 and 4: an existing database adopts; its tables do not change.
    it('rules 3, 4: an existing database adopts with only ledger rows (and the one new table)', async () => {
      const t = await openTestDb(target, {});
      try {
        await migrate(t.db, [{ namespace: 'app', migrations: APP }]);
        const before = JSON.parse(await shape(t.db)) as { name: string }[];
        await expect(verifySchema(t.db, sets())).rejects.toMatchObject({
          pending: [
            'platform:001_platform',
            'platform:002_view_as',
            'platform:003_rate_limits',
            'server:001_server',
          ],
        });
        const applied = await migrate(t.db, sets());
        expect(applied).toEqual([
          'platform:001_platform',
          'platform:002_view_as',
          'platform:003_rate_limits',
          'server:001_server',
        ]);
        const after = (JSON.parse(await shape(t.db)) as { name: string }[]).filter(
          (x) => !['pv_rate_hits', 'pv_server'].includes(x.name),
        );
        expect(after).toEqual(before);
        expect(await migrate(t.db, sets())).toEqual([]);
        expect(await verifySchema(t.db, sets())).toEqual({ newer: [] });
      } finally {
        await t.close();
      }
    });

    it('rule 3: a run that finds the provider applied and the row missing writes the row first (MySQL recovery)', async () => {
      const t = await openTestDb(target, {});
      try {
        // a run cut off after the provider's row (003_view_as), before the provided row
        const cut = platformWith(PLATFORM.slice(0, 2), PROVIDED_BY);
        await migrate(t.db, sets({ platform: cut }).slice(0, 2));
        await t.db.execute("DELETE FROM schema_migrations WHERE id = 'platform:002_view_as'");
        // verifySchema: a missing provided row is pending (rule 4)
        await expect(verifySchema(t.db, sets({ platform: cut }).slice(0, 2))).rejects.toMatchObject(
          {
            pending: ['platform:002_view_as'],
          },
        );
        expect(await migrate(t.db, sets())).toEqual([
          'platform:002_view_as',
          'platform:003_rate_limits',
          'server:001_server',
        ]);
        expect(await verifySchema(t.db, sets())).toEqual({ newer: [] });
      } finally {
        await t.close();
      }
    });

    it('rule 4: history and checksum checks treat a provided row like any other', async () => {
      const t = await openTestDb(target, {});
      try {
        await migrate(t.db, sets());
        // changed: still covered by the provider, but not what was recorded
        const changed = platformWith(
          [
            {
              id: '001_platform',
              up: (d) => (PLATFORM[0] as Migration).up(d).slice(0, 2),
            },
            ...PLATFORM.slice(1),
          ],
          PROVIDED_BY,
        );
        const err = await migrate(t.db, sets({ platform: changed })).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(MigrationError);
        expect((err as Error).message).toContain(
          '"platform:001_platform" was applied and then changed',
        );
        // deleted earlier id
        const gone = platformWith(PLATFORM.slice(1), { '002_view_as': '003_view_as' });
        const err2 = await migrate(t.db, sets({ platform: gone })).catch((e: unknown) => e);
        expect(err2).toBeInstanceOf(MigrationError);
        expect((err2 as Error).message).toContain('"platform:001_platform" is not in the code');
      } finally {
        await t.close();
      }
    });

    // Rule 5: an older build over a database a newer one migrated.
    describe('rule 5: rollback', () => {
      it('code with no platform set: platform:* rows are tolerated, nothing applied, one warning, no throw', async () => {
        const t = await openTestDb(target, {});
        try {
          await migrate(t.db, sets());
          const rows = await ledger(t.db);
          const warn = vi.fn<(message: string, fields: Record<string, unknown>) => void>();
          const old: MigrationSet[] = [{ namespace: 'app', migrations: APP }];
          expect(await migrate(t.db, old, undefined, { warn })).toEqual([]);
          expect(warn).toHaveBeenCalledTimes(1);
          expect(warn.mock.calls[0]?.[1]).toEqual({
            newer: [
              'platform:001_platform',
              'platform:002_view_as',
              'platform:003_rate_limits',
              'server:001_server',
            ],
          });
          expect(await ledger(t.db)).toEqual(rows);
          // verifySchema says the same thing, in the same words
          const warnV = vi.fn<(message: string, fields: Record<string, unknown>) => void>();
          await verifySchema(t.db, old, { warn: warnV });
          expect(warnV.mock.calls[0]).toEqual(warn.mock.calls[0]);
          // the plain array form (the app set alone) is the older template's call
          expect(await migrate(t.db, APP)).toEqual([]);
        } finally {
          await t.close();
        }
      });

      it("a newer id after a known set's last migration: tolerated, nothing applied, warned", async () => {
        const t = await openTestDb(target, {});
        try {
          await migrate(t.db, sets());
          const warn = vi.fn<(message: string, fields: Record<string, unknown>) => void>();
          const older = sets({
            platform: platformWith(PLATFORM.slice(0, 2), PROVIDED_BY),
          });
          expect(await migrate(t.db, older.slice(0, 2), undefined, { warn })).toEqual([]);
          expect(warn).toHaveBeenCalledWith(expect.stringContaining('newer deployment'), {
            newer: ['platform:003_rate_limits', 'server:001_server'],
          });
        } finally {
          await t.close();
        }
      });

      it('a deleted or renamed earlier id and a changed checksum still throw', async () => {
        const t = await openTestDb(target, {});
        try {
          await migrate(t.db, sets());
          const renamed = platformWith(
            [{ ...(PLATFORM[0] as Migration), id: '001_renamed' }, ...PLATFORM.slice(1)],
            { '001_renamed': '001_baseline', '002_view_as': '003_view_as' },
          );
          await expect(migrate(t.db, sets({ platform: renamed }))).rejects.toThrow(
            /"platform:001_platform" is not in the code/,
          );
          const editedApp = [
            { id: '001_baseline', up: () => ['CREATE TABLE pv_other (id INTEGER)'] },
            ...APP.slice(1),
          ];
          await expect(
            migrate(t.db, [{ namespace: 'app', migrations: editedApp }]),
          ).rejects.toThrow(/was applied and then changed/);
        } finally {
          await t.close();
        }
      });
    });

    it('rule 6: schema_migrations keeps its three columns and marks nothing as provided', async () => {
      const t = await openTestDb(target, {});
      try {
        await migrate(t.db, sets());
        const table = (await introspect(t.db)).find((x) => x.name === 'schema_migrations');
        expect(table?.columns.map((c) => c.name)).toEqual(['id', 'checksum', 'applied_at']);
      } finally {
        await t.close();
      }
    });

    // Reviewer note (J0): a missing provided row is "behind", by class, so a deploy's migrate step writes it.
    it('rule 4: verifySchema reports a missing provided row as SchemaBehindError, and migrate writes it', async () => {
      const t = await openTestDb(target, {});
      try {
        // the provided row is the set's last (a row before a later one is "out of order", rule 4's history check)
        const cut = sets({ platform: platformWith(PLATFORM.slice(0, 2), PROVIDED_BY) }).slice(0, 2);
        await migrate(t.db, cut);
        await t.db.execute("DELETE FROM schema_migrations WHERE id = 'platform:002_view_as'");
        const err = await verifySchema(t.db, cut).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SchemaBehindError);
        expect((err as SchemaBehindError).pending).toEqual(['platform:002_view_as']);
        expect(await migrate(t.db, cut)).toEqual(['platform:002_view_as']);
        expect(await verifySchema(t.db, cut)).toEqual({ newer: [] });
      } finally {
        await t.close();
      }
    });

    // Reviewer note (J0): two runners over one database. One applies; the other waits on the lock,
    // reads the winner's rows and applies nothing. SQLite is one process with one connection, so
    // both runners share the client and its transaction lock orders them; Postgres and MySQL get
    // a second client on the same database (their own advisory lock decides).
    describe('two concurrent runners', () => {
      const starts: [string, (db: DbClient) => Promise<void>, string[]][] = [
        [
          'an empty database',
          async () => undefined,
          [
            '001_baseline',
            'platform:001_platform',
            '002_agent',
            '003_view_as',
            'platform:002_view_as',
            'platform:003_rate_limits',
            'server:001_server',
          ],
        ],
        [
          'an existing database that adopts',
          async (db) => {
            await migrate(db, [{ namespace: 'app', migrations: APP }]);
          },
          [
            'platform:001_platform',
            'platform:002_view_as',
            'platform:003_rate_limits',
            'server:001_server',
          ],
        ],
      ];
      for (const [name, prepare, expected] of starts) {
        it(`${name}: one applies, the other applies nothing, the ledger is consistent`, async () => {
          const t = await openTestDb(target, {});
          const second = target.driver === 'sqlite' ? t.db : await createDbClient(t.url);
          try {
            await prepare(t.db);
            const before =
              name === 'an empty database' ? [] : (await ledger(t.db)).map((r) => r.id);
            const [a, b] = await Promise.all([migrate(t.db, sets()), migrate(second, sets())]);
            const [winner, loser] = a.length >= b.length ? [a, b] : [b, a];
            expect(winner).toEqual(expected);
            expect(loser).toEqual([]);
            const rows = await ledger(t.db);
            // every id once (the primary key would have refused a second), none lost, none extra
            expect(rows.map((r) => r.id).toSorted()).toEqual([...before, ...expected].toSorted());
            expect(await verifySchema(t.db, sets())).toEqual({ newer: [] });
            expect(await migrate(second, sets())).toEqual([]);
          } finally {
            if (second !== t.db) await second.close();
            await t.close();
          }
        });
      }
    });
  });
}

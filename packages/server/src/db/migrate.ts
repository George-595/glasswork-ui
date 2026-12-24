import { createHash } from 'node:crypto';
import { dialectFor } from './dialect.ts';
import { DbQueryError } from './errors.ts';
import type { Migration, MigrationSet, MigrationSets } from './migration.ts';
import type { DbClient, DbExecutor } from './types.ts';

/* Applies pending migrations in id order and records each in schema_migrations together
   with a checksum of the statements it ran.

   WHEN it runs: during the deploy, once, never on a request. Vercel runs `server/cli/migrate.ts
   --deploy` in the build (a failure fails the build, so nothing is promoted); Docker and
   `npm run dev` run it at boot (server/main.ts), which is safe with several containers because
   of the lock below. A Vercel function only calls `verifySchema`, which reads one table.

   HOW it is made safe to run twice at once:
   - Postgres: the whole run is ONE transaction. It takes
     `pg_advisory_xact_lock` first, a transaction-scoped lock, so it works through PgBouncer's
     transaction pooling (a session-level lock would not) and is released if the process dies.
     The second runner waits, then reads the winner's rows and applies nothing. `lock_timeout`
     and `statement_timeout` are set LOCAL, so a migration that would queue behind live queries
     gives up instead of stalling every request. DDL is transactional here: every pending
     migration commits together or not at all.
   - MySQL: DDL commits implicitly, so there is no all-or-nothing. A named lock (`GET_LOCK`) on
     the pinned connection serialises runners; each migration's row is committed with it.
   - SQLite: one process, and the single transaction is enough.

   Append-only is enforced, not hoped for. Before applying anything, every row already in
   schema_migrations is checked against the code:
   - an applied id the code does not know (a migration was deleted or renamed);
   - an applied id whose checksum differs from the code's statements (it was edited);
   - a pending migration that sorts before one already applied (added out of order).
   Any of these throws MigrationError and nothing is applied.

   Adoption (`providedBy`). A set may say which of its migrations an `app` migration already
   made (the shared server package's platform tables, made by an app's own baseline). Those never
   run; their rows are written with the provider's, so an existing database adopts the set without
   one table changing. The code checks for that (set after `app`, a prefix of the set, statements
   covered by the provider's) are pure functions of the code and the driver and run first, before
   `schema_migrations` is created, the lock is taken or any set is looked at, so a refusal changes
   nothing on any driver, MySQL included.

   Namespaces. The migrations come as sets, each with a namespace: the app's own (`app`) and,
   later, the shared server package's. Each set has its own order: the checks above run per
   namespace, so a package release that adds a migration never trips the app's order check and
   the reverse. Sets apply in the order given, each in id order. In schema_migrations an `app` id
   is stored bare (so a database migrated before namespaces existed reads the same), any other as
   `<namespace>:<id>`. A plain array of migrations is the `app` set.

   Rollback. `migrate` tolerates what `verifySchema` tolerates: rows of a namespace this code has
   no set for and ids that sort after a known set's last migration (a newer deployment migrated).
   It applies what is pending, leaves those rows alone and reports them through `warn`.

   `verifySchema` is the read-only boot check of a deployed function. It is more forgiving in
   exactly one way: an applied id that sorts AFTER the code's last migration is allowed, because
   a newer deployment migrated the database and this one (still serving until promotion, or
   after an Instant Rollback) must keep working. That is why, from 007 on, every migration
   must be backward-compatible with the previous release (migrations/README.md).
   Returns the ids applied. */

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

/** The database is behind the code: a migration in this build has not been applied yet. The
    deploy has not finished (or failed); a function answers 503 "updating" until it has. */
export class SchemaBehindError extends MigrationError {
  readonly pending: readonly string[];
  constructor(pending: readonly string[]) {
    super(
      `The database is behind the code: ${pending.join(', ')} ${
        pending.length === 1 ? 'has' : 'have'
      } not been applied. The deploy applies migrations before it serves; run \`npm run db:migrate\` against this database.`,
    );
    this.name = 'SchemaBehindError';
    this.pending = pending;
  }
}

const RESET_HINT =
  'In development, reset the local database with `npm run db:reset`. ' +
  'Never edit a migration that has been applied anywhere: add a new one.';

/** The one advisory-lock key every runner of this app contends on. */
const PG_LOCK_KEY = 7354812001;
const MYSQL_LOCK_NAME = 'app_migrate';
const MYSQL_LOCK_WAIT_SECONDS = 30;

/** sha256 of the statements a migration runs on this driver. */
export function checksum(statements: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(statements)).digest('hex');
}

type AppliedRow = { id: string; checksum: string };

/** The namespace of the app's own migrations, stored without a prefix. */
export const APP_NAMESPACE = 'app';
const NAMESPACE = /^[a-z][a-z0-9-]{0,30}$/;

/** The id a migration is recorded under in schema_migrations. */
export function ledgerId(namespace: string, id: string): string {
  return namespace === APP_NAMESPACE ? id : `${namespace}:${id}`;
}

/** The namespace and id a schema_migrations row names. */
export function parseLedgerId(key: string): { namespace: string; id: string } {
  const at = key.indexOf(':');
  return at < 0
    ? { namespace: APP_NAMESPACE, id: key }
    : { namespace: key.slice(0, at), id: key.slice(at + 1) };
}

interface IndexedSet {
  namespace: string;
  ordered: Migration[];
  byId: Map<string, Migration>;
  /** This set's id -> the app migration that already made it. */
  provided: Map<string, string>;
}

export function toSets(sets: MigrationSets): readonly MigrationSet[] {
  const list = sets as readonly (Migration | MigrationSet)[];
  if (list.every((s): s is MigrationSet => 'namespace' in s)) return list;
  if (list.some((s) => 'namespace' in s))
    throw new Error('Pass either migrations (the app set) or migration sets, not a mix.');
  return [{ namespace: APP_NAMESPACE, migrations: list as readonly Migration[] }];
}

const squash = (statement: string): string => statement.replace(/\s+/g, ' ').trim();

/** The first of `wanted` that does not appear, in order, within `have` (whitespace collapsed). */
function firstUncovered(wanted: readonly string[], have: readonly string[]): string | undefined {
  const pool = have.map(squash);
  let from = 0;
  for (const statement of wanted) {
    const at = pool.indexOf(squash(statement), from);
    if (at < 0) return squash(statement);
    from = at + 1;
  }
  return undefined;
}

/** The code checks of `providedBy` (pure: the code and the driver, no database). */
function checkProvided(sets: readonly IndexedSet[], driver: DbClient['driver']): void {
  const appAt = sets.findIndex((s) => s.namespace === APP_NAMESPACE);
  const app = sets[appAt];
  sets.forEach((set, at) => {
    if (set.provided.size === 0) return;
    const ns = set.namespace;
    if (ns === APP_NAMESPACE) {
      throw new MigrationError('providedBy is not allowed on the "app" set: it is the provider.');
    }
    if (appAt >= 0 && at < appAt) {
      throw new MigrationError(
        `Set "${ns}" has providedBy but is listed before the "app" set: list it after.`,
      );
    }
    const provided = set.ordered.filter((m) => set.provided.has(m.id));
    for (const id of set.provided.keys()) {
      if (!set.byId.has(id)) {
        throw new MigrationError(`providedBy of "${ns}" names "${id}", which is not in that set.`);
      }
    }
    if (!provided.every((m, i) => set.ordered[i] === m)) {
      throw new MigrationError(
        `The provided migrations of "${ns}" must be a prefix of the set: ` +
          `${provided.map((m) => m.id).join(', ')} are not its first ${provided.length}.`,
      );
    }
    for (const m of provided) {
      const providerId = set.provided.get(m.id) as string;
      const provider = app?.byId.get(providerId);
      if (!provider) {
        throw new MigrationError(
          `"${ledgerId(ns, m.id)}" is provided by "${providerId}", which is not a migration of the "app" set.`,
        );
      }
      const missing = firstUncovered(m.up(driver), provider.up(driver));
      if (missing !== undefined) {
        throw new MigrationError(
          `"${ledgerId(ns, m.id)}" is provided by "${providerId}", but this statement of it is missing ` +
            `from the provider, or out of order there (${driver}): ${missing}`,
        );
      }
    }
  });
}

function indexSets(sets: MigrationSets, driver: DbClient['driver']): IndexedSet[] {
  const seen = new Set<string>();
  const indexed = toSets(sets).map(({ namespace, migrations, providedBy }) => {
    if (!NAMESPACE.test(namespace)) throw new Error(`Bad migration namespace "${namespace}"`);
    if (seen.has(namespace)) throw new Error(`Migration namespace "${namespace}" given twice`);
    seen.add(namespace);
    const ordered = migrations.toSorted((a, b) => a.id.localeCompare(b.id));
    const byId = new Map<string, Migration>();
    for (const m of ordered) {
      if (m.id.includes(':')) throw new Error(`Migration id ${m.id} may not contain ":"`);
      if (byId.has(m.id)) throw new Error(`Duplicate migration id ${m.id}`);
      byId.set(m.id, m);
    }
    return { namespace, ordered, byId, provided: new Map(Object.entries(providedBy ?? {})) };
  });
  checkProvided(indexed, driver);
  return indexed;
}

/** The applied rows of one namespace, keyed by bare id. Rows of a namespace the code has no set
    for are returned under that namespace too. */
function byNamespace(done: Map<string, string>): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const [key, sum] of done) {
    const { namespace, id } = parseLedgerId(key);
    const rows = out.get(namespace) ?? new Map<string, string>();
    rows.set(id, sum);
    out.set(namespace, rows);
  }
  return out;
}

/** True when `err` is the database saying a table does not exist, on any driver. */
function isMissingTable(err: unknown): boolean {
  if (!(err instanceof DbQueryError)) return false;
  const cause = err.cause as { code?: unknown; message?: unknown } | undefined;
  if (err.driver === 'postgres') return cause?.code === '42P01';
  if (err.driver === 'mysql') return cause?.code === 'ER_NO_SUCH_TABLE';
  return typeof cause?.message === 'string' && cause.message.includes('no such table');
}

/** True when `err` is the database saying a column does not exist, on any driver. */
function isMissingColumn(err: unknown): boolean {
  if (!(err instanceof DbQueryError)) return false;
  const cause = err.cause as { code?: unknown; message?: unknown } | undefined;
  if (err.driver === 'postgres') return cause?.code === '42703';
  if (err.driver === 'mysql') return cause?.code === 'ER_BAD_FIELD_ERROR';
  return typeof cause?.message === 'string' && cause.message.includes('no such column');
}

async function readApplied(exec: DbExecutor): Promise<Map<string, string>> {
  let rows: AppliedRow[];
  try {
    rows = await exec.query<AppliedRow>('SELECT id, checksum FROM schema_migrations');
  } catch (err) {
    // no table yet is the caller's to answer; a refused connection or a timeout is only itself
    if (!isMissingColumn(err)) throw err;
    throw new MigrationError(
      `schema_migrations has no checksum column: this database was made by an older template. ${RESET_HINT}`,
    );
  }
  return new Map(rows.map((r) => [r.id, r.checksum]));
}

/** Refuses a history that disagrees with the code, one namespace at a time. `allowNewer` lets
    applied ids that sort after a namespace's last migration through, and rows of a namespace this
    code does not know (a newer deployment migrated: verifySchema and migrate both); it returns
    their ledger ids. */
function checkHistory(
  done: Map<string, string>,
  sets: readonly IndexedSet[],
  driver: DbClient['driver'],
  allowNewer: boolean,
): string[] {
  const newer: string[] = [];
  const known = new Map(sets.map((s) => [s.namespace, s]));
  for (const [namespace, rows] of byNamespace(done)) {
    const set = known.get(namespace);
    const lastInCode = set?.ordered.at(-1)?.id;
    for (const [id, applied] of rows) {
      const key = ledgerId(namespace, id);
      const m = set?.byId.get(id);
      if (!m) {
        if (allowNewer && (set === undefined || (lastInCode !== undefined && id > lastInCode))) {
          newer.push(key);
          continue;
        }
        throw new MigrationError(
          `Applied migration "${key}" is not in the code: it was deleted or renamed. ${RESET_HINT}`,
        );
      }
      if (checksum(m.up(driver)) !== applied) {
        throw new MigrationError(`Migration "${key}" was applied and then changed. ${RESET_HINT}`);
      }
    }
  }
  return newer.toSorted();
}

const NEWER_MESSAGE = 'the database was migrated by a newer deployment than this one';

export interface MigrateOptions {
  /** Told about rows a newer deployment wrote (unknown namespaces, ids after a set's last). */
  warn?: (message: string, fields: Record<string, unknown>) => void;
}

/** Applies every pending migration; returns the ledger ids written, in order (a provided
    migration's id is listed when its row is written, though it never runs). Rows of a
    namespace this code has no set for, and ids after a known set's last, are left alone and
    reported through `opts.warn`: an older build can boot over a database a newer one migrated. */
export async function migrate(
  db: DbClient,
  migrations: MigrationSets,
  now: () => Date = () => new Date(),
  opts: MigrateOptions = {},
): Promise<string[]> {
  // Pure checks of the code first: before the table, the lock or any set (nothing to undo on MySQL).
  const sets = indexSets(migrations, db.driver);
  const ts = dialectFor(db.driver).timestamp;

  return db.transaction(async (tx) => {
    // The lock comes first, so a second runner reads the winner's rows, not an empty table.
    if (db.driver === 'postgres') {
      // statement_timeout first, so waiting for a stuck holder of the lock is bounded too
      await tx.execute("SET LOCAL statement_timeout = '120s'");
      await tx.execute(`SELECT pg_advisory_xact_lock(${PG_LOCK_KEY})`);
      await tx.execute("SET LOCAL lock_timeout = '10s'");
    } else if (db.driver === 'mysql') {
      const [got] = await tx.query<{ got: number | string | null }>(
        'SELECT GET_LOCK(?, ?) AS got',
        [MYSQL_LOCK_NAME, MYSQL_LOCK_WAIT_SECONDS],
      );
      if (Number(got?.got) !== 1) {
        throw new MigrationError(
          `Another process is migrating this database (waited ${MYSQL_LOCK_WAIT_SECONDS}s for the "${MYSQL_LOCK_NAME}" lock).`,
        );
      }
    }
    try {
      await tx.execute(
        `CREATE TABLE IF NOT EXISTS schema_migrations (
          id VARCHAR(100) NOT NULL,
          checksum CHAR(64) NOT NULL,
          applied_at ${ts} NOT NULL,
          CONSTRAINT pk_schema_migrations PRIMARY KEY (id)
        )`,
      );

      const done = await readApplied(tx);
      const newer = checkHistory(done, sets, db.driver, true);
      const doneBy = byNamespace(done);
      for (const set of sets) {
        const rows = doneBy.get(set.namespace) ?? new Map<string, string>();
        const lastApplied = [...rows.keys()].toSorted().at(-1);
        for (const m of set.ordered) {
          if (!rows.has(m.id) && lastApplied !== undefined && m.id < lastApplied) {
            const key = ledgerId(set.namespace, m.id);
            const last = ledgerId(set.namespace, lastApplied);
            throw new MigrationError(
              `Migration "${key}" is new but sorts before the applied "${last}". ` +
                `Give it an id after "${lastApplied}". ${RESET_HINT}`,
            );
          }
        }
      }

      if (newer.length > 0) opts.warn?.(NEWER_MESSAGE, { newer });

      const applied: string[] = [];
      const record = async (key: string, statements: readonly string[]): Promise<void> => {
        await tx.execute(
          'INSERT INTO schema_migrations (id, checksum, applied_at) VALUES (?, ?, ?)',
          [key, checksum(statements), now()],
        );
        done.set(key, checksum(statements));
        applied.push(key);
      };
      // The rows of the provided migrations an app migration made, written with that
      // migration's own row (the same transaction, or straight after it on MySQL).
      const recordProvidedBy = async (providerId: string): Promise<void> => {
        for (const set of sets) {
          for (const m of set.ordered) {
            if (set.provided.get(m.id) !== providerId) continue;
            const key = ledgerId(set.namespace, m.id);
            if (!done.has(key)) await record(key, m.up(db.driver));
          }
        }
      };
      for (const set of sets) {
        for (const m of set.ordered) {
          const key = ledgerId(set.namespace, m.id);
          if (done.has(key)) continue;
          const providerId = set.provided.get(m.id);
          if (providerId !== undefined) {
            // Never runs. The provider is applied by now (the app set came first): this is a
            // database that adopts, or a MySQL run that was cut off between the two rows.
            await record(key, m.up(db.driver));
            if (db.driver === 'mysql') await tx.execute('COMMIT');
            continue;
          }
          const statements = m.up(db.driver);
          for (const sql of statements) await tx.execute(sql);
          await record(key, statements);
          if (set.namespace === APP_NAMESPACE) await recordProvidedBy(m.id);
          // MySQL commits DDL implicitly; commit the rows with it so a later failure cannot
          // leave an applied migration unrecorded.
          if (db.driver === 'mysql') await tx.execute('COMMIT');
        }
      }
      return applied;
    } finally {
      if (db.driver === 'mysql') {
        await tx.execute('DO RELEASE_LOCK(?)', [MYSQL_LOCK_NAME]).catch(() => undefined);
      }
    }
  });
}

export interface SchemaStatus {
  /** Applied ids that sort after the code's last migration: a newer deployment migrated. */
  newer: string[];
}

/**
 * The read-only boot check. One SELECT on schema_migrations, no DDL, no lock, no write.
 * - a checksum that differs, or an unknown applied id that sorts before the code's last one:
 *   MigrationError (the history disagrees with this code);
 * - a migration in the code that is not applied: SchemaBehindError (the deploy has not
 *   migrated this database yet);
 * - an unknown applied id that sorts after the code's last one: allowed, reported in `newer`
 *   and through `warn`, so an older deployment keeps serving a database a newer one migrated.
 */
export async function verifySchema(
  db: DbExecutor,
  migrations: MigrationSets,
  opts: { warn?: (message: string, fields: Record<string, unknown>) => void } = {},
): Promise<SchemaStatus> {
  const sets = indexSets(migrations, db.driver);
  const all = sets.flatMap((s) => s.ordered.map((m) => ledgerId(s.namespace, m.id)));
  let done: Map<string, string>;
  try {
    done = await readApplied(db);
  } catch (err) {
    if (isMissingTable(err)) throw new SchemaBehindError(all);
    throw err;
  }
  const newer = checkHistory(done, sets, db.driver, true);
  const pending = all.filter((key) => !done.has(key));
  if (pending.length > 0) throw new SchemaBehindError(pending);
  if (newer.length > 0) {
    opts.warn?.(NEWER_MESSAGE, { newer });
  }
  return { newer };
}

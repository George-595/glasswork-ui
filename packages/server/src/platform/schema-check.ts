import { introspect, type TableInfo } from '../db/introspect.ts';
import type { DbClient } from '../db/types.ts';
import { EXPECTED_SHAPE } from './expected-shape.ts';
import { PLATFORM_TABLES } from './migrations.ts';

/* Does a live database hold the platform tables the package declares? Read-only: it runs the
   catalogue reads of `introspect()` (sqlite_master and PRAGMAs, pg_catalog and
   information_schema, information_schema) and nothing else. It never migrates, never writes and
   reads no row of any table, so it is safe to point at a production database, and what it
   prints is object names only, never data.

   `missing`: something the platform needs is not there (an error). `different`: it is there but
   not the same (a column's type or nullability, a key's columns, an ON DELETE rule): an error.
   `extra`: something the app added to a platform table (a nullable column, an index, a foreign
   key, a check) or an index the platform never made: listed, allowed. Tables that are not the
   platform's are not looked at.

   The expected shape is `expected-shape.ts`, per driver, written from a fresh database; a
   `test:db` case regenerates it and fails when the file has drifted from the migrations. */

export interface PlatformSchemaReport {
  missing: string[];
  different: string[];
  extra: string[];
  /** No `missing` and no `different`. */
  ok: boolean;
}

const byName = <T extends { name: string }>(list: readonly T[]): Map<string, T> =>
  new Map(list.map((x) => [x.name, x]));
const same = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

function compareTable(
  want: TableInfo,
  have: TableInfo,
  out: { missing: string[]; different: string[]; extra: string[] },
): void {
  const t = want.name;
  const columns = byName(have.columns);
  for (const c of want.columns) {
    const live = columns.get(c.name);
    if (!live) out.missing.push(`${t}.${c.name}`);
    else if (live.type !== c.type || live.nullable !== c.nullable || live.precision !== c.precision)
      out.different.push(`${t}.${c.name}`);
  }
  const wantColumns = byName(want.columns);
  for (const c of have.columns) if (!wantColumns.has(c.name)) out.extra.push(`${t}.${c.name}`);

  if (want.primaryKey) {
    if (!have.primaryKey) out.missing.push(`${t} primary key`);
    else if (!same(want.primaryKey.columns, have.primaryKey.columns))
      out.different.push(`${t} primary key`);
  }

  const fks = byName(have.foreignKeys);
  for (const f of want.foreignKeys) {
    const live = fks.get(f.name);
    if (!live) out.missing.push(`${t} foreign key ${f.name}`);
    else if (
      !same(f.columns, live.columns) ||
      f.refTable !== live.refTable ||
      f.onDelete !== live.onDelete
    )
      out.different.push(`${t} foreign key ${f.name}`);
  }
  const wantFks = byName(want.foreignKeys);
  for (const f of have.foreignKeys)
    if (!wantFks.has(f.name)) out.extra.push(`${t} foreign key ${f.name}`);

  const indexes = byName(have.indexes);
  for (const i of want.indexes) {
    const live = indexes.get(i.name);
    if (!live) out.missing.push(`${t} index ${i.name}`);
    else if (!same(i.columns, live.columns) || i.unique !== live.unique)
      out.different.push(`${t} index ${i.name}`);
  }
  const wantIndexes = byName(want.indexes);
  for (const i of have.indexes)
    if (!wantIndexes.has(i.name)) out.extra.push(`${t} index ${i.name}`);

  const checks = new Set(have.checks);
  for (const c of want.checks) if (!checks.has(c)) out.missing.push(`${t} check ${c}`);
  const wantChecks = new Set(want.checks);
  for (const c of have.checks) if (!wantChecks.has(c)) out.extra.push(`${t} check ${c}`);
}

/** The pure part: `want` (the declared tables) against `have` (what a database reports). */
export function compareShape(
  want: readonly TableInfo[],
  have: readonly TableInfo[],
): PlatformSchemaReport {
  const live = byName(have);
  const out = { missing: [] as string[], different: [] as string[], extra: [] as string[] };
  const wanted = byName(want);
  for (const name of PLATFORM_TABLES) {
    const table = wanted.get(name);
    if (!table) continue;
    const found = live.get(name);
    if (!found) out.missing.push(`table ${name}`);
    else compareTable(table, found, out);
  }
  for (const list of Object.values(out)) list.sort();
  return { ...out, ok: out.missing.length === 0 && out.different.length === 0 };
}

/** Compares the live platform tables with the shape the package declares for this driver. */
export async function checkPlatformSchema(db: DbClient): Promise<PlatformSchemaReport> {
  return compareShape(EXPECTED_SHAPE[db.driver], await introspect(db));
}

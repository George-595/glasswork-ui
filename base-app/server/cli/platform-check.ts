import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDbClient } from '@apps/server/db';
import { checkPlatformSchema } from '@apps/server/platform';
import { databaseUrlFor, describeTarget, type Io } from './migrate.ts';

/* Does this database hold the platform tables the package declares?
     node server/cli/platform-check.ts        (`npm run db:platform-check`)

   Read-only: it reads the database's catalogue (table, column, key and index names) and nothing
   else. It never migrates, never writes and reads no row of any table, so it is safe to point at
   a production database before a deploy that adopts the platform tables
   (docs/SERVER-PLATFORM.md, section 6), and what it prints is object names only, never data.

   missing    the platform needs it and it is not there            exit 1
   different  it is there but not the same (type, key, rule)       exit 1
   extra      this app added it (a column, an index): listed, allowed
   Exit 0 when nothing is missing or different, 1 when something is, 2 bad usage.

   Which database: the same variables as migrate.ts (MIGRATION_DATABASE_URL, else
   DATABASE_URL_UNPOOLED, else DATABASE_URL). Never prints a password. */

export async function runCli(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  io: Io = { info: console.info, error: console.error },
): Promise<number> {
  if (argv.length > 0) {
    io.error('usage: node server/cli/platform-check.ts');
    return 2;
  }
  const url = databaseUrlFor(env);
  if (!url) {
    io.error(
      'platform-check: no database. Set MIGRATION_DATABASE_URL, DATABASE_URL_UNPOOLED or DATABASE_URL.',
    );
    return 1;
  }
  const target = describeTarget(url);
  let db: Awaited<ReturnType<typeof createDbClient>> | undefined;
  try {
    db = await createDbClient(url, { poolMax: 1, statementTimeoutMs: 60_000 });
    const report = await checkPlatformSchema(db);
    io.info(`platform-check: ${target} (${db.driver})`);
    for (const [label, names] of [
      ['missing', report.missing],
      ['different', report.different],
      ['extra', report.extra],
    ] as const) {
      if (names.length > 0) io.info(`  ${label}: ${names.join('; ')}`);
    }
    io.info(
      report.ok
        ? `platform-check: the platform tables are as declared${report.extra.length > 0 ? ` (${report.extra.length} added by the app)` : ''}`
        : 'platform-check: the platform tables are NOT as declared',
    );
    return report.ok ? 0 : 1;
  } catch (err) {
    // never the driver's own message: it can carry a host or a user name
    const code = (err as { code?: unknown } | null)?.code;
    io.error(
      `platform-check: failed on ${target}: ${err instanceof Error ? err.name : 'error'}${typeof code === 'string' ? ` (${code})` : ''}`,
    );
    return 1;
  } finally {
    await db?.close().catch(() => undefined);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  runCli(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`platform-check: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    },
  );
}

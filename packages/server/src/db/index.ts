import { createMysqlClient } from './mysql.ts';
import { createPostgresClient, type PostgresOptions } from './postgres.ts';
import { createSqliteClient, type SqliteOptions } from './sqlite.ts';
import type { DbClient } from './types.ts';
import { parseDatabaseUrl } from './url.ts';

export { DbConfigError, DbQueryError, isUniqueViolation } from './errors.ts';
export { toPostgresPlaceholders } from './placeholders.ts';
export type {
  DbClient,
  DbDriver,
  DbExecutor,
  ExecResult,
  ParsedDbUrl,
  Row,
  SqlParam,
  TransactionOptions,
} from './types.ts';
export { parseDatabaseUrl, redactUrl } from './url.ts';

/**
 * Opens the database named by `url`. The Postgres and MySQL driver modules load their
 * packages (`pg`, `mysql2`) only when that driver is chosen.
 */
export async function createDbClient(
  url: string,
  options: PostgresOptions & SqliteOptions = {},
): Promise<DbClient> {
  const parsed = parseDatabaseUrl(url);
  switch (parsed.driver) {
    case 'sqlite':
      return createSqliteClient(parsed.path, options);
    case 'postgres':
      return createPostgresClient(parsed.url, options);
    case 'mysql':
      return createMysqlClient(parsed.url);
  }
}
export {
  type AfterCommitHook,
  afterCommit,
  isAfterCommitTx,
  withAfterCommit,
} from './after-commit.ts';
export { type Dialect, dialectFor } from './dialect.ts';
export {
  type ColumnInfo,
  type ForeignKeyInfo,
  type IndexInfo,
  introspect,
  type TableInfo,
} from './introspect.ts';
export {
  APP_NAMESPACE,
  checksum,
  ledgerId,
  type MigrateOptions,
  MigrationError,
  migrate,
  parseLedgerId,
  SchemaBehindError,
  type SchemaStatus,
  verifySchema,
} from './migrate.ts';
export type { Migration, MigrationSet, MigrationSets } from './migration.ts';
export { createMysqlClient } from './mysql.ts';
export {
  createPostgresClient,
  POSTGRES_TIMEOUTS,
  type PostgresOptions,
  postgresPoolConfig,
} from './postgres.ts';
export {
  createSqliteClient,
  isStorageIoError,
  type SqliteOptions,
  UnsafeDatabasePath,
} from './sqlite.ts';
export { querySummary, tracedDb } from './traced.ts';

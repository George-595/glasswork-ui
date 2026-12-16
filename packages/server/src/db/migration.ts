import type { DbDriver } from './types.ts';

/* A versioned schema change. `id` sorts in the order migrations apply
   ("001_core", "002_auth"…) and is recorded in schema_migrations once applied.
   `up` returns the statements for a driver: write portable SQL (VARCHAR with a
   length for keys, INTEGER, DOUBLE PRECISION, TEXT) and branch on the driver
   only where the dialects really differ. Never edit a migration once it has
   shipped: add a new one. */
export interface Migration {
  id: string;
  up: (driver: DbDriver) => readonly string[];
}

/** The migrations of one namespace: `app` for the app's own, another name for a package's. */
export interface MigrationSet {
  namespace: string;
  migrations: readonly Migration[];
  /** Migrations of this set that an `app` migration already made: this set's id -> the app id.
      Such a migration never runs; its row is written when the app one is applied (or found
      applied). The set must be listed after `app`, the ids must be a prefix of the set's, and
      each one's statements must appear in order in the app migration's: the runner checks all
      three before it touches the database. */
  providedBy?: Readonly<Record<string, string>>;
}

/** What the runner takes: the app's migrations alone, or sets with their namespaces. */
export type MigrationSets = readonly Migration[] | readonly MigrationSet[];

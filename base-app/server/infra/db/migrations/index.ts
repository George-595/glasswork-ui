import { SERVER_MIGRATIONS } from '@glassyard/server/agents';
import type { Migration, MigrationSet } from '@glassyard/server/db';
import { ERROR_MIGRATIONS } from '@glassyard/server/errors';
import { BASELINE_PROVIDED_BY, PLATFORM_MIGRATIONS } from '@glassyard/server/platform';
import { migration001 } from './001_baseline.ts';
import { migration002 } from './002_agent.ts';
import { migration003 } from './003_view_as.ts';

export type { Migration } from '@glassyard/server/db';

/* Every migration, in order. Adding one: a new NNN_name.ts file and one line here. */
export const MIGRATIONS: readonly Migration[] = [migration001, migration002, migration003];

/* What a database is migrated to: the app's own migrations (their ids stay bare, so a database
   migrated before namespaces existed reads the same), the package's platform tables (users,
   sessions, jobs and the rest, which `001_baseline` and `003_view_as` above already made: their
   migrations never run here, only their ledger rows are written, `platform:001_platform`) and
   the package's agent-access tables (`server:001_agent_access`, docs/AGENT-ACCESS.md) and the
   package's error groups and alert outbox (`errors:001_…`, `error_groups` and `error_alerts`).
   Everything that migrates or verifies a real
   database passes these; a test of something that needs only the app's tables may pass MIGRATIONS. */
export const MIGRATION_SETS: readonly MigrationSet[] = [
  { namespace: 'app', migrations: MIGRATIONS },
  { namespace: 'platform', migrations: PLATFORM_MIGRATIONS, providedBy: BASELINE_PROVIDED_BY },
  { namespace: 'server', migrations: SERVER_MIGRATIONS },
  { namespace: 'errors', migrations: ERROR_MIGRATIONS },
];

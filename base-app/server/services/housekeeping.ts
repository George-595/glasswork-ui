import type { DbClient } from '@apps/server/db';
import {
  RETENTION as PACKAGE_RETENTION,
  type HousekeepingOptions as PackageHousekeepingOptions,
  registerHousekeeping as registerPackageHousekeeping,
} from '@apps/server/jobs';
import type { JobDefinition, JobsService } from './jobs.ts';

/* The scheduled jobs that keep the tables small are `@apps/server/jobs`' `registerHousekeeping`
   (its header lists them). The template runs the defaults and no extra sweeps; services/index.ts
   passes the rate-limit store's sweep here when that lands. */
export const RETENTION = PACKAGE_RETENTION;
export type HousekeepingOptions = PackageHousekeepingOptions;

export function registerHousekeeping(
  jobs: JobsService,
  db: DbClient,
  opts: HousekeepingOptions = {},
): JobDefinition<undefined>[] {
  return registerPackageHousekeeping(jobs, db, opts);
}

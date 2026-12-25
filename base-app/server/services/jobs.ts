import type { DbClient } from '@glassyard/server/db';
import {
  createJobsService as createPackageJobsService,
  type JobsOptions as PackageJobsOptions,
} from '@glassyard/server/jobs';
import { ServiceError } from './errors.ts';

/* The job queue is `@glassyard/server/jobs` (its header says how it claims, retries, schedules and
   idles). This file keeps the template's import path and maps the queue's errors to the app's
   `ServiceError`, which the routes turn into statuses. */
export {
  backoffMs,
  DEFAULT_MAX_ATTEMPTS,
  defineJob,
  type EnqueueOptions,
  type JobContext,
  type JobDefinition,
  PermanentJobError,
  parseEvery,
  type ScheduledJob,
} from '@glassyard/server/jobs';

export type JobsOptions = Omit<PackageJobsOptions, 'createError'>;

export function createJobsService(db: DbClient, opts: JobsOptions = {}) {
  return createPackageJobsService(db, {
    ...opts,
    createError: (kind, code, message, field) => new ServiceError(kind, code, message, field),
  });
}
export type JobsService = ReturnType<typeof createJobsService>;

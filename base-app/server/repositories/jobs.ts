/* The SQL lives in @apps/server/platform (the package owns these tables); this file keeps the
   template's import path. */
export {
  type JobRecord,
  type JobStatus,
  type JobsRepository,
  jobsRepository,
  type Lease,
  type NewJob,
} from '@apps/server/platform';

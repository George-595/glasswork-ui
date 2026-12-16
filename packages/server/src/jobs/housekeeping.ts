import type { DbClient } from '../db/types.ts';
import { type Logger, silentLogger } from '../log/logger.ts';
import { createPlatformRepositories } from '../platform/index.ts';
import { defineJob, type JobDefinition, type JobsService } from './service.ts';

/* The scheduled jobs that keep the platform tables small. Each is a no-payload job on a schedule
   (the scheduler's time-bucketed dedupe key means several instances run it once per interval).

   | job                  | every | does                                                     |
   | sweep_sessions       | 1h    | deletes expired sessions                                 |
   | sweep_auth_tokens    | 1h    | deletes used and expired invite / reset tokens           |
   | prune_notifications  | 1d    | deletes READ notifications older than the retention      |
   | prune_jobs           | 1d    | deletes finished jobs older than the retention           |
   | prune_emails         | 1d    | deletes outbound_emails older than the retention         |
   | prune_audit_events   | 1d    | deletes security audit events older than the retention   |
   | sweep:<name>         | 1d    | one per entry of `sweeps`: the app's own cleanup         |

   `prune_jobs` is also the retention of job dedupe keys: a key is free again `jobsDays` after
   its job last changed. An unread notification is never pruned.

   SWEEPS. An app (or another package entry, such as the rate-limit store's `sweep`) hands in
   `{ name, run(now) }`. Each becomes its own daily job `sweep:<name>`, so one that fails is
   retried and shown on its own and never stops the others. A job runs at least once, so a sweep
   must be idempotent: running it twice removes nothing more. */

const DAY_MS = 86_400_000;

export interface Retention {
  notificationsDays: number;
  jobsDays: number;
  emailsDays: number;
  auditDays: number;
}

/** The defaults. The audit log is kept a year: far longer than any rate limit that reads it. */
export const RETENTION: Readonly<Retention> = {
  notificationsDays: 90,
  jobsDays: 14,
  emailsDays: 30,
  auditDays: 365,
};

/** An app's own daily cleanup. `run` returns how many rows it removed (logged when above 0). */
export interface Sweep {
  /** Part of the job kind (`sweep:<name>`) and the schedule name: letters, digits, `_`, `-`. */
  name: string;
  run(now: Date): Promise<number | undefined>;
}

export interface HousekeepingOptions {
  now?: () => Date;
  log?: Logger;
  /** Override any of the default retention periods. */
  retention?: Partial<Retention>;
  /** The app's own daily sweeps. */
  sweeps?: readonly Sweep[];
}

export function registerHousekeeping(
  jobs: JobsService,
  db: DbClient,
  opts: HousekeepingOptions = {},
): JobDefinition<undefined>[] {
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? silentLogger;
  const retention: Retention = { ...RETENTION, ...opts.retention };
  for (const [key, days] of Object.entries(retention)) {
    if (!Number.isFinite(days) || days < 1) {
      throw new Error(`Retention "${key}" must be at least 1 day (got ${days}).`);
    }
  }
  const repos = createPlatformRepositories(db);
  const ago = (days: number): Date => new Date(now().getTime() - days * DAY_MS);

  const make = (
    kind: string,
    every: string,
    work: () => Promise<number | undefined>,
  ): JobDefinition<undefined> => {
    const def = defineJob<undefined>({
      kind,
      maxAttempts: 3,
      parse: () => undefined,
      run: async () => {
        const removed = await work();
        if (removed !== undefined && removed > 0) log.info('housekeeping', { job: kind, removed });
      },
    });
    jobs.register(def);
    jobs.schedule({ name: kind, every, job: def });
    return def;
  };

  const own = (opts.sweeps ?? []).map((sweep) => {
    if (!/^[A-Za-z0-9_-]{1,60}$/.test(sweep.name)) {
      throw new Error(`Invalid sweep name "${sweep.name}" (letters, digits, _ and -).`);
    }
    return make(`sweep:${sweep.name}`, '1d', () => sweep.run(now()));
  });

  return [
    make('sweep_sessions', '1h', () => repos.sessions.deleteExpired(now())),
    make('sweep_auth_tokens', '1h', () => repos.authTokens.deleteSpentOrExpired(now())),
    make('prune_notifications', '1d', () =>
      repos.notifications.deleteReadBefore(ago(retention.notificationsDays)),
    ),
    make('prune_jobs', '1d', () => repos.jobs.deleteFinishedBefore(ago(retention.jobsDays))),
    make('prune_emails', '1d', () =>
      repos.outboundEmails.deleteCreatedBefore(ago(retention.emailsDays)),
    ),
    make('prune_audit_events', '1d', () =>
      repos.audit.deleteOccurredBefore(ago(retention.auditDays)),
    ),
    ...own,
  ];
}

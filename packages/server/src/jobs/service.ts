import type { DbClient, DbExecutor } from '../db/types.ts';
import type { ErrorStore } from '../errors/index.ts';
import { newId } from '../ids.ts';
import { type Logger, silentLogger } from '../log/logger.ts';
import {
  createPlatformRepositories as createRepositories,
  type JobRecord,
  type JobStatus,
} from '../platform/index.ts';
import { errorTypeOf, type FinishedSpan, type Span, type Tracer } from '../trace/index.ts';

/* The job queue: durable background work in the application's own database.

   WRITING. `enqueue(tx, kind, payload, opts)` inserts a `jobs` row through the caller's
   transaction, so a job exists if and only if the change that wanted it committed (the
   transactional outbox: an email is never sent for a rolled-back invite, and never lost for a
   committed one). `dedupeKey` makes a second enqueue with the same key a no-op; it returns
   false then. The key is unique for as long as the row lives, which is the retention below.

   RUNNING. A runner polls (default every 10 seconds; an enqueue in this process wakes it after a
   beat, which is after the caller's commit on every driver). Each tick it (1) returns jobs a
   crashed process left `running` past the lease to the queue, (2) asks which jobs are due,
   (3) claims each with one atomic UPDATE (so any number of processes can run this and a job
   still runs once at a time), and (4) runs the registered handler with a timeout (always below the lease). Success marks
   it `succeeded`. A thrown error records `last_error` and reschedules with exponential backoff
   and jitter, up to `maxAttempts` (`dead` after that; an admin can retry it). A
   PermanentJobError, an unknown kind or an unparseable payload ends it as `failed` at once:
   trying again cannot help. Delivery is at least once, so handlers must be idempotent.

   TIMEOUT. When the timeout passes the handler's `signal` is aborted. A handler that ignores it
   keeps running, so the job stays `running` under its lease until the handler settles (or the
   lease ends, at most `leaseMs - timeoutMs` later), and only then is the outcome recorded and a
   retry made claimable: a retry never starts beside the run it replaces in this process.

   SCHEDULING. `schedule({ name, every, job })` enqueues a recurring job. The dedupe key holds
   the time bucket (`schedule:<name>:<bucket>`), so several instances ticking in the same
   bucket enqueue it once between them.

   RETENTION. Succeeded, failed and dead jobs are deleted 14 days after they last changed (a
   scheduled job, services/housekeeping.ts). That is also how long a dedupe key blocks a repeat
   of itself; scheduler keys carry their bucket, so they never collide with an old one.

   KINDS. A handler is registered under an exact kind, or under `prefix:*`, which takes every
   kind that starts `prefix:` (an exact handler wins; of two prefixes the longer wins).
   `start(kinds)` makes a process run only those kinds (exact names or `prefix:*` patterns); the
   rest stay queued for a process that runs them. Without `kinds` a process claims every kind.

   IDLE. With `idleAfterMs`, polling stops once nothing has happened for that long (no enqueue,
   no claimed job, no `activity()` call, nothing running), so a host that sleeps when idle can
   sleep. An enqueue or `activity()` starts it again at once. While it is stopped, scheduled jobs
   are not enqueued either: that is the point of idling.

   STOP AND START. Each `start()` begins a new generation of the poll loop. A poll still in
   flight when `stop()` ran belongs to the old generation and never re-arms the timer, so
   stop() then start() never leaves two loops polling.

   Time and randomness are injected (`now`, `random`) so tests drive a fake clock. */

export const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_POLL_MS = 10_000;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_LEASE_MS = 5 * 60_000;
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_WAKE_DELAY_MS = 25;
/** The second look after an enqueue, for a transaction that commits after the first. */
const LATE_WAKE_MS = 1_000;
/** The longest a timer can wait; Node fires a longer one at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;
const BACKOFF_BASE_MS = 10_000;
const BACKOFF_CAP_MS = 60 * 60_000;
const RECOVER_EVERY_MS = 30_000;
const MAX_ERROR_CHARS = 1_000;

/** `prefix:*` as the string `prefix:` (the head every matching kind starts with); undefined for
    an exact kind. A `*` anywhere else is refused: it would look like a pattern and not be one. */
function prefixOf(kind: string): string | undefined {
  if (!kind.includes('*')) return undefined;
  if (!/^[^*:][^*]*:\*$/.test(kind))
    throw new Error(`"${kind}" is not a valid kind: use an exact name or "prefix:*".`);
  return kind.slice(0, -1);
}

function splitKinds(kinds: readonly string[]): { kinds: string[]; prefixes: string[] } {
  const out = { kinds: [] as string[], prefixes: [] as string[] };
  for (const kind of kinds) {
    const head = prefixOf(kind);
    if (head === undefined) out.kinds.push(kind);
    else out.prefixes.push(head.slice(0, -1));
  }
  return out;
}

/** Throw this from a handler when trying again cannot help (a bad address, a missing row). */
export class PermanentJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentJobError';
  }
}

export interface JobContext {
  jobId: string;
  kind: string;
  /** 1 for the first run. */
  attempt: number;
  maxAttempts: number;
  /** Aborted when the handler's timeout passes. */
  signal: AbortSignal;
  now: () => Date;
  /** The job span's ids when the service has a tracer: put them on the handler's own log lines. */
  traceId?: string;
  spanId?: string;
}

export interface JobDefinition<P> {
  kind: string;
  /** Turns the stored JSON into the handler's typed payload; throws if it is malformed. */
  parse: (raw: unknown) => P;
  run: (payload: P, ctx: JobContext) => Promise<void>;
  /** Called once when the queue ends the job for good (`failed` or `dead`), however that
      happened: a thrown error, a timeout on the last attempt, or a worker that kept dying. The
      place to move whatever the job was looking after into its own final state. Its errors are
      logged, never thrown. Not called for a payload that will not parse. */
  onGiveUp?: (payload: P, error: string) => Promise<void>;
  maxAttempts?: number;
  timeoutMs?: number;
}

/** Declares a job kind with a typed payload; pass the result to `register` and `enqueueJob`. */
export function defineJob<P>(def: JobDefinition<P>): JobDefinition<P> {
  return def;
}

export interface EnqueueOptions {
  /** Not before this time. Default: now. */
  runAt?: Date;
  dedupeKey?: string;
  maxAttempts?: number;
}

export interface ScheduledJob {
  /** Names the schedule; part of the dedupe key. */
  name: string;
  /** '30s', '5m', '1h', '1d'. */
  every: string;
  job: JobDefinition<undefined>;
}

export interface JobsOptions {
  now?: () => Date;
  /** In [0, 1). Default Math.random. */
  random?: () => number;
  workerId?: string;
  pollMs?: number;
  concurrency?: number;
  /** A job `running` for longer than this is taken to belong to a crashed process. */
  leaseMs?: number;
  /** Default handler timeout; a definition can set its own. Must be below `leaseMs` (the service
      throws at creation, `register` and `schedule` otherwise). */
  timeoutMs?: number;
  /** After an in-process enqueue, how long to wait before polling. */
  wakeDelayMs?: number;
  /** Stop polling after this long with no activity (see IDLE above). Default: never. Before it
      pauses it reads when the next queued job is due and wakes itself for it, so its own retries
      and `runAt` jobs run on time. A job enqueued by ANOTHER process does not wake it: on a host
      with several processes, leave this unset, or call `activity()` from a cross-process hint
      (the event bus); a paused process also enqueues no schedules until it wakes. */
  idleAfterMs?: number;
  /** Builds the error `list` and `retry` throw (an app maps its own error type to a status).
      Default: a `JobsServiceError`. */
  createError?: (kind: JobsErrorKind, code: string, message: string, field?: string) => Error;
  log?: Logger;
  /** One `consumer` span per run (`job <kind>`, always a new trace); its ids reach the job's log
      lines. Absent: no spans, as before. */
  tracer?: Tracer;
  /** Where a job that ends `failed` or `dead` is recorded (never kind `errors.deliver`). */
  errors?: Pick<ErrorStore, 'capture'>;
  /** The tracer's recent-span ring: the spans of a failed job's trace are kept beside its error. */
  recent?: { take(traceId: string): FinishedSpan[] };
}

export type JobsErrorKind = 'invalid' | 'not_found' | 'conflict';

/** What `list` and `retry` throw unless `createError` says otherwise. */
export class JobsServiceError extends Error {
  readonly kind: JobsErrorKind;
  readonly code: string;
  readonly field: string | undefined;
  constructor(kind: JobsErrorKind, code: string, message: string, field?: string) {
    super(message);
    this.name = 'JobsServiceError';
    this.kind = kind;
    this.code = code;
    this.field = field;
  }
}

/** One job as the admin page shows it (the same shape as an app's wire `JobSummary`). */
export type JobSummary = {
  id: string;
  kind: string;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  runAt: string;
  lastError: string | null;
  dedupeKey: string | null;
  createdAt: string;
  updatedAt: string;
};

/** A page of jobs and every status's total (an app's wire `JobsResponse` without `ok`). */
export type JobsPage = {
  jobs: JobSummary[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<JobStatus, number>;
};

/** Who `retry` audits: the acting person. */
export interface JobActor {
  id: string;
  name: string;
}

const UNITS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** '90s' | '5m' | '1h' | '1d' as milliseconds. */
export function parseEvery(every: string): number {
  const m = /^(\d{1,6})([smhd])$/.exec(every);
  const ms = m ? Number(m[1]) * (UNITS[m[2] ?? ''] ?? 0) : 0;
  if (ms < 1_000)
    throw new Error(`Invalid schedule interval "${every}" (use e.g. 30s, 5m, 1h, 1d).`);
  return ms;
}

/** The delay before attempt N+1 after attempt N failed: base * 2^(N-1), capped, with "equal
    jitter" (half fixed, half random) so a burst of failures does not retry in lockstep. */
export function backoffMs(attempt: number, random: () => number): number {
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random());
}

const toSummary = (j: JobRecord): JobSummary => ({
  id: j.id,
  kind: j.kind,
  status: j.status,
  attempts: j.attempts,
  maxAttempts: j.maxAttempts,
  runAt: j.runAt,
  lastError: j.lastError,
  dedupeKey: j.dedupeKey,
  createdAt: j.createdAt,
  updatedAt: j.updatedAt,
});

const message = (err: unknown): string =>
  (err instanceof Error ? err.message : 'Non-Error thrown').slice(0, MAX_ERROR_CHARS);

export function createJobsService(db: DbClient, opts: JobsOptions = {}) {
  const now = opts.now ?? (() => new Date());
  const random = opts.random ?? Math.random;
  const workerId = opts.workerId ?? `worker-${newId().slice(-12)}`;
  const pollMs = opts.pollMs ?? DEFAULT_POLL_MS;
  const concurrency = opts.concurrency ?? DEFAULT_CONCURRENCY;
  const leaseMs = opts.leaseMs ?? DEFAULT_LEASE_MS;
  const defaultTimeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const wakeDelayMs = opts.wakeDelayMs ?? DEFAULT_WAKE_DELAY_MS;
  const log = opts.log ?? silentLogger;
  const idleAfterMs = opts.idleAfterMs;
  const { tracer, errors, recent } = opts;
  const traceFields = (): Record<string, string> => tracer?.logFields() ?? {};
  const fail = (kind: JobsErrorKind, code: string, text: string, field?: string): Error =>
    opts.createError
      ? opts.createError(kind, code, text, field)
      : new JobsServiceError(kind, code, text, field);
  const repos = createRepositories(db);

  /** A handler that outlives its lease is run a second time by whoever recovers the job, so a
      timeout must end first. Strictly below the lease; the gap is the time to stop and record. */
  const checkTimeout = (what: string, timeoutMs: number): void => {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs >= leaseMs)
      throw new Error(
        `${what}: timeoutMs (${timeoutMs}) must be above 0 and below leaseMs (${leaseMs}). ` +
          'A job still running at the end of its lease is handed to another run. ' +
          'Lower timeoutMs or raise leaseMs.',
      );
  };
  checkTimeout('Jobs default', defaultTimeoutMs);

  const handlers = new Map<string, JobDefinition<unknown>>();
  /** Handlers registered as `prefix:*`, keyed by `prefix:`. */
  const prefixHandlers = new Map<string, JobDefinition<unknown>>();
  const schedules: { name: string; everyMs: number; job: JobDefinition<undefined> }[] = [];
  const scheduledBucket = new Map<string, number>();
  const inflight = new Set<Promise<void>>();
  let started = false;
  let stopping = false;
  /** Bumped by every start() and stop(): a poll that began under an older value is stale. */
  let generation = 0;
  /** What this process runs (from `start(kinds)`); undefined = every kind. */
  let only: { kinds: string[]; prefixes: string[] } | undefined;
  let lastActivity = 0;
  let paused = false;
  let ticking = false;
  let again = false;
  let lastRecover = Number.NEGATIVE_INFINITY;
  let pollTimer: NodeJS.Timeout | undefined;
  let wakeTimer: NodeJS.Timeout | undefined;
  let lateTimer: NodeJS.Timeout | undefined;
  let idleTimer: NodeJS.Timeout | undefined;
  /** The pass in progress, so stop() can wait for a claim it may still launch. */
  let currentTick: Promise<number> = Promise.resolve(0);

  /** The handler for a kind: exact first, then the longest matching `prefix:*`. */
  function handlerFor(kind: string): JobDefinition<unknown> | undefined {
    const exact = handlers.get(kind);
    if (exact) return exact;
    let best: string | undefined;
    for (const head of prefixHandlers.keys()) {
      if (kind.startsWith(head) && (best === undefined || head.length > best.length)) best = head;
    }
    return best === undefined ? undefined : prefixHandlers.get(best);
  }

  /** Whether this process runs a kind (always, unless `start(kinds)` narrowed it). */
  function runsKind(kind: string): boolean {
    return (
      only === undefined ||
      only.kinds.includes(kind) ||
      only.prefixes.some((p) => kind.startsWith(`${p}:`))
    );
  }

  /* This worker's lease ran out and the job went back to the queue (and maybe to another
     worker) before the outcome was written: the row belongs to that newer run now. */
  function lostLease(job: JobRecord): void {
    log.warn('job outcome dropped: its lease had run out', {
      jobId: job.id,
      kind: job.kind,
      attempt: job.attempts,
    });
  }

  async function gaveUp(job: JobRecord, error: string): Promise<void> {
    const def = handlerFor(job.kind);
    if (!def?.onGiveUp) return;
    let payload: unknown;
    try {
      payload = def.parse(JSON.parse(job.payload));
    } catch {
      return; // nothing typed to hand over
    }
    try {
      await def.onGiveUp(payload, error);
    } catch (err) {
      log.error('a job’s give-up hook failed', {
        jobId: job.id,
        kind: job.kind,
        error: message(err),
      });
    }
  }

  /** What one run records about itself: its span (when traced) and the error to capture once the
      span has ended, so the span is in the ring when the capture reads it. */
  interface RunRecord {
    span?: Span;
    /** The kind as the app registered it, or `unknown`. */
    kind: string;
    capture?: { error: unknown; location: string };
  }

  const settle = (rec: RunRecord, outcome: string, error?: unknown): void => {
    if (!rec.span) return;
    rec.span.setAttribute('app.job.outcome', outcome);
    if (outcome !== 'ok') rec.span.setStatus({ code: 'error', errorType: errorTypeOf(error) });
  };

  async function finish(
    job: JobRecord,
    error: unknown,
    permanent: boolean,
    rec: RunRecord,
    timedOut = false,
  ): Promise<void> {
    const at = now();
    const text = message(error);
    const lease = { workerId, attempt: job.attempts };
    if (permanent) {
      settle(rec, timedOut ? 'timeout' : 'failed', error);
      if (!(await repos.jobs.fail(job.id, lease, text, 'failed', at))) return lostLease(job);
      log.warn('job failed permanently', {
        jobId: job.id,
        kind: job.kind,
        error: text,
        ...traceFields(),
      });
      rec.capture = { error, location: rec.kind };
      await gaveUp(job, text);
    } else if (job.attempts >= job.maxAttempts) {
      settle(rec, timedOut ? 'timeout' : 'dead', error);
      if (!(await repos.jobs.fail(job.id, lease, text, 'dead', at))) return lostLease(job);
      log.error('job is dead', {
        jobId: job.id,
        kind: job.kind,
        attempts: job.attempts,
        error: text,
        ...traceFields(),
      });
      rec.capture = { error, location: rec.kind };
      await gaveUp(job, text);
    } else {
      settle(rec, timedOut ? 'timeout' : 'retry', error);
      const delay = backoffMs(job.attempts, random);
      if (!(await repos.jobs.requeue(job.id, lease, text, new Date(at.getTime() + delay), at)))
        return lostLease(job);
      log.warn('job failed, will retry', {
        jobId: job.id,
        kind: job.kind,
        attempt: job.attempts,
        retryInMs: delay,
        error: text,
        ...traceFields(),
      });
    }
  }

  async function execute(id: string): Promise<void> {
    const job = await repos.jobs.byId(id);
    if (!job) return;
    const def = handlerFor(job.kind);
    // a kind nobody registered is never put on a span or a group by name
    const rec: RunRecord = { kind: def ? job.kind : 'unknown' };
    let ids: { traceId: string; spanId: string } | undefined;
    if (!tracer) {
      await runJob(job, def, rec);
    } else {
      await tracer.startActiveSpan(
        `job ${rec.kind}`,
        {
          kind: 'consumer',
          parent: null,
          attributes: { 'app.job.kind': rec.kind, 'app.job.attempt': job.attempts },
        },
        async (span) => {
          rec.span = span;
          const c = span.spanContext();
          ids = { traceId: c.traceId, spanId: c.spanId };
          await runJob(job, def, rec, ids);
        },
      );
    }
    // the span has ended and is in the ring now: the capture reads it
    if (rec.capture && errors && rec.kind !== 'errors.deliver') {
      errors.capture({
        source: 'job',
        location: rec.capture.location,
        error: rec.capture.error,
        traceId: ids?.traceId ?? null,
        spanId: ids?.spanId ?? null,
        ...(recent && ids ? { spans: recent.take(ids.traceId) } : {}),
      });
    }
  }

  async function runJob(
    job: JobRecord,
    def: JobDefinition<unknown> | undefined,
    rec: RunRecord,
    ids?: { traceId: string; spanId: string },
  ): Promise<void> {
    if (!def) {
      await finish(job, new Error(`No handler is registered for "${job.kind}".`), true, rec);
      return;
    }
    // A lease that expired is counted as an attempt; a job that keeps killing its worker stops.
    if (job.attempts > job.maxAttempts) {
      await finish(job, new Error('Gave up: the worker running it kept dying.'), false, rec);
      return;
    }
    let payload: unknown;
    try {
      payload = def.parse(JSON.parse(job.payload));
    } catch (err) {
      await finish(job, new Error(`Invalid payload: ${message(err)}`), true, rec);
      return;
    }
    const timeoutMs = def.timeoutMs ?? defaultTimeoutMs;
    const controller = new AbortController();
    const timers: NodeJS.Timeout[] = [];
    const sleep = (ms: number) =>
      new Promise<'timer'>((resolve) => timers.push(setTimeout(() => resolve('timer'), ms)));
    // The handler's own outcome; it never rejects, so a late failure is never unhandled.
    const settled: Promise<{ error?: unknown }> = Promise.resolve()
      .then(() =>
        def.run(payload, {
          jobId: job.id,
          kind: job.kind,
          attempt: job.attempts,
          maxAttempts: job.maxAttempts,
          signal: controller.signal,
          now,
          ...ids,
        }),
      )
      .then(
        () => ({}),
        (error: unknown) => ({ error }),
      );
    try {
      let outcome = await Promise.race([settled, sleep(timeoutMs)]);
      let timedOut = false;
      if (outcome === 'timer') {
        timedOut = true;
        const timeout = new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s.`);
        controller.abort(timeout);
        // The handler may ignore the signal and keep running. Until it settles the row stays
        // `running` under its lease, so no worker can claim a second run beside it. If it never
        // settles, the lease (the rest of it, from the claim) ends the wait and recovers the job.
        const late = await Promise.race([settled, sleep(Math.max(0, leaseMs - timeoutMs))]);
        if (late === 'timer')
          log.warn('a timed-out job is still running at the end of its lease', {
            jobId: job.id,
            kind: job.kind,
            attempt: job.attempts,
          });
        // A handler that finishes cleanly after the abort did its work: do not run it again.
        outcome = late !== 'timer' && late.error === undefined ? {} : { error: timeout };
      }
      if (outcome.error === undefined) {
        settle(rec, 'ok');
        if (!(await repos.jobs.complete(job.id, { workerId, attempt: job.attempts }, now())))
          lostLease(job);
      } else {
        await finish(job, outcome.error, outcome.error instanceof PermanentJobError, rec, timedOut);
      }
    } finally {
      for (const t of timers) clearTimeout(t);
    }
  }

  function launch(id: string): void {
    const p: Promise<void> = execute(id)
      .catch((err: unknown) => {
        // The database failed while recording the outcome. The row stays `running` and the
        // lease brings it back; there is nothing better to do than say so.
        log.error('could not record a job result', { jobId: id, error: message(err) });
      })
      .finally(() => {
        inflight.delete(p);
        if (started && !stopping) wake();
      });
    inflight.add(p);
  }

  async function enqueueSchedules(): Promise<void> {
    const at = now();
    for (const s of schedules) {
      if (!runsKind(s.job.kind)) continue; // another process runs it, and enqueues it
      const bucket = Math.floor(at.getTime() / s.everyMs);
      if (scheduledBucket.get(s.name) === bucket) continue;
      // Every instance computes the same key for the same bucket; the unique index lets one win.
      await repos.jobs.enqueue({
        id: newId(),
        kind: s.job.kind,
        payload: '{}',
        runAt: at,
        maxAttempts: s.job.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
        dedupeKey: `schedule:${s.name}:${bucket}`,
        now: at,
      });
      scheduledBucket.set(s.name, bucket);
    }
  }

  async function tickOnce(): Promise<number> {
    const at = now();
    if (at.getTime() - lastRecover >= RECOVER_EVERY_MS) {
      lastRecover = at.getTime();
      const released = await repos.jobs.releaseStale(new Date(at.getTime() - leaseMs), at);
      if (released > 0) log.warn('returned jobs from a lost worker to the queue', { released });
    }
    await enqueueSchedules();
    const free = concurrency - inflight.size;
    if (free <= 0) return 0;
    let startedNow = 0;
    for (let i = 0; i < free; i++) {
      if (stopping) break; // stop() was called mid-pass: claim nothing more
      const job = await repos.jobs.claimNext({
        workerId,
        now: now(),
        ...(only ? { kinds: only.kinds, prefixes: only.prefixes } : {}),
      });
      if (!job) break;
      touch();
      launch(job.id);
      startedNow += 1;
    }
    return startedNow;
  }

  /** One polling pass: recover, schedule, claim what is due and start it. Resolves when the
      jobs are STARTED (use `idle()` to wait for them to finish). Returns how many it started.
      Overlapping calls are folded into one more pass. */
  async function tick(): Promise<number> {
    if (stopping) return 0;
    if (ticking) {
      again = true;
      return 0;
    }
    ticking = true;
    const pass = (async () => {
      let total = 0;
      try {
        do {
          again = false;
          total += await tickOnce();
        } while (again && !stopping);
      } finally {
        ticking = false;
      }
      return total;
    })();
    currentTick = pass.catch(() => 0);
    return pass;
  }

  function wake(): void {
    if (!started || stopping || wakeTimer) return;
    wakeTimer = setTimeout(() => {
      wakeTimer = undefined;
      void tick().catch((err: unknown) => log.warn('job poll failed', { error: message(err) }));
    }, wakeDelayMs);
    wakeTimer.unref();
  }

  /** One more pass a second after the last enqueue: the first may run before the caller's
      transaction commits, and so not see the job. */
  function wakeLate(): void {
    if (!started || stopping) return;
    clearTimeout(lateTimer);
    lateTimer = setTimeout(() => {
      lateTimer = undefined;
      wake();
    }, LATE_WAKE_MS);
    lateTimer.unref();
  }

  /** Nothing has happened for `idleAfterMs`, and nothing is running. */
  function isIdle(): boolean {
    return (
      idleAfterMs !== undefined &&
      inflight.size === 0 &&
      now().getTime() - lastActivity >= idleAfterMs
    );
  }

  /** Pauses idle polling, unless a queued job (a retry, a `runAt` job) is due within
      `idleAfterMs`; a job due later wakes polling with a one-shot timer at its time. True when
      polling paused. Jobs enqueued by ANOTHER process still need `activity()` here (README). */
  async function pauseUntilDue(gen: number): Promise<boolean> {
    let next: Date | null;
    try {
      next = await repos.jobs.nextQueuedAt();
    } catch (err) {
      log.warn('job poll: could not read the next due job; keeping polling', {
        error: message(err),
      });
      return false;
    }
    if (gen !== generation || !started || stopping) return true;
    if (!isIdle()) return false; // something happened while that was read
    const wait = next ? next.getTime() - now().getTime() : undefined;
    if (wait !== undefined && wait <= (idleAfterMs ?? 0)) return false;
    paused = true;
    log.info('job polling paused: idle', { idleAfterMs });
    if (wait !== undefined) {
      // its own timer: sharing the wake's would make every wake until then do nothing
      clearTimeout(idleTimer);
      idleTimer = setTimeout(
        () => {
          idleTimer = undefined;
          if (gen !== generation) return;
          touch();
          wake();
        },
        Math.min(wait, MAX_TIMER_MS),
      );
      idleTimer.unref();
    }
    return true;
  }

  /** One loop per generation: a poll that finishes after stop() (and maybe a new start())
      sees a newer generation and does not arm another timer. */
  function schedulePoll(gen: number): void {
    if (!started || stopping || gen !== generation) return;
    pollTimer = setTimeout(() => {
      pollTimer = undefined;
      tick()
        .catch((err: unknown) => log.warn('job poll failed', { error: message(err) }))
        .finally(async () => {
          if (gen !== generation || !started || stopping) return;
          if (isIdle() && (await pauseUntilDue(gen))) return;
          schedulePoll(gen);
        });
    }, pollMs);
    pollTimer.unref();
  }

  /** Records that something happened, and starts polling again if idle had stopped it. */
  function touch(): void {
    lastActivity = now().getTime();
    if (paused && started && !stopping) {
      paused = false;
      clearTimeout(idleTimer);
      idleTimer = undefined;
      schedulePoll(generation);
    }
  }

  /** Adds a job inside the caller's transaction. Returns false when `dedupeKey` already
      exists (nothing was added). */
  async function enqueue(
    tx: DbExecutor,
    kind: string,
    payload: unknown,
    options: EnqueueOptions = {},
  ): Promise<boolean> {
    const at = now();
    const def = handlerFor(kind);
    const added = await createRepositories(tx).jobs.enqueue({
      id: newId(),
      kind,
      payload: JSON.stringify(payload ?? {}),
      runAt: options.runAt ?? at,
      maxAttempts: options.maxAttempts ?? def?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      dedupeKey: options.dedupeKey ?? null,
      now: at,
    });
    if (added) {
      touch();
      wake();
      wakeLate();
    }
    return added;
  }

  async function idle(): Promise<void> {
    while (inflight.size > 0) await Promise.allSettled(inflight);
  }

  return {
    /** Registers the handler for a kind. One handler per kind. */
    register<P>(def: JobDefinition<P>): void {
      checkTimeout(`Job "${def.kind}"`, def.timeoutMs ?? defaultTimeoutMs);
      const prefix = prefixOf(def.kind);
      if (prefix !== undefined) {
        if (prefixHandlers.has(prefix))
          throw new Error(`A handler for "${def.kind}" is already registered.`);
        prefixHandlers.set(prefix, def as JobDefinition<unknown>);
        return;
      }
      if (handlers.has(def.kind))
        throw new Error(`A handler for "${def.kind}" is already registered.`);
      handlers.set(def.kind, def as JobDefinition<unknown>);
    },

    enqueue,

    /** `enqueue` with the payload type checked against the definition. */
    enqueueJob<P>(
      tx: DbExecutor,
      def: JobDefinition<P>,
      payload: P,
      options: EnqueueOptions = {},
    ): Promise<boolean> {
      return enqueue(tx, def.kind, payload, {
        ...(def.maxAttempts !== undefined ? { maxAttempts: def.maxAttempts } : {}),
        ...options,
      });
    },

    /** Declares a recurring job (a no-payload definition). Call before `start`. */
    schedule(entry: ScheduledJob): void {
      checkTimeout(`Job "${entry.job.kind}"`, entry.job.timeoutMs ?? defaultTimeoutMs);
      if (schedules.some((s) => s.name === entry.name)) {
        throw new Error(`A schedule named "${entry.name}" already exists.`);
      }
      schedules.push({ name: entry.name, everyMs: parseEvery(entry.every), job: entry.job });
    },

    tick,
    idle,

    /** Tells the service something is going on (a request arrived): if idling had stopped
        polling, it starts again, with a pass at once for whatever fell due meanwhile. While
        polling runs it only notes the time, so a call per request costs no database read. */
    activity(): void {
      const resuming = paused;
      touch();
      if (resuming) wake();
    },

    /** Starts polling. Safe to call once (a second call while started does nothing). With
        `kinds` this process runs only those kinds: exact names, or `prefix:*` patterns. */
    start(kinds?: readonly string[]): void {
      if (started) return;
      only = kinds ? splitKinds(kinds) : undefined;
      started = true;
      stopping = false;
      paused = false;
      generation += 1;
      lastActivity = now().getTime();
      void tick().catch((err: unknown) => log.warn('job poll failed', { error: message(err) }));
      schedulePoll(generation);
    },

    /** Stops claiming and waits up to `graceMs` for running jobs to finish. A job still
        running after that stays `running` and is returned to the queue by the lease. */
    async stop(graceMs = 10_000): Promise<{ abandoned: number }> {
      stopping = true;
      generation += 1; // a poll in flight must not re-arm, even after a later start()
      clearTimeout(pollTimer);
      pollTimer = undefined;
      clearTimeout(wakeTimer);
      wakeTimer = undefined;
      clearTimeout(lateTimer);
      lateTimer = undefined;
      clearTimeout(idleTimer);
      idleTimer = undefined;
      let timer: NodeJS.Timeout | undefined;
      const grace = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, graceMs);
      });
      // a pass mid-claim may still launch one job: wait for it, so that job is waited for or counted
      if (graceMs > 0) await Promise.race([currentTick.then(() => idle()), grace]);
      clearTimeout(timer);
      started = false;
      return { abandoned: inflight.size };
    },

    // ---- the admin Jobs page ----

    async list(
      query: { status?: string; page?: number; pageSize?: number } = {},
    ): Promise<JobsPage> {
      const status = query.status;
      const valid: readonly string[] = ['queued', 'running', 'succeeded', 'failed', 'dead'];
      if (status !== undefined && !valid.includes(status)) {
        throw fail(
          'invalid',
          'invalid_status',
          `Unknown status "${status.slice(0, 20)}".`,
          'status',
        );
      }
      const page = query.page ?? 1;
      const pageSize = query.pageSize ?? 25;
      if (!Number.isInteger(page) || page < 1 || page > 100_000) {
        throw fail('invalid', 'invalid_page', '"page" must be a whole number from 1.', 'page');
      }
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
        throw fail('invalid', 'invalid_page_size', '"pageSize" must be 1 to 100.', 'pageSize');
      }
      const counts = await repos.jobs.countByStatus();
      const total = status
        ? counts[status as JobStatus]
        : Object.values(counts).reduce((a, b) => a + b, 0);
      const rows = await repos.jobs.page({
        ...(status ? { status: status as JobStatus } : {}),
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      return { jobs: rows.map(toSummary), total, page, pageSize, counts };
    },

    /** Puts a failed or dead job back in the queue for a fresh set of attempts. Audited. */
    async retry(id: string, actor: JobActor, ip: string): Promise<JobSummary> {
      const job = await db.transaction(async (tx) => {
        const r = createRepositories(tx);
        const existing = await r.jobs.byId(id);
        if (!existing) throw fail('not_found', 'job_not_found', 'No such job.');
        const at = now();
        if (!(await r.jobs.retry(id, at))) {
          throw fail('conflict', 'job_not_retryable', 'Only a failed or dead job can be retried.');
        }
        await r.audit.insert({
          id: newId(),
          at: at.toISOString(),
          actorUserId: actor.id,
          actor: actor.name,
          action: 'job.retry',
          target: `${existing.kind} ${existing.id}`,
          ip,
          outcome: 'success',
        });
        return await r.jobs.byId(id);
      });
      touch();
      wake();
      if (!job) throw fail('not_found', 'job_not_found', 'No such job.');
      return toSummary(job);
    },
  };
}
export type JobsService = ReturnType<typeof createJobsService>;

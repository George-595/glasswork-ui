import type { DbClient, DbExecutor, Row } from '../db/types.ts';
import { newId } from '../ids.ts';
import { errorFields, type Logger, silentLogger } from '../log/logger.ts';
import { fingerprintOf } from './fingerprint.ts';
import { insertIgnoreSql, iso, isoOrNull } from './sql.ts';
import {
  type AlertReason,
  type AlertStatus,
  type CapturedError,
  ERROR_SOURCES,
  type ErrorAlert,
  type ErrorGroup,
  type ErrorGroupDetail,
  type ErrorRules,
  type ErrorSource,
  FINGERPRINT_VERSION,
  type GroupStatus,
  OVERFLOW_FINGERPRINT,
  type SampleSpan,
} from './types.ts';

/* The error groups: one row per fingerprint, in the app's own database. `record` is the whole
   write (SPEC section ER1, steps 1-6); `capture` is the never-throwing, never-blocking door the
   app's hooks call, which throttles a hot fingerprint to one write a second.

   Nothing here stores an error message, an input or a person (section 3.D). */

export const DEFAULT_ERROR_RULES: Readonly<ErrorRules> = {
  risingCount: 20,
  risingWindowMs: 3_600_000,
  repeatMs: 14_400_000,
  writesPerSecond: 1,
  maxOpenGroups: 200,
};

export interface ErrorStoreOptions {
  db: DbClient;
  log?: Logger;
  now?: () => Date;
  rules?: Partial<ErrorRules>;
  /** The app's release (commit), stored on groups and alert rows. <= 64, /^[A-Za-z0-9._-]+$/. */
  release?: string | null;
  /** The app root for in-app frames. Default process.cwd(). */
  root?: string;
  /** Runs inside the transaction that records an alert: the app's in-app notification and
      `enqueueDelivery(tx, now)`. Its throw rolls the record back. */
  onAlert?: (tx: DbExecutor, alert: ErrorAlert) => Promise<void>;
}

export interface ErrorStore {
  /** Never throws, never blocks: queued, throttled per fingerprint, written later. */
  capture(e: CapturedError): void;
  /** The awaited form (tests, and the queue itself). */
  record(e: CapturedError): Promise<{ fingerprint: string; alert: AlertReason | null }>;
  /** Newest first, ties by fingerprint. The next page: the last group's `lastSeenAt` as `before`
      and its `fingerprint` as `beforeFingerprint` (without it, groups seen at the very same
      instant as `before` are skipped). */
  list(q?: {
    status?: GroupStatus;
    limit?: number;
    before?: string;
    beforeFingerprint?: string;
  }): Promise<ErrorGroup[]>;
  get(fingerprint: string): Promise<ErrorGroupDetail | null>;
  /** UPDATE ... WHERE fingerprint = ? AND status = from, acting on rowsAffected. False when
      nothing changes: someone else moved it first, or `from` and `to` are the same. */
  setStatus(fingerprint: string, from: GroupStatus, to: GroupStatus): Promise<boolean>;
  /** Deletes resolved or muted groups unseen for 30 days, alert rows finished over 30 days ago. */
  sweep(): Promise<{ groups: number; alerts: number }>;
  /** Waits for queued captures; resolves after at most timeoutMs (default 2000); never rejects. */
  drain(timeoutMs?: number): Promise<void>;
}

const RELEASE = /^[A-Za-z0-9._-]{1,64}$/;
const FINGERPRINT = /^[0-9a-f]{32}$/;
const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;
const REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;
const STATUSES: readonly GroupStatus[] = ['open', 'resolved', 'muted'];
const MAX_SAMPLE_SPANS = 50;
const MAX_QUEUE = 1000;
const FLUSH_MS = 1000;
const DROP_LOG_MS = 60_000;
const KEEP_MS = 30 * 86_400_000;
const DEADLOCK = new Set(['ER_LOCK_DEADLOCK', '40P01', '40001']);
const GROUP_COLUMNS = `fingerprint, fingerprint_version, source, location, error_type, frames, status,
  seen_count, first_seen_at, last_seen_at, first_release, last_release, last_trace_id, last_span_id,
  last_request_id, last_alert_at`;

/** What names a group in the writes: an error's own, or the overflow group's. */
interface Identity {
  fingerprint: string;
  errorType: string;
  frames: string;
  source: ErrorSource;
  location: string;
}
const OVERFLOW: Identity = {
  fingerprint: OVERFLOW_FINGERPRINT,
  errorType: 'Overflow',
  frames: '[]',
  source: 'process',
  location: 'other',
};

/** Open groups other than the overflow group itself. */
const openGroups = async (tx: DbExecutor): Promise<number> => {
  const [row] = await tx.query(
    "SELECT COUNT(*) AS c FROM error_groups WHERE status = 'open' AND fingerprint <> ?",
    [OVERFLOW_FINGERPRINT],
  );
  return Number(row?.c ?? 0);
};

const cut = (s: string, n: number): string => (s.length > n ? s.slice(0, n) : s);
const valid = (v: string | null | undefined, re: RegExp): string | null =>
  typeof v === 'string' && re.test(v) ? v : null;

/** The stored sample: primitives only, strings cut, at most 50 spans. Attributes arrive cleaned by
    the tracer; this is the second lock. */
function sampleJson(spans: readonly SampleSpan[] | undefined): string | null {
  if (!spans || spans.length === 0) return null;
  const clean = spans.slice(0, MAX_SAMPLE_SPANS).map((s) => {
    const attributes: Record<string, string | number | boolean> = {};
    for (const [k, v] of Object.entries(s.attributes ?? {})) {
      if (typeof v === 'string') attributes[cut(k, 80)] = cut(v, 256);
      else if (typeof v === 'number' || typeof v === 'boolean') attributes[cut(k, 80)] = v;
    }
    return {
      traceId: cut(String(s.traceId), 32),
      spanId: cut(String(s.spanId), 16),
      parentSpanId: s.parentSpanId === null ? null : cut(String(s.parentSpanId), 16),
      name: cut(String(s.name), 120),
      kind: cut(String(s.kind), 16),
      startTime: Number(s.startTime),
      endTime: Number(s.endTime),
      status: cut(String(s.status), 16),
      attributes,
    };
  });
  return JSON.stringify(clean);
}

function parseJson<T>(raw: unknown, fallback: T): T {
  try {
    return typeof raw === 'string' ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const toGroup = (r: Row): ErrorGroup => ({
  fingerprint: String(r.fingerprint),
  fingerprintVersion: Number(r.fingerprint_version),
  source: String(r.source) as ErrorSource,
  location: String(r.location),
  errorType: String(r.error_type),
  frames: parseJson<string[]>(r.frames, []),
  status: String(r.status) as GroupStatus,
  count: Number(r.seen_count),
  firstSeenAt: iso(r.first_seen_at),
  lastSeenAt: iso(r.last_seen_at),
  firstRelease: (r.first_release as string | null) ?? null,
  lastRelease: (r.last_release as string | null) ?? null,
  lastTraceId: (r.last_trace_id as string | null) ?? null,
  lastSpanId: (r.last_span_id as string | null) ?? null,
  lastRequestId: (r.last_request_id as string | null) ?? null,
  lastAlertAt: isoOrNull(r.last_alert_at),
});

interface Entry {
  latest: CapturedError;
  pending: number;
  chain: Promise<void>;
}

export function createErrorStore(o: ErrorStoreOptions): ErrorStore {
  const { db } = o;
  const log = o.log ?? silentLogger;
  const now = o.now ?? (() => new Date());
  const rules: ErrorRules = { ...DEFAULT_ERROR_RULES, ...o.rules };
  const release = valid(o.release, RELEASE);
  const root = o.root ?? process.cwd();
  const flushMs = Math.max(1, Math.round(FLUSH_MS / Math.max(rules.writesPerSecond, 0.001)));

  /* The write. Everything that could be wrong with a value is fixed before the transaction, so
     `INSERT IGNORE` has nothing to turn into a warning. */
  async function recordN(
    e: CapturedError,
    n: number,
  ): Promise<{ fingerprint: string; alert: AlertReason | null }> {
    const fp = fingerprintOf(e, root);
    const at = e.at ?? now();
    const source: ErrorSource = ERROR_SOURCES.includes(e.source) ? e.source : 'process';
    const location = cut(String(e.location), 160);
    const own: Identity = {
      fingerprint: fp.fingerprint,
      errorType: fp.errorType,
      frames: JSON.stringify(fp.frames),
      source,
      location,
    };
    const sample = sampleJson(e.spans);
    const traceId = valid(e.traceId, TRACE_ID);
    const spanId = valid(e.spanId, SPAN_ID);
    const requestId = valid(e.requestId, REQUEST_ID);
    const cutoff = new Date(at.getTime() - rules.risingWindowMs);
    const repeatCutoff = new Date(at.getTime() - rules.repeatMs);

    const bump = (tx: DbExecutor, g: Identity) =>
      tx.execute(
        `UPDATE error_groups SET seen_count = seen_count + ?,
           window_count = CASE WHEN window_start_at < ? THEN ? ELSE window_count + ? END,
           window_start_at = CASE WHEN window_start_at < ? THEN ? ELSE window_start_at END,
           last_seen_at = ?, frames = ?, last_trace_id = ?, last_span_id = ?, last_request_id = ?,
           last_release = ?, sample = COALESCE(?, sample), updated_at = ?
         WHERE fingerprint = ?`,
        [
          n,
          cutoff,
          n,
          n,
          cutoff,
          at,
          at,
          g.frames,
          traceId,
          spanId,
          requestId,
          release,
          sample,
          at,
          g.fingerprint,
        ],
      );

    const once = () =>
      db.transaction(async (tx) => {
        let reason: AlertReason | null = null;
        let g = own;
        let existed = (await bump(tx, g)).rowsAffected > 0;
        if (!existed && (await openGroups(tx)) >= rules.maxOpenGroups) {
          // the ceiling: count it into the one `other` group instead of making a group of its own
          g = OVERFLOW;
          existed = (await bump(tx, g)).rowsAffected > 0;
        }
        if (!existed) {
          const ins = await tx.execute(
            insertIgnoreSql(tx.driver, 'error_groups', [
              'fingerprint',
              'fingerprint_version',
              'source',
              'location',
              'error_type',
              'frames',
              'status',
              'seen_count',
              'window_count',
              'window_start_at',
              'first_seen_at',
              'last_seen_at',
              'status_changed_at',
              'updated_at',
              'last_alert_at',
              'last_trace_id',
              'last_span_id',
              'last_request_id',
              'first_release',
              'last_release',
              'sample',
            ]),
            [
              g.fingerprint,
              FINGERPRINT_VERSION,
              g.source,
              g.location,
              g.errorType,
              g.frames,
              'open',
              n,
              n,
              at,
              at,
              at,
              at,
              at,
              at,
              traceId,
              spanId,
              requestId,
              release,
              release,
              sample,
            ],
          );
          if (ins.rowsAffected > 0) reason = 'new';
          else {
            // Another process inserted it between our UPDATE and INSERT: count against it.
            existed = (await bump(tx, g)).rowsAffected > 0;
            if (!existed) {
              log.warn('errors.record_lost', { fingerprint: g.fingerprint });
              return { fingerprint: g.fingerprint, alert: null };
            }
          }
        }

        if (existed) {
          const back = await tx.execute(
            `UPDATE error_groups SET status = 'open', status_changed_at = ?, updated_at = ?
             WHERE fingerprint = ? AND status = 'resolved'`,
            [at, at, g.fingerprint],
          );
          if (back.rowsAffected > 0) reason = 'regressed';
        }

        const [row] = await tx.query(
          `SELECT ${GROUP_COLUMNS}, window_count FROM error_groups WHERE fingerprint = ?`,
          [g.fingerprint],
        );
        if (!row) return { fingerprint: g.fingerprint, alert: null };

        if (existed) {
          if (
            reason === null &&
            row.status === 'open' &&
            Number(row.window_count) >= rules.risingCount
          ) {
            reason = 'rising';
          }
          if (reason !== null) {
            // The repeat: one alert per group per `repeatMs`; a muted group never alerts.
            const kept = await tx.execute(
              `UPDATE error_groups SET last_alert_at = ?, updated_at = ?
               WHERE fingerprint = ? AND status = 'open'
                 AND (last_alert_at IS NULL OR last_alert_at < ?)`,
              [at, at, g.fingerprint, repeatCutoff],
            );
            if (kept.rowsAffected === 0) reason = null;
          }
        }
        if (reason === null) return { fingerprint: g.fingerprint, alert: null };

        const alert: ErrorAlert = {
          id: newId(),
          reason,
          fingerprint: g.fingerprint,
          source: String(row.source) as ErrorSource,
          location: String(row.location),
          errorType: String(row.error_type),
          count: Number(row.seen_count),
          firstSeenAt: iso(row.first_seen_at),
          lastSeenAt: iso(row.last_seen_at),
          release,
        };
        await tx.execute(
          `INSERT INTO error_alerts (id, fingerprint, reason, status, due_at, attempts, created_at,
             updated_at, release_name) VALUES (?, ?, ?, 'pending', ?, 0, ?, ?, ?)`,
          [alert.id, alert.fingerprint, reason, at, at, at, release],
        );
        await o.onAlert?.(tx, alert);
        return { fingerprint: g.fingerprint, alert: reason };
      });

    /* Two writers that both found no group take a gap lock each on MySQL and deadlock on the
       insert; the database ends one of them. Run it again: the group now exists. */
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await once();
      } catch (err) {
        const code = (err as { code?: unknown }).code;
        if (attempt < 3 && typeof code === 'string' && DEADLOCK.has(code)) continue;
        throw err;
      }
    }
  }

  /* The capture queue: the first occurrence of a fingerprint in a second is written at once,
     later ones add to a count and go out with the next flush. The timer exists only while the map
     is non-empty. */
  const queue = new Map<string, Entry>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dropped = 0;
  let lastDropLog = 0;
  const inflight = new Set<Promise<void>>();

  const write = (entry: Entry, n: number, e: CapturedError): void => {
    const p = entry.chain
      .then(() => recordN(e, n))
      .then(
        () => undefined,
        (err) => {
          log.error('errors.capture_failed', { source: e.source, ...errorFields(err) });
        },
      );
    entry.chain = p;
    inflight.add(p);
    void p.finally(() => inflight.delete(p));
  };

  const arm = (): void => {
    if (timer !== null || queue.size === 0) return;
    timer = setTimeout(flush, flushMs);
    timer.unref?.();
  };

  function flush(): void {
    timer = null;
    for (const [key, entry] of queue) {
      if (entry.pending > 0) {
        const n = entry.pending;
        entry.pending = 0;
        write(entry, n, entry.latest);
      } else queue.delete(key);
    }
    arm();
  }

  function capture(e: CapturedError): void {
    try {
      const { fingerprint } = fingerprintOf(e, root);
      const entry = queue.get(fingerprint);
      if (entry) {
        entry.pending += 1;
        entry.latest = e;
        return;
      }
      if (queue.size >= MAX_QUEUE) {
        dropped += 1;
        const t = Date.now();
        if (t - lastDropLog >= DROP_LOG_MS) {
          lastDropLog = t;
          log.warn('errors.dropped', { count: dropped });
          dropped = 0;
        }
        return;
      }
      const fresh: Entry = { latest: e, pending: 0, chain: Promise.resolve() };
      queue.set(fingerprint, fresh);
      write(fresh, 1, e);
      arm();
    } catch (err) {
      try {
        log.error('errors.capture_failed', { source: e?.source, ...errorFields(err) });
      } catch {
        // capture never throws
      }
    }
  }

  async function drain(timeoutMs = 2000): Promise<void> {
    try {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      for (const entry of queue.values()) {
        if (entry.pending > 0) {
          const n = entry.pending;
          entry.pending = 0;
          write(entry, n, entry.latest);
        }
      }
      queue.clear();
      let wait: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled(inflight),
        new Promise<void>((resolve) => {
          wait = setTimeout(resolve, timeoutMs);
        }),
      ]);
      clearTimeout(wait);
    } catch {
      // drain never rejects
    }
  }

  return {
    capture,
    record: (e) => recordN(e, 1),

    async list(q = {}) {
      const where: string[] = [];
      const params: (string | Date)[] = [];
      if (q.status && STATUSES.includes(q.status)) {
        where.push('status = ?');
        params.push(q.status);
      }
      const before = q.before ? new Date(q.before) : null;
      if (before && !Number.isNaN(before.getTime())) {
        const tie = valid(q.beforeFingerprint, FINGERPRINT);
        if (tie) {
          where.push('(last_seen_at < ? OR (last_seen_at = ? AND fingerprint > ?))');
          params.push(before, before, tie);
        } else {
          where.push('last_seen_at < ?');
          params.push(before);
        }
      }
      const limit = Math.min(Math.max(Math.trunc(q.limit ?? 50) || 50, 1), 200);
      const rows = await db.query(
        `SELECT ${GROUP_COLUMNS} FROM error_groups
         ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY last_seen_at DESC, fingerprint LIMIT ${limit}`,
        params,
      );
      return rows.map(toGroup);
    },

    async get(fingerprint) {
      const [row] = await db.query(
        `SELECT ${GROUP_COLUMNS}, sample FROM error_groups WHERE fingerprint = ?`,
        [fingerprint],
      );
      if (!row) return null;
      const alerts = await db.query(
        `SELECT reason, status, created_at, due_at, finished_at, release_name FROM error_alerts
         WHERE fingerprint = ? ORDER BY created_at DESC, id DESC LIMIT 20`,
        [fingerprint],
      );
      return {
        ...toGroup(row),
        sample: parseJson<SampleSpan[]>(row.sample, []),
        alerts: alerts.map((a) => ({
          reason: String(a.reason) as AlertReason,
          status: String(a.status) as AlertStatus,
          createdAt: iso(a.created_at),
          dueAt: iso(a.due_at),
          finishedAt: isoOrNull(a.finished_at),
          release: (a.release_name as string | null) ?? null,
        })),
      };
    },

    async setStatus(fingerprint, from, to) {
      if (!STATUSES.includes(from) || !STATUSES.includes(to) || from === to) return false;
      const at = now();
      const r = await db.execute(
        `UPDATE error_groups SET status = ?, status_changed_at = ?, updated_at = ?
         WHERE fingerprint = ? AND status = ?`,
        [to, at, at, fingerprint, from],
      );
      return r.rowsAffected > 0;
    },

    async sweep() {
      const cutoff = new Date(now().getTime() - KEEP_MS);
      return db.transaction(async (tx) => {
        const alerts = await tx.execute(
          `DELETE FROM error_alerts WHERE status IN ('sent', 'failed', 'in_app') AND finished_at < ?`,
          [cutoff],
        );
        const groups = await tx.execute(
          `DELETE FROM error_groups WHERE status IN ('resolved', 'muted') AND last_seen_at < ?`,
          [cutoff],
        );
        return { groups: groups.rowsAffected, alerts: alerts.rowsAffected };
      });
    },

    drain,
  };
}

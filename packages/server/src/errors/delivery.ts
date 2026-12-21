import type { DbClient, DbExecutor } from '../db/types.ts';
import { newId } from '../ids.ts';
import { defineJob, type JobDefinition, type ScheduledJob } from '../jobs/service.ts';
import { errorFields, type Logger, silentLogger } from '../log/logger.ts';
import * as outbox from './delivery-store.ts';
import { iso } from './sql.ts';
import type { ErrorStore } from './store.ts';
import type {
  AlertSink,
  DeliveryRules,
  EnqueueFn,
  ErrorAlert,
  OutwardBatch,
  QuietHours,
} from './types.ts';

/* The alert outbox: `error_alerts` rows go pending -> sending -> sent | failed | in_app. The
   job `errors.deliver` claims a batch, sends it ONCE and records the result. A send that failed or
   might have been sent is never repeated: a stale `sending` row becomes `failed` after the lease,
   and a failed batch is simply failed. A thrown database error retries the job, which is safe
   because rows already `sending` are not pending.

   Delivery reads and writes the tables directly, so an app builds it before the store and passes
   `enqueueDelivery` into the store's `onAlert`. It never captures its own errors (a loop). It has
   no timers of its own beyond the 15 s race on a send: a future `runAt` is held by the jobs
   runner. */

export const DEFAULT_DELIVERY_RULES: Readonly<DeliveryRules> = {
  bucketMs: 30_000,
  dailyMessageCap: 10,
  maxBatch: 20,
  leaseMs: 300_000,
  pauseAfterFailures: 2,
  pauseMs: 86_400_000,
};

const SEND_TIMEOUT_MS = 15_000;
const DELIVER = 'errors.deliver';

export interface DeliveryOptions {
  db: DbClient;
  app: string;
  sinks: readonly AlertSink[];
  rules?: Partial<DeliveryRules>;
  /** Read at delivery time (the settings service), never inside the record transaction. */
  quietHours: () => Promise<QuietHours | null>;
  link: (fingerprint: string | null) => string | null;
  /** `jobs.enqueue` bound to the app's jobs service. */
  enqueue: EnqueueFn;
  /** Inside the transaction that records the pause (the app's in-app notification). */
  onPaused?: (
    tx: DbExecutor,
    info: { sink: string; failures: number; since: string },
  ) => Promise<void>;
  now?: () => Date;
  log?: Logger;
}

/* ---- time in a zone (Intl only; no dependency) ---- */

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(zone, f);
  }
  return f;
}

interface Local {
  y: number;
  m: number;
  d: number;
  h: number;
  min: number;
}
function localParts(ms: number, zone: string): Local & { asUtc: number } {
  const p: Record<string, number> = {};
  for (const part of formatter(zone).formatToParts(new Date(ms))) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  const { year = 1970, month = 1, day = 1, hour = 0, minute = 0, second = 0 } = p;
  return {
    y: year,
    m: month,
    d: day,
    h: hour,
    min: minute,
    asUtc: Date.UTC(year, month - 1, day, hour, minute, second),
  };
}

/** The instant at which the clock in `zone` reads y-m-d h:min (a day or month past the end rolls
    over). In a gap the later reading is used; in an overlap the first. */
function instantOf(y: number, m: number, d: number, h: number, min: number, zone: string): number {
  const guess = Date.UTC(y, m - 1, d, h, min);
  const offset = (t: number) => localParts(t, zone).asUtc - Math.floor(t / 1000) * 1000;
  const first = guess - offset(guess);
  const second = guess - offset(first);
  return first === second ? first : second;
}

const minutesOf = (hhmm: string): number => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : Number.NaN;
};

function validZone(zone: string): string {
  try {
    formatter(zone);
    return zone;
  } catch {
    return 'UTC';
  }
}

/** Start of the calendar day containing `ms`, and of the next one, in `zone`. */
function dayBounds(ms: number, zone: string): { start: Date; next: Date } {
  const l = localParts(ms, zone);
  return {
    start: new Date(instantOf(l.y, l.m, l.d, 0, 0, zone)),
    next: new Date(instantOf(l.y, l.m, l.d + 1, 0, 0, zone)),
  };
}

/** When `now` is inside the quiet hours, the instant they end; else null. */
function quietEnd(now: Date, q: QuietHours | null): Date | null {
  if (!q) return null;
  const from = minutesOf(q.from);
  const to = minutesOf(q.to);
  if (Number.isNaN(from) || Number.isNaN(to) || from === to) return null;
  const zone = validZone(q.zone);
  const l = localParts(now.getTime(), zone);
  const cur = l.h * 60 + l.min;
  const wraps = from > to;
  const inside = wraps ? cur >= from || cur < to : cur >= from && cur < to;
  if (!inside) return null;
  const dayOffset = wraps && cur >= from ? 1 : 0;
  return new Date(instantOf(l.y, l.m, l.d + dayOffset, Math.floor(to / 60), to % 60, zone));
}

/* ---- the job ---- */

async function sendOnce(sink: AlertSink, batch: OutwardBatch): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      sink.send(batch),
      new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), SEND_TIMEOUT_MS);
      }),
    ]);
    return result === 'sent';
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function errorDelivery(o: DeliveryOptions): {
  /** The `errors.deliver` job (maxAttempts 3; its retries never resend). */
  job: JobDefinition<undefined>;
  /** The daily sweep, for registerHousekeeping. Takes the store when called. */
  sweep: (store: ErrorStore) => ScheduledJob;
  /** Call from onAlert: enqueues `errors.deliver` with dedupeKey `errors.deliver:b:<bucket start
      ISO>` and runAt = the bucket's end. Every alert in a bucket shares one job that runs after
      the bucket closes, so none is lost to the key. */
  enqueueDelivery(tx: DbExecutor, now: Date): Promise<void>;
} {
  const { db } = o;
  const log = o.log ?? silentLogger;
  const rules: DeliveryRules = { ...DEFAULT_DELIVERY_RULES, ...o.rules };
  const clock = o.now;

  async function enqueueDelivery(tx: DbExecutor, now: Date): Promise<void> {
    // The bucket of the later of the alert's clock and the wall clock, so an alert whose commit
    // came late is not filed under a bucket whose job has already read the table.
    const at = Math.max(now.getTime(), (clock ? clock() : new Date()).getTime());
    const start = Math.floor(at / rules.bucketMs) * rules.bucketMs;
    await o.enqueue(tx, DELIVER, undefined, {
      dedupeKey: `${DELIVER}:b:${new Date(start).toISOString()}`,
      runAt: new Date(start + rules.bucketMs),
    });
    // ...and the next bucket's too: a commit that lands just after its own bucket's job read the
    // table (the key is taken, the job has run) is picked up one bucket later, not at the next
    // alert, which may be days away. Shared by every alert of the bucket.
    await o.enqueue(tx, DELIVER, undefined, {
      dedupeKey: `${DELIVER}:b:${new Date(start + rules.bucketMs).toISOString()}`,
      runAt: new Date(start + 2 * rules.bucketMs),
    });
  }

  /** Moves due pending rows to `to` and enqueues a job for then, together. */
  async function holdUntil(now: Date, to: Date, key: string): Promise<void> {
    await db.transaction(async (tx) => {
      await outbox.holdDue(tx, now, to);
      await o.enqueue(tx, DELIVER, undefined, {
        dedupeKey: `${DELIVER}:${key}:${to.toISOString()}`,
        runAt: to,
      });
    });
  }

  async function deliver(now: Date): Promise<void> {
    // 0. A claim that outlived its lease may have been sent: failed, never resent.
    const stale = await outbox.expireStale(db, now, new Date(now.getTime() - rules.leaseMs));
    if (stale > 0) log.warn('errors.alert_uncertain', { count: stale });

    // 1. No outward sink on: the in-app notification was the delivery.
    const enabled: AlertSink[] = [];
    for (const sink of o.sinks) {
      try {
        if ((await sink.enabled?.()) ?? true) enabled.push(sink);
      } catch {
        // an unreadable setting is off
      }
    }
    if (enabled.length === 0) {
      await outbox.dueToInApp(db, now);
      return;
    }

    // 2. Quiet hours hold the batch until they end.
    let quiet: QuietHours | null = null;
    try {
      quiet = await o.quietHours();
    } catch (err) {
      log.warn('errors.quiet_hours_unreadable', errorFields(err));
    }
    const end = quietEnd(now, quiet);
    if (end) {
      await holdUntil(now, end, 'q');
      return;
    }

    // 3. Paused after consecutive failures, until one probe batch is allowed.
    const recent = await outbox.recentBatches(db, rules.pauseAfterFailures);
    const first = recent[0];
    if (
      first &&
      recent.length >= rules.pauseAfterFailures &&
      recent.every((b) => b.failed) &&
      now.getTime() - Date.parse(first.at) < rules.pauseMs
    ) {
      await outbox.dueToInApp(db, now);
      log.warn('errors.delivery_paused');
      return;
    }

    // 4. The day's cap, in messages: every batch claimed today counts, `sending` ones too.
    const zone = validZone(quiet?.zone ?? 'UTC');
    const day = dayBounds(now.getTime(), zone);
    if ((await outbox.messagesSince(db, day.start)) >= rules.dailyMessageCap) {
      await holdUntil(now, day.next, 'd');
      return;
    }

    // 5. Claim: what comes back by batch id is exactly what this run owns. The claim commits
    // first and the cap is counted after it, so of any runs that overlap the later claims see
    // the earlier ones and the day never holds more than `dailyMessageCap` messages. A run that
    // sees the cap already used gives its rows back.
    const due = await outbox.dueIds(db, now, rules.maxBatch);
    if (due.length === 0) return;
    const batchId = newId();
    await outbox.claim(db, due, batchId, now);
    let alerts: ErrorAlert[];
    let since: string;
    let sentToday: number;
    try {
      sentToday = await outbox.messagesSince(db, day.start, batchId);
      if (sentToday >= rules.dailyMessageCap) {
        await outbox.release(db, batchId, now);
        // at the cap: tomorrow. Short of it (two runs raced and both gave way): once more soon.
        if ((await outbox.messagesSince(db, day.start)) >= rules.dailyMessageCap) {
          await holdUntil(now, day.next, 'd');
        } else {
          await db.transaction((tx) =>
            o.enqueue(tx, DELIVER, undefined, {
              dedupeKey: `${DELIVER}:r:${batchId}`,
              runAt: new Date(now.getTime() + 1000 + Math.floor(Math.random() * 4000)),
            }),
          );
        }
        return;
      }
      ({ alerts, since } = await outbox.claimed(db, batchId));
    } catch (err) {
      // nothing was sent: the rows go back to pending instead of waiting out the lease as `failed`
      await outbox.release(db, batchId, now).catch(() => undefined);
      throw err;
    }
    if (alerts.length === 0) return;

    // 6. Send once.
    const batch: OutwardBatch = {
      app: o.app,
      alerts,
      since,
      lastOfDay: sentToday + 1 >= rules.dailyMessageCap,
      link: o.link,
    };
    const results = await Promise.all(
      enabled.map(async (s) => ({ s, ok: await sendOnce(s, batch) })),
    );
    const failedSinks = results.filter((r) => !r.ok).map((r) => r.s.name);
    const status = failedSinks.length === 0 ? 'sent' : 'failed';
    if (status === 'failed') {
      log.warn('errors.alert_failed', { sink: failedSinks.join(','), batch: alerts.length });
    }

    // 7. Record it, and tell once when this failure starts a pause.
    const n = rules.pauseAfterFailures;
    await db.transaction(async (tx) => {
      await outbox.finish(tx, batchId, status, now);
      if (status !== 'failed') return;
      const newest = await outbox.recentBatches(tx, n + 1);
      const lead = newest.slice(0, n);
      const before = newest[n];
      if (lead.length === n && lead.every((b) => b.failed) && !(before?.failed ?? false)) {
        await o.onPaused?.(tx, {
          sink: failedSinks.join(','),
          failures: n,
          since: lead[n - 1]?.at ?? iso(now),
        });
      }
    });

    // 8. More due: the cap, quiet hours and the pause apply again on that run.
    if (await outbox.anyDue(db, now)) {
      await db.transaction((tx) =>
        o.enqueue(tx, DELIVER, undefined, { runAt: now, dedupeKey: `${DELIVER}:f:${batchId}` }),
      );
    }
  }

  const job = defineJob<undefined>({
    kind: DELIVER,
    maxAttempts: 3,
    parse: () => undefined,
    run: async (_payload, ctx) => deliver(clock ? clock() : ctx.now()),
  });

  return {
    job,
    enqueueDelivery,
    sweep: (store) => ({
      name: 'errors.sweep',
      every: '1d',
      job: defineJob<undefined>({
        kind: 'errors.sweep',
        maxAttempts: 3,
        parse: () => undefined,
        run: async () => {
          const swept = await store.sweep();
          if (swept.groups + swept.alerts > 0) log.info('errors.swept', swept);
          // a safety net: an alert left pending past its time (a delivery job lost, a commit
          // that came very late) is picked up here at the latest, not at the next alert
          const at = clock ? clock() : new Date();
          if (await outbox.anyDue(db, at)) {
            // keyed by the minute, not the day: a finished job's key blocks repeats until it is
            // pruned, so a day key would make every later sweep that day a silent no-op
            const minute = new Date(Math.floor(at.getTime() / 60_000) * 60_000);
            await db.transaction((tx) =>
              o.enqueue(tx, DELIVER, undefined, {
                dedupeKey: `${DELIVER}:s:${minute.toISOString()}`,
                runAt: at,
              }),
            );
          }
        },
      }),
    }),
  };
}

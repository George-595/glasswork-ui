import type { DbClient } from '@glassyard/server/db';
import {
  createErrorStore,
  type ErrorAlert,
  type ErrorStore,
  errorDelivery,
  type QuietHours,
} from '@glassyard/server/errors';
import type { JobsService } from '@glassyard/server/jobs';
import { type Logger, silentLogger } from '@glassyard/server/log';
import { createTracer, logSink, recentTraces, type Tracer } from '@glassyard/server/trace';
import type { NotificationsService } from './notifications.ts';
import type { SettingsService } from './settings.ts';

/* Tracing and error alerts, wired for this app (docs: @glassyard/server/errors and @glassyard/server/trace).

   Nothing here exists unless `createServices` is given `observe`: a test, or any caller that does
   not pass it, gets the app exactly as it was (no span, no capture, no extra table read).

   What it does, in two steps because the second needs services that are built after the database:
   1. `createTracing` makes the tracer. With `TRACING=off` it still exists: its spans feed only an
      in-memory ring (2,000 spans, no timer) that keeps a failed request's spans beside its error.
      Nothing is written or sent. `TRACING=log` also writes each span as a debug log line.
   2. `createErrorAlerts` makes the error store and the alert outbox. A new, back or rising error
      raises one in-app `system` notification to the admins, in the same transaction that records
      it, and queues `errors.deliver`. The template has no outward sink, so that job only marks the
      rows `in_app`; an app that adds a sink (an `AlertSink`) passes it to `errorDelivery` here.

   What is never stored or sent: an error message, an input, a person, a URL path (see the package
   README, "What is never stored"). */

/** What the app tells `createServices` to switch on. */
export interface ObserveOptions {
  /** The service name on every span. */
  service: string;
  /** Shown on every error group; null when unknown. */
  release: string | null;
  mode: 'off' | 'log';
  ratio: number;
  /** The same error alerts at most this often (ms). Left out: the package's 4 hours. Set only
      for the local proof (ERRORS_DEV_THROW), where a person throws, resolves and throws again within
      a minute and must see "Error is back"; production refuses that flag, so cannot have it. */
  repeatMs?: number;
}

export interface Tracing {
  tracer: Tracer;
  recent: ReturnType<typeof recentTraces>;
}

export function createTracing(o: ObserveOptions & { log: Logger }): Tracing {
  const recent = recentTraces();
  const tracer = createTracer({
    service: { name: o.service, ...(o.release ? { version: o.release } : {}) },
    sinks: [recent, ...(o.mode === 'log' ? [logSink(o.log)] : [])],
    ratio: o.ratio,
  });
  return { tracer, recent };
}

/** The kinds of in-app notification an alert makes. */
const TITLES = {
  new: 'New error',
  regressed: 'Error is back',
  rising: 'Error is rising',
} as const satisfies Record<ErrorAlert['reason'], string>;

/** "08:00-17:00" and a zone, or null for none (an unreadable value is none). */
export function quietHoursOf(range: string, zone: string): QuietHours | null {
  const m = /^(\d\d:\d\d)-(\d\d:\d\d)$/.exec(range);
  return m?.[1] && m[2] ? { from: m[1], to: m[2], zone } : null;
}

export interface ErrorAlerts {
  store: ErrorStore;
  /** Waits for queued captures, at most `timeoutMs`; never rejects. For shutdown. */
  drain(timeoutMs?: number): Promise<void>;
}

export function createErrorAlerts(deps: {
  db: DbClient;
  log?: Logger;
  jobs: JobsService;
  settings: Pick<SettingsService, 'get'>;
  notifications: Pick<NotificationsService, 'notifyAdmins'>;
  release: string | null;
  /** Names the app in an outward message; the template sends none. */
  app: string;
  repeatMs?: number | undefined;
  now?: () => Date;
}): ErrorAlerts {
  const log = deps.log ?? silentLogger;
  const now = deps.now ?? (() => new Date());
  const { jobs, notifications } = deps;

  const delivery = errorDelivery({
    db: deps.db,
    app: deps.app,
    sinks: [],
    quietHours: async () =>
      quietHoursOf(
        await deps.settings.get('errors.quiet_hours'),
        await deps.settings.get('errors.quiet_zone'),
      ),
    link: (fp) => (fp ? `/admin/errors#${fp}` : '/admin/errors'),
    enqueue: (tx, kind, payload, o) => jobs.enqueue(tx, kind, payload, o),
    onPaused: (tx, info) =>
      notifications.notifyAdmins(tx, {
        kind: 'system',
        title: 'Error alerts are paused',
        body: `${info.sink} failed twice; paused for a day`,
        link: '/admin/errors',
      }),
    now,
    log,
  });
  jobs.register(delivery.job);

  const store = createErrorStore({
    db: deps.db,
    log,
    now,
    release: deps.release,
    ...(deps.repeatMs !== undefined ? { rules: { repeatMs: deps.repeatMs } } : {}),
    onAlert: async (tx, alert) => {
      await notifications.notifyAdmins(tx, {
        kind: 'system',
        title: TITLES[alert.reason],
        body: `${alert.location} · ${alert.errorType} · ${alert.count} ${alert.count === 1 ? 'time' : 'times'}`,
        // the full fingerprint: the Errors page opens only a complete one
        link: `/admin/errors#${alert.fingerprint}`,
      });
      await delivery.enqueueDelivery(tx, now());
    },
  });

  // The daily clean-up is a schedule of its own (registerHousekeeping takes a different Sweep
  // type: a function of `now`, not a job definition).
  const sweep = delivery.sweep(store);
  jobs.register(sweep.job);
  jobs.schedule(sweep);

  return { store, drain: (timeoutMs) => store.drain(timeoutMs) };
}

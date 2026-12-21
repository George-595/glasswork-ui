import type { DbExecutor } from '../db/types.ts';
import type { EnqueueOptions } from '../jobs/service.ts';

export const ERROR_SOURCES = ['http', 'job', 'action', 'ssr', 'stream', 'process'] as const;
export type ErrorSource = (typeof ERROR_SOURCES)[number];
export type GroupStatus = 'open' | 'resolved' | 'muted';
export type AlertReason = 'new' | 'regressed' | 'rising';
export type AlertStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'in_app';
export const FINGERPRINT_VERSION = 1;
/** The one group that counts every error past `ErrorRules.maxOpenGroups`. */
export const OVERFLOW_FINGERPRINT = 'f'.repeat(32);

/** The fields of a finished span the store keeps (a tracer's `FinishedSpan` satisfies it). */
export interface SampleSpan {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: string;
  startTime: number;
  endTime: number;
  status: string;
  attributes: Readonly<Record<string, string | number | boolean>>;
}

export interface CapturedError {
  source: ErrorSource;
  /** Route template ("POST /api/actions/:name"), job kind, action name, or "process". Cut at 160. */
  location: string;
  error: unknown;
  /** Explicit grouping key from code, /^[a-z0-9_.:-]{1,64}$/; anything else is ignored. */
  fingerprint?: string;
  traceId?: string | null;
  spanId?: string | null;
  requestId?: string | null;
  spans?: readonly SampleSpan[];
  at?: Date;
}

export interface ErrorGroup {
  fingerprint: string;
  fingerprintVersion: number;
  source: ErrorSource;
  location: string;
  errorType: string;
  frames: readonly string[];
  status: GroupStatus;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  firstRelease: string | null;
  lastRelease: string | null;
  lastTraceId: string | null;
  lastSpanId: string | null;
  lastRequestId: string | null;
  lastAlertAt: string | null;
}

export interface ErrorGroupDetail extends ErrorGroup {
  sample: readonly SampleSpan[];
  /** The last 20 alert rows. */
  alerts: readonly {
    reason: AlertReason;
    status: AlertStatus;
    createdAt: string;
    dueAt: string;
    finishedAt: string | null;
    release: string | null;
  }[];
}

export interface ErrorRules {
  /** Occurrences within `risingWindowMs` that make a group "rising". Default 20. */
  risingCount: number;
  risingWindowMs: number; // default 3_600_000
  /** No second alert for one group within this time. Default 4 h (Alertmanager's repeat). */
  repeatMs: number; // default 14_400_000
  /** Writes per fingerprint per second; extra occurrences are counted in memory. Default 1. */
  writesPerSecond: number;
  /** The most open groups. A new fingerprint past it is counted into one `other` group (one
      alert for the lot), so a stream of distinct messages cannot make a group, a notification
      and an alert each. Default 200. */
  maxOpenGroups: number;
}

export interface DeliveryRules {
  /** Alerts in one bucket go out as one message (Alertmanager's group_wait). Default 30_000. */
  bucketMs: number;
  /** Outward MESSAGES (batches sent or failed) per calendar day in the quiet-hours zone (UTC with
      none). Default 10. A batch holds up to `maxBatch` alert rows and counts as one. */
  dailyMessageCap: number;
  maxBatch: number; // default 20
  /** A batch stuck in `sending` longer than this is marked failed (uncertain), never resent. */
  leaseMs: number; // default 300_000
  /** Consecutive failed batches that pause outward delivery. Default 2 (scheduled-runs rule 4). */
  pauseAfterFailures: number;
  /** While paused, one probe batch is allowed after this long. Default 24 h. */
  pauseMs: number;
}

export interface ErrorAlert {
  id: string;
  reason: AlertReason;
  /** The full 32 hex. */
  fingerprint: string;
  source: ErrorSource;
  location: string;
  errorType: string;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  release: string | null;
}

/** Where outward alerts go. Generic: no app names in the package. */
export interface AlertSink {
  readonly name: string;
  /** Read at send time (a setting, a configured relay). False: skipped. Default: on. */
  enabled?(): Promise<boolean>;
  /** One message for a batch (a single alert or a digest). 'sent' ONLY on confirmed delivery.
      Must not retry an uncertain send itself. Must resolve within 15 s (else counted failed). */
  send(batch: OutwardBatch): Promise<'sent' | 'failed'>;
}

export interface OutwardBatch {
  app: string;
  alerts: readonly ErrorAlert[];
  /** Earliest created_at in the batch: "since 22:00" when it was held. */
  since: string;
  /** True when this is the day's last allowed message. */
  lastOfDay: boolean;
  link: (fingerprint: string | null) => string | null;
}

export interface QuietHours {
  from: string; // "22:00"
  to: string; // "07:00"
  zone: string; // IANA
}

/** `jobs.enqueue` bound to the app's jobs service. */
export type EnqueueFn = (
  tx: DbExecutor,
  kind: string,
  payload: undefined,
  o: EnqueueOptions,
) => Promise<boolean>;

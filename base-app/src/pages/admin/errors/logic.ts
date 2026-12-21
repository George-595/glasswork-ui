import type { ErrorAlert, ErrorSpan, ErrorStatus } from '~/core/api';
import type { IconName } from '~/core/ui';
import { formatDateTime } from '~/core/utils';

/* The Errors page's pure part: the status words and icons, the one phase value, the `#<fingerprint>`
   deep link, the alert history in words and the sample spans as an indented tree. No React. */

/** The one loading value of a view: `idle` before anything was asked for. */
export type Phase = 'idle' | 'loading' | 'ready' | 'error';

/** A query's state as a phase (`success` is `ready`). */
export function phaseOf(status: 'loading' | 'success' | 'error' | null): Phase {
  if (status === null) return 'idle';
  return status === 'success' ? 'ready' : status;
}

export const STATUSES: readonly ErrorStatus[] = ['open', 'resolved', 'muted'];
export const STATUS_LABEL: Record<ErrorStatus, string> = {
  open: 'Open',
  resolved: 'Resolved',
  muted: 'Muted',
};
/** A status is a word, an icon and a tone: never the tone alone. */
export const STATUS_ICON: Record<ErrorStatus, IconName> = {
  open: 'alert',
  resolved: 'check',
  muted: 'eye-off',
};
export const STATUS_TONE = { open: 'danger', resolved: 'success', muted: 'neutral' } as const;

/** The status buttons a group in `status` offers: the first is the main one. */
export function transitionsFrom(
  status: ErrorStatus,
): readonly { to: ErrorStatus; label: string; busy: string }[] {
  const resolve = { to: 'resolved', label: 'Resolve', busy: 'Resolving…' } as const;
  const mute = { to: 'muted', label: 'Mute', busy: 'Muting…' } as const;
  const reopen = { to: 'open', label: 'Reopen', busy: 'Reopening…' } as const;
  if (status === 'open') return [resolve, mute];
  if (status === 'resolved') return [reopen, mute];
  return [reopen];
}

const FINGERPRINT = /^[0-9a-f]{32}$/;

/** The group a `#<fingerprint>` fragment names. Only the full 32 hex digits count: a short or
    odd fragment (`#main`, an 8-hex prefix) opens nothing. */
export function fingerprintFromHash(hash: string): string | null {
  const value = hash.startsWith('#') ? hash.slice(1) : hash;
  return FINGERPRINT.test(value) ? value : null;
}

/** A release for a table cell: a full commit hash is cut to 7 characters. */
export function shortRelease(release: string | null): string {
  if (!release) return 'Unknown';
  return /^[0-9a-f]{40}$/.test(release) ? release.slice(0, 7) : release;
}

export const REASON_LABEL: Record<ErrorAlert['reason'], string> = {
  new: 'New error',
  regressed: 'Came back after it was resolved',
  rising: 'Rising: many in an hour',
};

/** An alert's delivery in words. */
export function alertStatusText(alert: ErrorAlert): string {
  switch (alert.status) {
    case 'pending':
      return `waiting until ${formatDateTime(alert.dueAt)}`;
    case 'sending':
      return 'sending';
    case 'sent':
      return 'sent';
    case 'failed':
      return 'failed';
    default:
      return 'in-app only';
  }
}

/** One line of the alert history: when it was raised, then how it went. */
export function alertDetail(alert: ErrorAlert): string {
  const release = alert.release ? ` · release ${shortRelease(alert.release)}` : '';
  return `${formatDateTime(alert.createdAt)} · ${alertStatusText(alert)}${release}`;
}

export interface SpanNode {
  id: string;
  name: string;
  /** Milliseconds, rounded; never negative. */
  ms: number;
  failed: boolean;
  children?: SpanNode[];
}

/** The sample spans as a tree: a span under its parent (a span whose parent was not kept is a
    root), siblings by start time. Each has its name, its duration in ms and whether it ended in
    error. Attributes are not read: only the name, the times and the status. */
export function spanTree(spans: readonly ErrorSpan[]): SpanNode[] {
  const byParent = new Map<string | null, ErrorSpan[]>();
  const known = new Set(spans.map((s) => s.spanId));
  for (const s of spans) {
    const parent = s.parentSpanId && known.has(s.parentSpanId) ? s.parentSpanId : null;
    byParent.set(parent, [...(byParent.get(parent) ?? []), s]);
  }
  const build = (parent: string | null, seen: ReadonlySet<string>): SpanNode[] =>
    [...(byParent.get(parent) ?? [])]
      .sort((a, b) => a.startTime - b.startTime)
      .filter((s) => !seen.has(s.spanId))
      .map((s) => {
        const children = build(s.spanId, new Set([...seen, s.spanId]));
        return {
          id: s.spanId,
          name: s.name,
          ms: Math.max(0, Math.round(s.endTime - s.startTime)),
          failed: s.status === 'error',
          ...(children.length > 0 ? { children } : {}),
        };
      });
  return build(null, new Set());
}

/** The ids of every span with children: the tree starts fully open. */
export function branchIds(nodes: readonly SpanNode[]): string[] {
  return nodes.flatMap((n) => (n.children ? [n.id, ...branchIds(n.children)] : []));
}

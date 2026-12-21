import { describe, expect, it } from 'vitest';
import type { ErrorAlert, ErrorSpan } from '~/core/api';
import {
  alertDetail,
  alertStatusText,
  branchIds,
  fingerprintFromHash,
  phaseOf,
  shortRelease,
  spanTree,
  transitionsFrom,
} from './logic';

const FP = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

describe('fingerprintFromHash', () => {
  it('accepts the full 32 hex digits, with or without the #', () => {
    expect(fingerprintFromHash(`#${FP}`)).toBe(FP);
    expect(fingerprintFromHash(FP)).toBe(FP);
  });

  it('opens nothing for a short, long, upper-case or ordinary fragment', () => {
    for (const h of [
      '',
      '#',
      '#main',
      `#${FP.slice(0, 8)}`,
      `#${FP}0`,
      `#${FP.slice(1)}`,
      `#${FP.toUpperCase()}`,
    ]) {
      expect(fingerprintFromHash(h)).toBeNull();
    }
    expect(fingerprintFromHash(`#${'g'.repeat(32)}`)).toBeNull();
  });
});

describe('phaseOf', () => {
  it('names one phase', () => {
    expect(phaseOf(null)).toBe('idle');
    expect(phaseOf('loading')).toBe('loading');
    expect(phaseOf('success')).toBe('ready');
    expect(phaseOf('error')).toBe('error');
  });
});

describe('transitionsFrom', () => {
  it('offers Resolve and Mute on an open group, Reopen and Mute on a resolved one, Reopen on a muted one', () => {
    expect(transitionsFrom('open').map((t) => t.label)).toEqual(['Resolve', 'Mute']);
    expect(transitionsFrom('resolved').map((t) => t.label)).toEqual(['Reopen', 'Mute']);
    expect(transitionsFrom('muted').map((t) => t.label)).toEqual(['Reopen']);
    expect(transitionsFrom('muted')[0]?.to).toBe('open');
  });
});

describe('shortRelease', () => {
  it('cuts a commit hash to 7 characters and leaves a name', () => {
    expect(shortRelease('0123456789abcdef0123456789abcdef01234567')).toBe('0123456');
    expect(shortRelease('v1.2.3')).toBe('v1.2.3');
    expect(shortRelease(null)).toBe('Unknown');
  });
});

const ALERT = (over: Partial<ErrorAlert>): ErrorAlert => ({
  reason: 'new',
  status: 'sent',
  createdAt: '2026-12-20T09:00:00.000Z',
  dueAt: '2026-12-20T09:05:00.000Z',
  finishedAt: null,
  release: null,
  ...over,
});

describe('alert status in words', () => {
  it('says each status', () => {
    expect(alertStatusText(ALERT({ status: 'pending' }))).toBe('waiting until 20 Dec 2026, 09:05');
    expect(alertStatusText(ALERT({ status: 'sending' }))).toBe('sending');
    expect(alertStatusText(ALERT({ status: 'sent' }))).toBe('sent');
    expect(alertStatusText(ALERT({ status: 'failed' }))).toBe('failed');
    expect(alertStatusText(ALERT({ status: 'in_app' }))).toBe('in-app only');
  });

  it('draws times in the UK zone, not the viewer’s', () => {
    // 1 July is British Summer Time: 09:05 UTC is 10:05 there
    expect(alertStatusText(ALERT({ status: 'pending', dueAt: '2026-07-01T09:05:00.000Z' }))).toBe(
      'waiting until 1 Jul 2026, 10:05',
    );
  });

  it('puts the release on the line when there is one', () => {
    expect(alertDetail(ALERT({ release: 'v9' }))).toBe('20 Dec 2026, 09:00 · sent · release v9');
  });
});

const SPAN = (
  id: string,
  parent: string | null,
  start: number,
  end: number,
  status = 'ok',
): ErrorSpan => ({
  traceId: 't',
  spanId: id,
  parentSpanId: parent,
  name: `span ${id}`,
  kind: 'internal',
  startTime: start,
  endTime: end,
  status,
  attributes: {},
});

describe('spanTree', () => {
  it('nests a span under its parent and orders siblings by start time', () => {
    const tree = spanTree([
      SPAN('c', 'a', 30, 40),
      SPAN('a', null, 0, 100.4, 'error'),
      SPAN('b', 'a', 10, 25.6),
    ]);
    expect(tree).toHaveLength(1);
    expect(tree[0]).toMatchObject({ id: 'a', name: 'span a', ms: 100, failed: true });
    expect(tree[0]?.children?.map((n) => [n.id, n.ms, n.failed])).toEqual([
      ['b', 16, false],
      ['c', 10, false],
    ]);
    expect(branchIds(tree)).toEqual(['a']);
  });

  it('treats a span whose parent was not kept as a root, and survives a loop', () => {
    expect(spanTree([SPAN('x', 'gone', 0, 5)]).map((n) => n.id)).toEqual(['x']);
    // two spans that name each other as parents: neither is a root, so nothing loops
    expect(spanTree([SPAN('p', 'q', 0, 1), SPAN('q', 'p', 0, 1)])).toEqual([]);
  });

  it('never gives a negative duration', () => {
    expect(spanTree([SPAN('x', null, 10, 5)])[0]?.ms).toBe(0);
  });
});

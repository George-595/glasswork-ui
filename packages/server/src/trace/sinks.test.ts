import { describe, expect, it } from 'vitest';
import { createLogger } from '../log/logger.ts';
import { logSink, memorySink, recentTraces } from './sinks.ts';
import type { FinishedSpan } from './types.ts';

const span = (traceId: string, n: number): FinishedSpan => ({
  traceId,
  spanId: String(n).padStart(16, '0'),
  parentSpanId: null,
  name: 'job a',
  kind: 'internal',
  startTime: 0,
  endTime: 1.234,
  status: 'unset',
  attributes: {},
  links: [],
  sampled: true,
});
const tid = (c: string) => c.repeat(32);

describe('sinks', () => {
  it('memorySink keeps spans and clears', () => {
    const s = memorySink();
    s.onEnd(span(tid('a'), 1));
    expect(s.spans).toHaveLength(1);
    s.clear();
    expect(s.spans).toHaveLength(0);
  });

  it('logSink writes one debug line named span', () => {
    const lines: string[] = [];
    const log = createLogger({ level: 'debug', write: (l) => lines.push(l) });
    logSink(log).onEnd(span(tid('a'), 1));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      level: 'debug',
      msg: 'span',
      name: 'job a',
      kind: 'internal',
      traceId: tid('a'),
      ms: 1.23,
      status: 'unset',
    });
  });

  it('logSink skips a span the sampler dropped', () => {
    const lines: string[] = [];
    const log = createLogger({ level: 'debug', write: (l) => lines.push(l) });
    logSink(log).onEnd({ ...span(tid('a'), 1), sampled: false });
    expect(lines).toHaveLength(0);
  });

  it('recentTraces take removes and returns a trace; unknown gives empty', () => {
    const r = recentTraces();
    r.onEnd(span(tid('a'), 1));
    r.onEnd(span(tid('a'), 2));
    expect(r.take(tid('a'))).toHaveLength(2);
    expect(r.take(tid('a'))).toEqual([]);
    expect(r.size()).toBe(0);
  });

  it('recentTraces evicts the oldest trace first', () => {
    const r = recentTraces({ maxSpans: 4, maxPerTrace: 50 });
    r.onEnd(span(tid('a'), 1));
    r.onEnd(span(tid('a'), 2));
    r.onEnd(span(tid('b'), 3));
    r.onEnd(span(tid('b'), 4));
    r.onEnd(span(tid('c'), 5));
    expect(r.size()).toBe(3);
    expect(r.take(tid('a'))).toEqual([]);
    expect(r.take(tid('b'))).toHaveLength(2);
    expect(r.take(tid('c'))).toHaveLength(1);
  });

  it('recentTraces caps each trace, keeping its newest spans', () => {
    const r = recentTraces({ maxSpans: 100, maxPerTrace: 3 });
    for (let i = 1; i <= 7; i++) r.onEnd(span(tid('a'), i));
    expect(r.size()).toBe(3);
    expect(r.take(tid('a')).map((s) => s.spanId.slice(-1))).toEqual(['5', '6', '7']);
  });

  it('recentTraces defaults to 2,000 spans and 50 per trace', () => {
    const r = recentTraces();
    for (let i = 0; i < 80; i++) r.onEnd(span(tid('a'), i));
    expect(r.size()).toBe(50);
    for (let t = 0; t < 100; t++)
      for (let i = 0; i < 50; i++) r.onEnd(span(t.toString(16).padStart(32, '0'), i));
    expect(r.size()).toBeLessThanOrEqual(2000);
  });
});

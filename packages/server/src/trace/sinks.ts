/* Where finished spans go. Nothing here sends anything off the machine. */
import type { Logger } from '../log/logger.ts';
import type { FinishedSpan, SpanSink } from './types.ts';

const MEMORY_CAP = 10_000;

/** Keeps the latest spans in memory (tests, local runs). */
export function memorySink(): SpanSink & { readonly spans: FinishedSpan[]; clear(): void } {
  const spans: FinishedSpan[] = [];
  return {
    spans,
    onEnd(span) {
      spans.push(span);
      if (spans.length > MEMORY_CAP) spans.splice(0, spans.length - MEMORY_CAP);
    },
    clear() {
      spans.length = 0;
    },
  };
}

/** One `debug` line `span` per ended, sampled span (so TRACE_SAMPLE_RATIO applies to it, like
    to any exporter). Attributes are already cleaned. */
export function logSink(log: Logger): SpanSink {
  return {
    onEnd(span) {
      if (!span.sampled) return;
      log.debug('span', {
        name: span.name,
        kind: span.kind,
        traceId: span.traceId,
        spanId: span.spanId,
        parentSpanId: span.parentSpanId,
        ms: Math.round((span.endTime - span.startTime) * 100) / 100,
        status: span.status,
        attributes: span.attributes,
      });
    },
  };
}

export interface RecentTraces extends SpanSink {
  /** Removes and returns the spans held for a trace (empty when none). */
  take(traceId: string): FinishedSpan[];
  /** Spans held now. */
  size(): number;
}

/** A bounded ring of recent spans keyed by trace id, so a failed request's spans can be stored
    beside its error. Oldest traces are evicted first; one trace keeps its newest `maxPerTrace`
    spans. No timer. */
export function recentTraces(o: { maxSpans?: number; maxPerTrace?: number } = {}): RecentTraces {
  const maxSpans = Math.max(1, o.maxSpans ?? 2000);
  const maxPerTrace = Math.max(1, o.maxPerTrace ?? 50);
  const traces = new Map<string, FinishedSpan[]>();
  let total = 0;
  return {
    onEnd(span) {
      let list = traces.get(span.traceId);
      if (!list) {
        list = [];
        traces.set(span.traceId, list);
      }
      list.push(span);
      total += 1;
      if (list.length > maxPerTrace) {
        list.shift();
        total -= 1;
      }
      while (total > maxSpans) {
        const oldest = traces.keys().next();
        if (oldest.done) break;
        const evicted = traces.get(oldest.value);
        traces.delete(oldest.value);
        total -= evicted?.length ?? 0;
      }
    },
    take(traceId) {
      const list = traces.get(traceId);
      if (!list) return [];
      traces.delete(traceId);
      total -= list.length;
      return list;
    },
    size: () => total,
  };
}

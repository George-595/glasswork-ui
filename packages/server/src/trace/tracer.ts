/* The tracer: spans, W3C ids, the active span through AsyncLocalStorage, head sampling by trace
   id, and the sinks. No timer exists here except inside `flush`, and only while it waits. */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { safeCode } from '../safe-code.ts';
import { assertExtraAttributes, cleanAttributesDetailed, cleanSpanName } from './attributes.ts';
import type {
  Attributes,
  AttrValue,
  FinishedSpan,
  Span,
  SpanContext,
  SpanKind,
  SpanLink,
  SpanOptions,
  SpanSink,
  SpanStatus,
  Tracer,
  TracerOptions,
} from './types.ts';

const NAME = /^[A-Za-z_$][A-Za-z0-9_$.:-]{0,59}$/;
const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;
const ZERO_TRACE = '0'.repeat(32);
const ZERO_SPAN = '0'.repeat(16);
export const MAX_LINKS = 32;
const KINDS: ReadonlySet<string> = new Set([
  'internal',
  'server',
  'client',
  'producer',
  'consumer',
]);

/** A class name or code, never a message: `err.name` only when it is identifier-shaped, plus
    `:` and `err.code` when that is code-shaped (`safeCode`). Cut at 120. */
export function errorTypeOf(err: unknown): string {
  if (err === null || typeof err !== 'object') return 'non-Error value';
  let type = 'Error';
  try {
    const name = (err as { name?: unknown }).name;
    if (typeof name === 'string' && NAME.test(name)) type = name;
    const code = safeCode((err as { code?: unknown }).code);
    if (code !== undefined) type = `${type}:${code}`;
  } catch {
    // a throwing getter: keep what we have
  }
  return type.length > 120 ? type.slice(0, 120) : type;
}

export const noopContext: SpanContext = Object.freeze({
  traceId: ZERO_TRACE,
  spanId: ZERO_SPAN,
  sampled: false,
});

const noopSpan: Span = {
  spanContext: () => noopContext,
  isRecording: () => false,
  setAttribute() {
    return noopSpan;
  },
  setAttributes() {
    return noopSpan;
  },
  setStatus() {
    return noopSpan;
  },
  updateName() {
    return noopSpan;
  },
  end() {},
  discard() {},
};

/** Records nothing, allocates nothing per span. */
export const noopTracer: Tracer = {
  startSpan: () => noopSpan,
  startActiveSpan: (_name, _options, fn) => fn(noopSpan),
  withSpan: (_span, fn) => fn(),
  activeContext: () => null,
  logFields: () => ({}),
  flush: () => Promise.resolve(),
};

/** Whether `c` is a real span context: well-formed ids, neither of them all zeros. */
export const validContext = (c: unknown): c is SpanContext =>
  typeof c === 'object' &&
  c !== null &&
  TRACE_ID.test((c as SpanContext).traceId) &&
  SPAN_ID.test((c as SpanContext).spanId) &&
  (c as SpanContext).traceId !== ZERO_TRACE &&
  (c as SpanContext).spanId !== ZERO_SPAN;

export function createTracer(o: TracerOptions): Tracer {
  const extra = [...(o.extraAttributes ?? [])];
  assertExtraAttributes(extra);
  const ratio = o.ratio ?? 1;
  if (typeof ratio !== 'number' || Number.isNaN(ratio))
    throw new RangeError('ratio must be a number');
  const now = o.now ?? Date.now;
  const random = o.randomBytes ?? ((n: number) => nodeRandomBytes(n));
  const sinks = [...o.sinks];
  const storage = new AsyncLocalStorage<SpanContext>();

  const hexId = (bytes: number): string => {
    for (let attempt = 0; attempt < 8; attempt++) {
      const hex = Buffer.from(random(bytes)).toString('hex');
      if (hex.length === bytes * 2 && /[1-9a-f]/.test(hex)) return hex;
    }
    return `${'0'.repeat(bytes * 2 - 1)}1`; // a broken source must never give an all-zero id
  };
  const sampledRoot = (traceId: string): boolean =>
    parseInt(traceId.slice(-8), 16) / 2 ** 32 < ratio;

  function startSpan(rawName: string, options: SpanOptions = {}): Span {
    let dropped = 0;
    const cleaned = cleanSpanName(rawName);
    let name = cleaned.name;
    if (cleaned.dropped) dropped += 1;

    const kind: SpanKind = KINDS.has(options.kind as string)
      ? (options.kind as SpanKind)
      : 'internal';
    const requested = options.parent === undefined ? 'current' : options.parent;
    let parent: SpanContext | null = null;
    if (requested === 'current') parent = storage.getStore() ?? null;
    else if (requested !== null && validContext(requested)) parent = requested;

    const traceId = parent ? parent.traceId : hexId(16);
    const sampled = parent ? parent.sampled : sampledRoot(traceId);
    const context: SpanContext = Object.freeze({ traceId, spanId: hexId(8), sampled });
    const parentSpanId = parent ? parent.spanId : null;

    const attrs: Record<string, AttrValue> = {};
    const merge = (input: unknown): void => {
      const r = cleanAttributesDetailed(input, extra);
      Object.assign(attrs, r.attributes);
      dropped += r.dropped;
    };
    merge(options.attributes);

    const links: SpanLink[] = [];
    for (const link of options.links ?? []) {
      if (links.length >= MAX_LINKS || !link || !validContext(link.context)) {
        dropped += 1;
        continue;
      }
      const r = cleanAttributesDetailed(link.attributes, extra);
      dropped += r.dropped;
      const { traceId: t, spanId: s, sampled: sm, isRemote } = link.context;
      links.push({
        context:
          isRemote === undefined
            ? { traceId: t, spanId: s, sampled: sm }
            : { traceId: t, spanId: s, sampled: sm, isRemote },
        attributes: Object.freeze(r.attributes),
      });
    }

    const startTime =
      typeof options.startTime === 'number' && Number.isFinite(options.startTime)
        ? options.startTime
        : now();
    let status: 'unset' | 'ok' | 'error' = 'unset';
    let state: 'open' | 'ended' = 'open';

    const self: Span = {
      spanContext: () => context,
      isRecording: () => state === 'open',
      setAttribute(key, value) {
        if (state === 'open') merge({ [key]: value });
        return self;
      },
      setAttributes(attributes) {
        if (state === 'open') merge(attributes);
        return self;
      },
      setStatus(s: SpanStatus) {
        if (state !== 'open' || status === 'ok') return self;
        if (s.code === 'ok') status = 'ok';
        else if (s.code === 'error') {
          status = 'error';
          const type = typeof s.errorType === 'string' ? s.errorType : 'Error';
          merge({ 'error.type': type });
        }
        return self;
      },
      updateName(next) {
        if (state !== 'open') return self;
        const c = cleanSpanName(next);
        name = c.name;
        if (c.dropped) dropped += 1;
        return self;
      },
      end(endTime) {
        if (state !== 'open') return;
        state = 'ended';
        const end =
          typeof endTime === 'number' && Number.isFinite(endTime)
            ? Math.max(endTime, startTime)
            : Math.max(now(), startTime);
        if (dropped > 0) attrs['app.dropped_attributes'] = dropped;
        const finished: FinishedSpan = {
          traceId,
          spanId: context.spanId,
          parentSpanId,
          name,
          kind,
          startTime,
          endTime: end,
          status,
          attributes: Object.freeze({ ...attrs }) as Attributes,
          links,
          sampled,
        };
        for (const sink of sinks) {
          try {
            sink.onEnd(finished);
          } catch {
            // a broken sink must never break the request
          }
        }
      },
      discard() {
        state = 'ended';
      },
    };
    return self;
  }

  async function startActiveSpan<T>(
    name: string,
    options: SpanOptions,
    fn: (span: Span) => Promise<T>,
  ): Promise<T> {
    const span = startSpan(name, options);
    return storage.run(span.spanContext(), async () => {
      try {
        return await fn(span);
      } catch (err) {
        span.setStatus({ code: 'error', errorType: errorTypeOf(err) });
        throw err;
      } finally {
        span.end();
      }
    });
  }

  return {
    startSpan,
    startActiveSpan,
    withSpan(span, fn) {
      const c = span.spanContext();
      // a span of another tracer, or the noop span, has no context to make active
      return validContext(c) ? storage.run(c, fn) : fn();
    },
    activeContext: () => storage.getStore() ?? null,
    logFields() {
      const c = storage.getStore();
      return c ? { traceId: c.traceId, spanId: c.spanId } : {};
    },
    flush: (timeoutMs = 2000) => flushSinks(sinks, timeoutMs),
  };
}

async function flushSinks(sinks: readonly SpanSink[], timeoutMs: number): Promise<void> {
  const pending: Promise<unknown>[] = [];
  for (const sink of sinks) {
    if (!sink.flush) continue;
    try {
      pending.push(Promise.resolve(sink.flush(timeoutMs)).catch(() => {}));
    } catch {
      // a sink whose flush throws synchronously
    }
  }
  if (pending.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, timeoutMs));
  });
  try {
    await Promise.race([Promise.all(pending), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

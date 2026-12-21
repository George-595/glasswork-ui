/* A `Tracer` over the official @opentelemetry/api, so an app can switch to the SDK without a call
   site changing. This file imports nothing from @opentelemetry: the types below are written from
   the API's documented contract, and otel-adapter.test.ts proves the real API satisfies them.
   OpenTelemetry's context is the only context here, so the two never diverge. */
import { assertExtraAttributes, cleanAttributesDetailed, cleanSpanName } from './attributes.ts';
import { errorTypeOf } from './tracer.ts';
import type {
  AttrValue,
  Span,
  SpanContext,
  SpanKind,
  SpanOptions,
  SpanStatus,
  Tracer,
} from './types.ts';

interface OtelSpanContextLike {
  traceId: string;
  spanId: string;
  traceFlags: number;
  isRemote?: boolean;
}

export interface OtelSpanLike {
  spanContext(): OtelSpanContextLike;
  setAttribute(key: string, value: AttrValue): unknown;
  setAttributes(attributes: Record<string, AttrValue>): unknown;
  setStatus(status: { code: number; message?: string }): unknown;
  updateName(name: string): unknown;
  end(endTime?: number): void;
  isRecording(): boolean;
}

export interface OtelTracerLike {
  startSpan(
    name: string,
    options?: {
      kind?: number;
      attributes?: Record<string, AttrValue>;
      links?: { context: OtelSpanContextLike; attributes?: Record<string, AttrValue> }[];
      startTime?: number;
    },
    context?: unknown,
  ): OtelSpanLike;
}

/** The parts of @opentelemetry/api 1.x the adapter uses. `typeof import('@opentelemetry/api')`
    must be assignable to it (the conformance test proves it). */
export interface OtelApiLike {
  trace: {
    getTracer(name: string, version?: string): OtelTracerLike;
    getSpan(context: unknown): OtelSpanLike | undefined;
    setSpan(context: unknown, span: OtelSpanLike): unknown;
    setSpanContext(context: unknown, spanContext: OtelSpanContextLike): unknown;
  };
  context: {
    active(): unknown;
    with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(
      context: unknown,
      fn: F,
      thisArg?: ThisParameterType<F>,
      ...args: A
    ): ReturnType<F>;
  };
  ROOT_CONTEXT: unknown;
}

const KIND_NUMBER: Record<SpanKind, number> = {
  internal: 0,
  server: 1,
  client: 2,
  producer: 3,
  consumer: 4,
};
const ZERO_TRACE = '0'.repeat(32);
const SPAN_ID = /^[0-9a-f]{16}$/;
const TRACE_ID = /^[0-9a-f]{32}$/;
const MAX_LINKS = 32;

const toOtelContext = (c: SpanContext): OtelSpanContextLike => ({
  traceId: c.traceId,
  spanId: c.spanId,
  traceFlags: c.sampled ? 1 : 0,
  ...(c.isRemote === undefined ? {} : { isRemote: c.isRemote }),
});

const fromOtelContext = (c: OtelSpanContextLike): SpanContext => ({
  traceId: c.traceId,
  spanId: c.spanId,
  sampled: (c.traceFlags & 1) === 1,
  ...(c.isRemote === undefined ? {} : { isRemote: c.isRemote }),
});

const validContext = (c: unknown): c is SpanContext =>
  typeof c === 'object' &&
  c !== null &&
  TRACE_ID.test((c as SpanContext).traceId) &&
  SPAN_ID.test((c as SpanContext).spanId) &&
  (c as SpanContext).traceId !== ZERO_TRACE;

export function fromOtelApi(
  api: OtelApiLike,
  o: { name: string; version?: string; extraAttributes?: readonly string[] },
): Tracer {
  const extra = [...(o.extraAttributes ?? [])];
  assertExtraAttributes(extra);
  const otel = api.trace.getTracer(o.name, o.version);
  const raw = new WeakMap<Span, OtelSpanLike>();

  function wrap(span: OtelSpanLike, startDropped: number): Span {
    let dropped = startDropped;
    let ended = false;
    let ok = false;
    const noteDropped = (n: number): void => {
      if (n <= 0) return;
      dropped += n;
      span.setAttribute('app.dropped_attributes', dropped);
    };
    const set = (input: unknown): void => {
      const r = cleanAttributesDetailed(input, extra);
      if (Object.keys(r.attributes).length > 0) span.setAttributes(r.attributes);
      noteDropped(r.dropped);
    };
    const self: Span = {
      spanContext: () => fromOtelContext(span.spanContext()),
      isRecording: () => !ended && span.isRecording(),
      setAttribute(key, value) {
        if (!ended) set({ [key]: value });
        return self;
      },
      setAttributes(attributes) {
        if (!ended) set(attributes);
        return self;
      },
      setStatus(s: SpanStatus) {
        if (ended || ok) return self;
        if (s.code === 'ok') {
          ok = true;
          span.setStatus({ code: 1 });
        } else if (s.code === 'error') {
          span.setStatus({ code: 2 }); // never a message
          set({ 'error.type': typeof s.errorType === 'string' ? s.errorType : 'Error' });
        }
        return self;
      },
      updateName(name) {
        if (ended) return self;
        const c = cleanSpanName(name);
        span.updateName(c.name);
        if (c.dropped) noteDropped(1);
        return self;
      },
      end(endTime) {
        if (ended) return;
        ended = true;
        span.end(endTime);
      },
      // no OTel equivalent: documented difference, it ends the span
      discard() {
        self.end();
      },
    };
    raw.set(self, span);
    return self;
  }

  function startSpan(rawName: string, options: SpanOptions = {}): Span {
    let dropped = 0;
    const cleanName = cleanSpanName(rawName);
    if (cleanName.dropped) dropped += 1;
    const attrs = cleanAttributesDetailed(options.attributes, extra);
    dropped += attrs.dropped;

    const links: { context: OtelSpanContextLike; attributes?: Record<string, AttrValue> }[] = [];
    for (const link of options.links ?? []) {
      if (links.length >= MAX_LINKS || !link || !validContext(link.context)) {
        dropped += 1;
        continue;
      }
      const la = cleanAttributesDetailed(link.attributes, extra);
      dropped += la.dropped;
      links.push({ context: toOtelContext(link.context), attributes: la.attributes });
    }

    const requested = options.parent === undefined ? 'current' : options.parent;
    let context: unknown = api.context.active();
    if (requested === null) context = api.ROOT_CONTEXT;
    else if (requested !== 'current' && validContext(requested)) {
      context = api.trace.setSpanContext(api.context.active(), toOtelContext(requested));
    }

    const attributes: Record<string, AttrValue> = { ...attrs.attributes };
    if (dropped > 0) attributes['app.dropped_attributes'] = dropped;
    const span = otel.startSpan(
      cleanName.name,
      {
        kind: KIND_NUMBER[options.kind ?? 'internal'] ?? 0,
        attributes,
        links,
        ...(typeof options.startTime === 'number' && Number.isFinite(options.startTime)
          ? { startTime: options.startTime }
          : {}),
      },
      context,
    );
    return wrap(span, dropped);
  }

  const activeContext = (): SpanContext | null => {
    const span = api.trace.getSpan(api.context.active());
    if (!span) return null;
    const c = fromOtelContext(span.spanContext());
    return c.traceId === ZERO_TRACE ? null : c;
  };

  return {
    startSpan,
    async startActiveSpan<T>(
      name: string,
      options: SpanOptions,
      fn: (span: Span) => Promise<T>,
    ): Promise<T> {
      const span = startSpan(name, options);
      const inner = raw.get(span);
      const context = inner ? api.trace.setSpan(api.context.active(), inner) : api.context.active();
      return api.context.with(context, async () => {
        try {
          return await fn(span);
        } catch (err) {
          span.setStatus({ code: 'error', errorType: errorTypeOf(err) });
          throw err;
        } finally {
          span.end();
        }
      });
    },
    withSpan(span, fn) {
      const inner = raw.get(span);
      if (!inner) return fn();
      return api.context.with(api.trace.setSpan(api.context.active(), inner), fn);
    },
    activeContext,
    logFields() {
      const c = activeContext();
      return c ? { traceId: c.traceId, spanId: c.spanId } : {};
    },
    // the SDK's own provider is flushed by the app that installed it
    flush: () => Promise.resolve(),
  };
}

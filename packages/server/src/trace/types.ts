/* The tracer's port, shaped on @opentelemetry/api 1.x semantics (mapping table in README.md). */
export type SpanKind = 'internal' | 'server' | 'client' | 'producer' | 'consumer';
export type AttrValue = string | number | boolean;
export type Attributes = Readonly<Record<string, AttrValue>>;

/** W3C trace context of one span: 32 and 16 lower-case hex characters. */
export interface SpanContext {
  readonly traceId: string;
  readonly spanId: string;
  readonly sampled: boolean;
  /** True when it came from outside this process (a link from an MCP client or a header). */
  readonly isRemote?: boolean;
}

export interface SpanLink {
  readonly context: SpanContext;
  readonly attributes?: Attributes;
}

export type SpanStatus =
  | { readonly code: 'unset' }
  | { readonly code: 'ok' }
  /** errorType is a class name or code, never a message; it is also set as `error.type`. */
  | { readonly code: 'error'; readonly errorType: string };

export interface SpanOptions {
  kind?: SpanKind; // default 'internal'
  /** 'current' (default): the active span, or a new trace. null: always a new trace. */
  parent?: SpanContext | null | 'current';
  attributes?: Attributes;
  links?: readonly SpanLink[];
  /** Epoch milliseconds, fractional allowed. Default: now. */
  startTime?: number;
}

export interface Span {
  spanContext(): SpanContext;
  /** False for the noop tracer's spans and after end(). */
  isRecording(): boolean;
  setAttribute(key: string, value: AttrValue): this;
  setAttributes(attributes: Attributes): this;
  setStatus(status: SpanStatus): this;
  /** The router learns the route after the span began. Checked against SPAN_NAME. */
  updateName(name: string): this;
  /** Ends the span and hands it to the sinks. A second call does nothing. */
  end(endTime?: number): void;
  /** Ours, no OTel equivalent: ends the span without handing it to any sink (a static file).
      The OTel adapter maps it to end(): documented difference. */
  discard(): void;
}

export interface FinishedSpan {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: SpanKind;
  startTime: number;
  endTime: number;
  status: 'unset' | 'ok' | 'error';
  attributes: Attributes;
  links: readonly SpanLink[];
  sampled: boolean;
}

export interface SpanSink {
  /** Called once per ended span, synchronously; a throw is caught and dropped. */
  onEnd(span: FinishedSpan): void;
  flush?(timeoutMs: number): Promise<void>;
}

export interface Tracer {
  startSpan(name: string, options?: SpanOptions): Span;
  /** OTel's startActiveSpan: runs fn with the span active; ends it after; on a throw sets status
      error with errorTypeOf(err) and rethrows. */
  startActiveSpan<T>(
    name: string,
    options: SpanOptions,
    fn: (span: Span) => Promise<T>,
  ): Promise<T>;
  /** Runs fn with `span` active, without ending it: everything fn starts (awaited or not) is its
      child. For a span whose life is longer than one call, such as an HTTP request's. Returns
      what fn returns; a throw passes through. The caller still ends the span. */
  withSpan<T>(span: Span, fn: () => T): T;
  /** The active span's context (AsyncLocalStorage), or null. */
  activeContext(): SpanContext | null;
  /** Log fields for the active span: `{ traceId, spanId }`, or `{}` when none. */
  logFields(): { traceId?: string; spanId?: string };
  /** Flushes every sink; resolves after at most timeoutMs (default 2000); never rejects. */
  flush(timeoutMs?: number): Promise<void>;
}

export interface TracerOptions {
  service: { name: string; version?: string; environment?: string };
  sinks: readonly SpanSink[];
  /** Head sampling for a span that starts a trace, 0..1, by trace id. Default 1. */
  ratio?: number;
  /** Extra keys; each must match /^app\.[a-z0-9_.]{1,60}$/ (else createTracer throws). */
  extraAttributes?: readonly string[];
  now?: () => number;
  randomBytes?: (n: number) => Uint8Array;
}

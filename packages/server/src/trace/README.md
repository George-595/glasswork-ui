# @glassyard/server/trace

A small tracer with no dependencies, shaped on `@opentelemetry/api` 1.x, so an app can later swap
in the official SDK with `fromOtelApi` and no call site changes. Nothing here sends anything
anywhere: spans go to sinks the app chooses (`memorySink`, `logSink`, `recentTraces`). The
`@glassyard/server/trace` entry in `package.json` `exports` is added by the job that wires the first hook (HK1).

- **May import:** `node:crypto`, `node:async_hooks` and `../log/logger.ts` (type only).
- **Never imports** `@opentelemetry/*` (only `otel-adapter.test.ts` does, against the real API, a
  root devDependency of glassyard, never of this package) and never anything from an app.
- **No timer** runs while nothing is happening: the only `setTimeout` is inside `flush`, and only
  while it waits.

## The request's span is the active span

`startSpan` makes a span without making it active. The HTTP server keeps the request's span open for
the whole request, so it runs the request inside `tracer.withSpan(span, fn)` (an `AsyncLocalStorage`
run; `context.with` in the adapter): every query, action, model call and tool call the request starts
is its child, in one trace, and an error captured inside it finds the trace id. `withSpan` does not
end the span; the caller does. `logSink` writes only spans the sampler kept, so `TRACE_SAMPLE_RATIO`
applies to it like to any exporter (`recentTraces` keeps every span: it exists for failed requests).

## Files

| File | What |
|---|---|
| `types.ts` | `Tracer`, `Span`, `SpanContext`, `FinishedSpan`, `SpanSink`, options |
| `tracer.ts` | `createTracer`, `noopTracer`, `errorTypeOf`; the active span is an `AsyncLocalStorage`, set by `startActiveSpan` or `withSpan` |
| `attributes.ts` | `ATTRIBUTE_KEYS` (the only keys a span may carry), `SPAN_NAME`, `cleanAttributes`, `cleanSpanName` |
| `traceparent.ts` | `parseTraceparent` (version `00`, always `isRemote`), `formatTraceparent` |
| `sinks.ts` | `memorySink`, `logSink(log)` (sampled spans only), `recentTraces()` (a bounded ring keyed by trace id; `take` removes) |
| `otel-adapter.ts` | `fromOtelApi(api, ...)`: a `Tracer` over the official API |

## The privacy rule is code

A span carries only keys in `ATTRIBUTE_KEYS` (plus the app's own `app.*` extras, validated by
`createTracer`), with `string | number | boolean` values cut at 256 characters. Anything else is
dropped and counted in `app.dropped_attributes`. A span name must match `SPAN_NAME`; one that does
not becomes its first word (or `span`) and is counted. Build names from route templates and
registered names, never from a request value. `errorTypeOf` gives a class name and a short code
(`safeCode`: upper case, digits and `_`, 2 to 40, like `23505` or `ECONNREFUSED`; any other code is
dropped), never a message. The OTel adapter runs the same cleaning, so the rule holds with either backend.

## Mapping onto `@opentelemetry/api`

| Ours | `@opentelemetry/api` |
|---|---|
| `SpanKind` `internal` `server` `client` `producer` `consumer` | `SpanKind` 0 to 4 |
| `SpanStatus` `unset` `ok` `error` (+ `error.type`) | `SpanStatusCode` 0, 1, 2; `message` never set |
| `spanContext()`, `sampled`, `isRemote` | `spanContext()`, `traceFlags & 1`, `isRemote` |
| `SpanLink { context, attributes }` | `Link { context, attributes }` |
| `setAttribute(s)`, `updateName`, `end`, `isRecording` | same names |
| `startSpan`, `startActiveSpan` | same names (ours always takes options) |
| `withSpan(span, fn)` | `context.with(trace.setSpan(context.active(), span), fn)` |
| no `recordException`, no `addEvent` | deliberately unused |
| `discard()` | none: the adapter maps it to `end()` |

Our status follows OTel: `ok` is final and `unset` is ignored.

## Switching to the SDK

The app installs the SDK and registers `AsyncLocalStorageContextManager`
(`@opentelemetry/context-async-hooks`), pins every `@opentelemetry/*` to one release train, and
passes `fromOtelApi(api, { name })` where it passed `createTracer(...)`. The adapter uses
OpenTelemetry's context as its only context (`context.with(trace.setSpan(...))`), so the two never
diverge. `flush()` on the adapter does nothing: the SDK's provider is flushed by the app.
`OtelApiLike` is written from the API's documented contract; `typeof import('@opentelemetry/api')`
is assignable to it (`otel-adapter.test.ts` is the proof).

/* The only file under packages/server/src that imports @opentelemetry/*: a root devDependency of
   glasswork-ui, never of the package. Typecheck is half the test: the real API must be assignable
   to OtelApiLike. */
import { AsyncLocalStorage } from 'node:async_hooks';
import * as api from '@opentelemetry/api';
import { describe, expect, it } from 'vitest';
import {
  fromOtelApi,
  type OtelApiLike,
  type OtelSpanLike,
  type OtelTracerLike,
} from './otel-adapter.ts';
import { memorySink } from './sinks.ts';
import { createTracer } from './tracer.ts';

const _real: OtelApiLike = api; // compiles, or the adapter's structural types are wrong
void _real;

/** What an app registers with the SDK (`AsyncLocalStorageContextManager`), in a few lines. */
class TestContextManager implements api.ContextManager {
  private readonly store = new AsyncLocalStorage<api.Context>();
  active(): api.Context {
    return this.store.getStore() ?? api.ROOT_CONTEXT;
  }
  with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(
    context: api.Context,
    fn: F,
    thisArg?: ThisParameterType<F>,
    ...args: A
  ): ReturnType<F> {
    return this.store.run(context, () => fn.call(thisArg as ThisParameterType<F>, ...args));
  }
  bind<T>(_context: api.Context, target: T): T {
    return target;
  }
  enable(): this {
    return this;
  }
  disable(): this {
    this.store.disable();
    return this;
  }
}

interface Recorded {
  name: string;
  options:
    | {
        kind?: number;
        attributes?: Record<string, unknown>;
        links?: {
          context: { traceId: string; spanId: string; traceFlags: number; isRemote?: boolean };
          attributes?: Record<string, unknown>;
        }[];
        startTime?: number;
      }
    | undefined;
  context: unknown;
  attributes: Record<string, unknown>;
  status: { code: number; message?: string } | null;
  names: string[];
  ended: number;
}

/** A recording stand-in for an OTel tracer: real context handling, recorded calls. */
function fakeApi() {
  const recorded: Recorded[] = [];
  const spans = new Map<OtelSpanLike, Recorded>();
  let n = 0;
  const hex = (len: number, i: number) => i.toString(16).padStart(len, '0');
  const fake: OtelTracerLike = {
    startSpan(name, options, context) {
      const rec: Recorded = {
        name,
        options,
        context,
        attributes: { ...options?.attributes },
        status: null,
        names: [],
        ended: 0,
      };
      recorded.push(rec);
      n += 1;
      const id = n;
      const parent = context ? api.trace.getSpan(context as api.Context) : undefined;
      const traceId = parent?.spanContext().traceId ?? hex(32, 1000 + n);
      const span: OtelSpanLike = {
        spanContext: () => ({ traceId, spanId: hex(16, id), traceFlags: 1 }),
        setAttribute(k, v) {
          rec.attributes[k] = v;
          return span;
        },
        setAttributes(a) {
          Object.assign(rec.attributes, a);
          return span;
        },
        setStatus(s) {
          rec.status = s;
          return span;
        },
        updateName(nm) {
          rec.names.push(nm);
          return span;
        },
        end() {
          rec.ended += 1;
        },
        isRecording: () => rec.ended === 0,
      };
      spans.set(span, rec);
      return span;
    },
  };
  const fakeApi: OtelApiLike = {
    ...api,
    trace: {
      ...api.trace,
      getTracer: () => fake,
      getSpan: api.trace.getSpan,
      setSpan: api.trace.setSpan,
      setSpanContext: api.trace.setSpanContext,
    },
  } as unknown as OtelApiLike;
  return { api: fakeApi, recorded };
}

describe('fromOtelApi with the real API and its default no-op provider', () => {
  it('spans work and startActiveSpan returns fn value', async () => {
    const tracer = fromOtelApi(api, { name: 'test' });
    const span = tracer.startSpan('GET /x', {
      kind: 'server',
      attributes: { 'http.route': '/x', email: 'a@b.co' },
    });
    span
      .setStatus({ code: 'error', errorType: 'X' })
      .updateName('GET /y')
      .setAttribute('app.role', 'admin');
    expect(span.isRecording()).toBe(false); // the no-op provider records nothing
    span.end();
    span.end();
    span.discard();
    expect(
      await tracer.startActiveSpan('job a', {}, async (s) => {
        s.end();
        return 42;
      }),
    ).toBe(42);
    await expect(
      tracer.startActiveSpan('job a', {}, async () => {
        throw new Error('x');
      }),
    ).rejects.toThrow('x');
    expect(tracer.logFields()).toEqual({});
    expect(tracer.activeContext()).toBeNull();
    await expect(tracer.flush()).resolves.toBeUndefined();
  });

  it('refuses an extra attribute outside app.', () => {
    expect(() => fromOtelApi(api, { name: 't', extraAttributes: ['url.path'] })).toThrow(
      /must match/,
    );
  });
});

describe('fromOtelApi with a recording tracer', () => {
  it('maps kinds to the numbers the API uses', () => {
    const { api: a, recorded } = fakeApi();
    const tracer = fromOtelApi(a, { name: 't' });
    for (const kind of ['internal', 'server', 'client', 'producer', 'consumer'] as const)
      tracer.startSpan('job a', { kind }).end();
    expect(recorded.map((r) => r.options?.kind)).toEqual([
      api.SpanKind.INTERNAL,
      api.SpanKind.SERVER,
      api.SpanKind.CLIENT,
      api.SpanKind.PRODUCER,
      api.SpanKind.CONSUMER,
    ]);
    expect(recorded.map((r) => r.options?.kind)).toEqual([0, 1, 2, 3, 4]);
  });

  it('maps statuses, never sets a message, and sets error.type', () => {
    const { api: a, recorded } = fakeApi();
    const tracer = fromOtelApi(a, { name: 't' });
    tracer.startSpan('job a').setStatus({ code: 'error', errorType: 'Error:23505' }).end();
    tracer
      .startSpan('job a')
      .setStatus({ code: 'ok' })
      .setStatus({ code: 'error', errorType: 'X' })
      .end();
    tracer.startSpan('job a').setStatus({ code: 'unset' }).end();
    expect(recorded[0]!.status).toEqual({ code: api.SpanStatusCode.ERROR });
    expect(recorded[0]!.status).not.toHaveProperty('message');
    expect(recorded[0]!.attributes['error.type']).toBe('Error:23505');
    expect(recorded[1]!.status).toEqual({ code: api.SpanStatusCode.OK });
    expect(recorded[2]!.status).toBeNull();
  });

  it('maps links and the span context fields', () => {
    const { api: a, recorded } = fakeApi();
    const tracer = fromOtelApi(a, { name: 't' });
    const link = { traceId: 'b'.repeat(32), spanId: 'c'.repeat(16), sampled: true, isRemote: true };
    const span = tracer.startSpan('job a', {
      links: [{ context: link, attributes: { 'app.role': 'admin', user: 'x' } }],
      startTime: 1234.5,
    });
    span.end();
    expect(recorded[0]!.options!.links).toEqual([
      {
        context: { traceId: link.traceId, spanId: link.spanId, traceFlags: 1, isRemote: true },
        attributes: { 'app.role': 'admin' },
      },
    ]);
    expect(recorded[0]!.options!.startTime).toBe(1234.5);
    expect(span.spanContext()).toMatchObject({ sampled: true });
    expect(recorded[0]!.attributes['app.dropped_attributes']).toBe(1);
  });

  it('drops a link whose span id is all zeros, as our own tracer does', () => {
    const { api: a, recorded } = fakeApi();
    const tracer = fromOtelApi(a, { name: 't' });
    const dead = { traceId: 'b'.repeat(32), spanId: '0'.repeat(16), sampled: true };
    tracer.startSpan('job a', { links: [{ context: dead }] }).end();
    expect(recorded[0]!.options!.links).toEqual([]);
    expect(recorded[0]!.attributes['app.dropped_attributes']).toBe(1);
  });

  it('cleans attributes and names: a forbidden key or name never reaches the fake', () => {
    const { api: a, recorded } = fakeApi();
    const tracer = fromOtelApi(a, { name: 't', extraAttributes: ['app.room'] });
    const span = tracer.startSpan('GET /reset/a@b.co', {
      attributes: {
        'http.route': '/x',
        email: 'a@b.co',
        'app.room': 'r',
        'app.actor': 'x'.repeat(300),
      },
    });
    span
      .setAttribute('url.query', 'token=1')
      .setAttributes({ 'db.query.text': 'SELECT 1', 'app.role': 'admin' })
      .updateName("SELECT 'x'");
    span.end();
    const r = recorded[0]!;
    expect(r.name).toBe('GET');
    expect(r.names).toEqual(['SELECT']);
    expect(r.attributes).toMatchObject({
      'http.route': '/x',
      'app.room': 'r',
      'app.role': 'admin',
    });
    expect((r.attributes['app.actor'] as string).length).toBe(256);
    expect(r.attributes['email']).toBeUndefined();
    expect(r.attributes['url.query']).toBeUndefined();
    expect(r.attributes['db.query.text']).toBeUndefined();
    expect(r.attributes['app.dropped_attributes']).toBe(5);
    expect(JSON.stringify(recorded)).not.toContain('a@b.co');
  });

  it('end twice ends the underlying span once; mutations after end are ignored', () => {
    const { api: a, recorded } = fakeApi();
    const span = fromOtelApi(a, { name: 't' }).startSpan('job a');
    span.end();
    span.end();
    span.discard();
    span.setAttribute('app.role', 'x');
    expect(recorded[0]!.ended).toBe(1);
    expect(recorded[0]!.attributes['app.role']).toBeUndefined();
    expect(span.isRecording()).toBe(false);
  });
});

describe('fromOtelApi with a real context manager', () => {
  it('uses OpenTelemetry context as the only context: a child sees its parent', async () => {
    api.context.setGlobalContextManager(new TestContextManager());
    try {
      const { api: a, recorded } = fakeApi();
      const tracer = fromOtelApi(a, { name: 't' });
      await tracer.startActiveSpan('GET /a', { kind: 'server' }, async (root) => {
        await new Promise((r) => setTimeout(r, 2));
        expect(tracer.activeContext()?.spanId).toBe(root.spanContext().spanId);
        expect(tracer.logFields().traceId).toBe(root.spanContext().traceId);
        await tracer.startActiveSpan('job x', {}, async (child) => {
          expect(child.spanContext().traceId).toBe(root.spanContext().traceId);
        });
        tracer.startSpan('job y', { parent: null }).end();
      });
      expect(tracer.activeContext()).toBeNull();
      expect(recorded.map((r) => r.ended)).toEqual([1, 1, 1]);
      const child = api.trace.getSpan(recorded[1]!.context as api.Context);
      expect(child?.spanContext().spanId).toBe('0000000000000001');
      expect(api.trace.getSpan(recorded[2]!.context as api.Context)).toBeUndefined();
    } finally {
      api.context.disable();
    }
  });

  it('withSpan makes the span active in OTel context without ending it', async () => {
    api.context.setGlobalContextManager(new TestContextManager());
    try {
      const { api: a, recorded } = fakeApi();
      const tracer = fromOtelApi(a, { name: 't' });
      const root = tracer.startSpan('GET /a', { kind: 'server', parent: null });
      await tracer.withSpan(root, async () => {
        await new Promise((r) => setTimeout(r, 2));
        expect(tracer.activeContext()?.spanId).toBe(root.spanContext().spanId);
        tracer.startSpan('job x').end();
      });
      expect(tracer.activeContext()).toBeNull();
      expect(recorded.map((r) => r.ended)).toEqual([0, 1]);
      const parent = api.trace.getSpan(recorded[1]!.context as api.Context);
      expect(parent?.spanContext().spanId).toBe(root.spanContext().spanId);
    } finally {
      api.context.disable();
    }
  });

  it('an explicit parent context becomes the OTel parent', () => {
    const { api: a, recorded } = fakeApi();
    const tracer = fromOtelApi(a, { name: 't' });
    tracer
      .startSpan('job a', {
        parent: { traceId: 'd'.repeat(32), spanId: 'e'.repeat(16), sampled: true, isRemote: true },
      })
      .end();
    const parent = api.trace.getSpanContext(recorded[0]!.context as api.Context);
    expect(parent).toMatchObject({
      traceId: 'd'.repeat(32),
      spanId: 'e'.repeat(16),
      traceFlags: 1,
      isRemote: true,
    });
  });
});

describe('both backends hold the same privacy rule', () => {
  it('our tracer and the adapter drop the same keys', () => {
    const sink = memorySink();
    createTracer({ service: { name: 't' }, sinks: [sink] })
      .startSpan('job a', { attributes: { email: 'x', 'app.role': 'a' } })
      .end();
    const { api: a, recorded } = fakeApi();
    fromOtelApi(a, { name: 't' })
      .startSpan('job a', { attributes: { email: 'x', 'app.role': 'a' } })
      .end();
    expect(Object.keys(sink.spans[0]!.attributes).sort()).toEqual(
      Object.keys(recorded[0]!.options!.attributes!).sort(),
    );
  });
});

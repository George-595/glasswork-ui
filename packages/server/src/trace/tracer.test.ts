import { afterEach, describe, expect, it, vi } from 'vitest';
import { memorySink } from './sinks.ts';
import { createTracer, errorTypeOf, noopTracer } from './tracer.ts';
import type { SpanSink } from './types.ts';

const svc = { name: 'test' };
const make = (extra: Partial<Parameters<typeof createTracer>[0]> = {}) => {
  const sink = memorySink();
  return { sink, tracer: createTracer({ service: svc, sinks: [sink], ...extra }) };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('tracer', () => {
  it('withSpan makes a span active without ending it, across awaits, and children link to it', async () => {
    const { sink, tracer } = make();
    const root = tracer.startSpan('GET /a', { kind: 'server', parent: null });
    const seen = await tracer.withSpan(root, async () => {
      await new Promise((r) => setTimeout(r, 2));
      const id = tracer.activeContext()?.spanId;
      tracer.startSpan('child').end();
      return id;
    });
    expect(seen).toBe(root.spanContext().spanId);
    expect(tracer.activeContext()).toBeNull();
    expect(sink.spans).toHaveLength(1); // the child only: withSpan does not end the root
    expect(sink.spans[0]!.parentSpanId).toBe(root.spanContext().spanId);
    expect(sink.spans[0]!.traceId).toBe(root.spanContext().traceId);
    root.end();
    expect(sink.spans).toHaveLength(2);
  });

  it('withSpan passes a throw through, and the noop tracer just runs fn', () => {
    const { tracer } = make();
    const root = tracer.startSpan('x', { parent: null });
    expect(() =>
      tracer.withSpan(root, () => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(noopTracer.withSpan(root, () => 7)).toBe(7);
    expect(tracer.withSpan(noopTracer.startSpan('n'), () => tracer.activeContext())).toBeNull();
  });

  it('a child keeps its parent trace id and parentSpanId across await, setTimeout and nesting', async () => {
    const { sink, tracer } = make();
    await tracer.startActiveSpan('GET /a', { kind: 'server' }, async (root) => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 5));
      await tracer.startActiveSpan('job x', {}, async (child) => {
        await new Promise((r) => setTimeout(r, 1));
        expect(tracer.activeContext()?.spanId).toBe(child.spanContext().spanId);
        await tracer.startActiveSpan('SELECT t', {}, async (grand) => {
          await Promise.resolve();
          expect(grand.spanContext().traceId).toBe(root.spanContext().traceId);
        });
      });
      expect(tracer.activeContext()?.spanId).toBe(root.spanContext().spanId);
    });
    expect(tracer.activeContext()).toBeNull();
    const byName = Object.fromEntries(sink.spans.map((s) => [s.name, s]));
    const root = byName['GET /a']!;
    const child = byName['job x']!;
    const grand = byName['SELECT t']!;
    expect(root.parentSpanId).toBeNull();
    expect(child.traceId).toBe(root.traceId);
    expect(child.parentSpanId).toBe(root.spanId);
    expect(grand.parentSpanId).toBe(child.spanId);
    expect(root.kind).toBe('server');
    expect(root.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(root.spanId).toMatch(/^[0-9a-f]{16}$/);
  });

  it('parent null starts a new trace even inside an active span', async () => {
    const { sink, tracer } = make();
    await tracer.startActiveSpan('job a', {}, async (a) => {
      tracer.startSpan('job b', { parent: null }).end();
      expect(a.isRecording()).toBe(true);
    });
    const [b, a] = sink.spans;
    expect(b!.traceId).not.toBe(a!.traceId);
    expect(b!.parentSpanId).toBeNull();
  });

  it('logFields names the active span and is empty otherwise', async () => {
    const { tracer } = make();
    expect(tracer.logFields()).toEqual({});
    await tracer.startActiveSpan('job a', {}, async (s) => {
      expect(tracer.logFields()).toEqual({
        traceId: s.spanContext().traceId,
        spanId: s.spanContext().spanId,
      });
    });
  });

  it('ratio 0 gives unsampled spans that still reach the sink; children follow the root', async () => {
    const { sink, tracer } = make({ ratio: 0 });
    await tracer.startActiveSpan('job a', {}, async () => {
      tracer.startSpan('job b').end();
    });
    expect(sink.spans).toHaveLength(2);
    expect(sink.spans.every((s) => s.sampled === false)).toBe(true);
  });

  it('ratio decides by trace id and children follow the parent flag', () => {
    const bytes = (hex: string) => Buffer.from(hex, 'hex');
    const lowId = `${'a'.repeat(24)}00000010`; // last 8 hex = tiny fraction
    const highId = `${'a'.repeat(24)}f0000000`;
    for (const [id, expected] of [
      [lowId, true],
      [highId, false],
    ] as const) {
      const queue = [bytes(id), bytes('1'.repeat(16))];
      const { sink, tracer } = make({ ratio: 0.5, randomBytes: () => queue.shift()! });
      const span = tracer.startSpan('job a');
      span.end();
      expect(sink.spans[0]!.sampled).toBe(expected);
    }
  });

  it('a throw sets status error with errorTypeOf and rethrows', async () => {
    const { sink, tracer } = make();
    const err = Object.assign(new Error('secret a@b.co'), { code: '23505' });
    await expect(
      tracer.startActiveSpan('job a', {}, async () => {
        throw err;
      }),
    ).rejects.toBe(err);
    const span = sink.spans[0]!;
    expect(span.status).toBe('error');
    expect(span.attributes['error.type']).toBe('Error:23505');
    expect(JSON.stringify(span)).not.toContain('a@b.co');
  });

  it('end twice ends once; later mutations are ignored; isRecording turns false', () => {
    const { sink, tracer } = make();
    const span = tracer.startSpan('job a');
    expect(span.isRecording()).toBe(true);
    span.end();
    span.end();
    span
      .setAttribute('app.role', 'admin')
      .updateName('job b')
      .setStatus({ code: 'error', errorType: 'X' });
    expect(span.isRecording()).toBe(false);
    expect(sink.spans).toHaveLength(1);
    expect(sink.spans[0]!.name).toBe('job a');
    expect(sink.spans[0]!.status).toBe('unset');
    expect(sink.spans[0]!.attributes).toEqual({});
  });

  it('ok is final: a later error does not override it', () => {
    const { sink, tracer } = make();
    const span = tracer.startSpan('job a');
    span.setStatus({ code: 'ok' }).setStatus({ code: 'error', errorType: 'X' }).end();
    expect(sink.spans[0]!.status).toBe('ok');
  });

  it('discard reaches no sink', () => {
    const { sink, tracer } = make();
    const span = tracer.startSpan('GET /static');
    span.discard();
    span.end();
    expect(sink.spans).toHaveLength(0);
    expect(span.isRecording()).toBe(false);
  });

  it('a throwing sink does not break the span or the other sinks', () => {
    const good = memorySink();
    const bad: SpanSink = {
      onEnd() {
        throw new Error('boom');
      },
    };
    const tracer = createTracer({ service: svc, sinks: [bad, good] });
    expect(() => tracer.startSpan('job a').end()).not.toThrow();
    expect(good.spans).toHaveLength(1);
  });

  it('startTime, endTime and links are recorded; attributes and updateName are cleaned', () => {
    const { sink, tracer } = make();
    const link = { traceId: 'b'.repeat(32), spanId: 'c'.repeat(16), sampled: true, isRemote: true };
    const span = tracer.startSpan('GET /x', {
      startTime: 1000.5,
      attributes: { 'http.request.method': 'GET', email: 'a@b.co' },
      links: [
        { context: link, attributes: { 'app.role': 'admin', user: 'x' } },
        { context: { traceId: 'bad', spanId: 'bad', sampled: true } },
      ],
    });
    span.updateName('GET /things/:id');
    span.end(2000);
    const s = sink.spans[0]!;
    expect(s).toMatchObject({
      name: 'GET /things/:id',
      startTime: 1000.5,
      endTime: 2000,
      kind: 'internal',
    });
    expect(s.links).toHaveLength(1);
    expect(s.links[0]!.attributes).toEqual({ 'app.role': 'admin' });
    expect(s.attributes['app.dropped_attributes']).toBe(3);
  });

  it('flush with a sink that never settles resolves after the timeout', async () => {
    vi.useFakeTimers();
    const sink: SpanSink = { onEnd() {}, flush: () => new Promise(() => {}) };
    const tracer = createTracer({ service: svc, sinks: [sink] });
    let done = false;
    const p = tracer.flush(500).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('flush never rejects, even when a sink throws or rejects', async () => {
    const a: SpanSink = { onEnd() {}, flush: () => Promise.reject(new Error('x')) };
    const b: SpanSink = {
      onEnd() {},
      flush: () => {
        throw new Error('y');
      },
    };
    const tracer = createTracer({ service: svc, sinks: [a, b] });
    await expect(tracer.flush()).resolves.toBeUndefined();
  });

  it('with fake timers, 1,000 spans leave no pending timer (nothing runs while idle)', async () => {
    vi.useFakeTimers();
    const { sink, tracer } = make();
    for (let i = 0; i < 1000; i++) {
      if (i % 2) await tracer.startActiveSpan('job a', {}, async () => {});
      else tracer.startSpan('job a').end();
    }
    expect(sink.spans).toHaveLength(1000);
    expect(vi.getTimerCount()).toBe(0);
    await tracer.flush();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never makes an all-zero id, even from a broken random source', () => {
    const { sink, tracer } = make({ randomBytes: (n) => new Uint8Array(n) });
    tracer.startSpan('job a').end();
    expect(sink.spans[0]!.traceId).not.toMatch(/^0+$/);
    expect(sink.spans[0]!.spanId).not.toMatch(/^0+$/);
  });

  it('createTracer refuses an extra attribute outside app.', () => {
    expect(() =>
      createTracer({ service: svc, sinks: [], extraAttributes: ['user.email'] }),
    ).toThrow(/must match/);
    expect(() => createTracer({ service: svc, sinks: [], extraAttributes: ['app.Bad'] })).toThrow(
      /must match/,
    );
    const { sink, tracer } = make({ extraAttributes: ['app.house.room'] });
    tracer.startSpan('job a', { attributes: { 'app.house.room': 'x' } }).end();
    expect(sink.spans[0]!.attributes).toEqual({ 'app.house.room': 'x' });
  });

  it('the noop tracer records nothing and runs fn', async () => {
    const span = noopTracer.startSpan('job a');
    expect(span.isRecording()).toBe(false);
    expect(span.spanContext()).toEqual({
      traceId: '0'.repeat(32),
      spanId: '0'.repeat(16),
      sampled: false,
    });
    expect(noopTracer.logFields()).toEqual({});
    expect(noopTracer.activeContext()).toBeNull();
    expect(await noopTracer.startActiveSpan('job a', {}, async () => 7)).toBe(7);
  });
});

describe('errorTypeOf', () => {
  it('keeps a safe class name and drops text', () => {
    expect(errorTypeOf(new TypeError('x'))).toBe('TypeError');
    const bad = new Error('x');
    bad.name = 'Error: a@b.co';
    expect(errorTypeOf(bad)).toBe('Error');
  });
  it('keeps a safe code and drops an unsafe one', () => {
    expect(errorTypeOf(Object.assign(new Error('x'), { code: '23505' }))).toBe('Error:23505');
    expect(errorTypeOf(Object.assign(new Error('x'), { code: 42 }))).toBe('Error:42');
    expect(errorTypeOf(Object.assign(new Error('x'), { code: 'has a space' }))).toBe('Error');
    expect(errorTypeOf(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBe(
      'Error:ECONNREFUSED',
    );
    // identifier-shaped but not code-shaped: a name or an address goes no further than the class
    for (const code of ['ada.smith', 'ada', 'Ada_Smith', 'a-b', 'X'.repeat(41), 'E']) {
      expect(errorTypeOf(Object.assign(new Error('x'), { code }))).toBe('Error');
    }
  });
  it('handles values that are not errors', () => {
    expect(errorTypeOf('text')).toBe('non-Error value');
    expect(errorTypeOf(null)).toBe('non-Error value');
    expect(errorTypeOf({})).toBe('Error');
  });
  it('cuts at 120', () => {
    expect(errorTypeOf({ name: 'A'.repeat(60) }).length).toBeLessThanOrEqual(120);
  });
});

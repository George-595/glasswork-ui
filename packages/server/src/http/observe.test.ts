/* HK1: the HTTP server's spans and error capture, against a real server on a loopback port. */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { CapturedError } from '../errors/types.ts';
import { createLogger } from '../log/logger.ts';
import { memorySink, recentTraces } from '../trace/sinks.ts';
import { createTracer } from '../trace/tracer.ts';
import { HttpError } from './errors.ts';
import { sendJson } from './json.ts';
import { createApiServer } from './server.ts';
import type { ApiDeps, Route } from './types.ts';

let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

const get = (path: string, handler: Route['handler']): Route => ({
  method: 'GET',
  path,
  auth: 'public',
  handler,
});
const ok: Route['handler'] = async (ctx) => sendJson(ctx.res, 200, { ok: true });

let release: Promise<void> = Promise.resolve();
let open: () => void = () => {};
const hold = () => {
  release = new Promise<void>((r) => {
    open = r;
  });
};

const routes: Route[] = [
  get('/api/things/:id', ok),
  get('/api/boom', async () => {
    throw new TypeError('secret-value alice@example.test');
  }),
  get('/api/missing', async () => {
    throw new HttpError(404, 'not_found', 'No such thing');
  }),
  get('/api/health', ok),
  get('/api/slow', async () => {
    await release;
  }),
  get('/api/slow-boom', async () => {
    await release;
    throw new RangeError('late');
  }),
  get('/api/reset/:who', ok),
];

function setup(observe: boolean | Partial<NonNullable<ApiDeps['observe']>> = true) {
  const sink = memorySink();
  const recent = recentTraces();
  const tracer = createTracer({ service: { name: 'test' }, sinks: [sink, recent] });
  const captured: CapturedError[] = [];
  const lines: string[] = [];
  const log = createLogger({ write: (l) => lines.push(l) });
  const errors = { capture: (e: CapturedError) => void captured.push(e) };
  const deps: ApiDeps = {
    settings: { allowedOrigins: [], publicHosts: [] },
    authenticate: async () => null,
    log,
    routes,
    ...(observe
      ? { observe: { tracer, errors, recent, ...(observe === true ? {} : observe) } }
      : {}),
  };
  const made = createApiServer(deps);
  server = made;
  const ready = new Promise<string>((r) =>
    made.listen(0, '127.0.0.1', () =>
      r(`http://127.0.0.1:${(made.address() as AddressInfo).port}`),
    ),
  );
  return { ready, sink, captured, lines };
}

const settle = () => new Promise((r) => setTimeout(r, 30));

describe('http observe', () => {
  it('a matched route is one server span named by its template, with no path or query', async () => {
    const t = setup();
    const base = await t.ready;
    const res = await fetch(`${base}/api/things/42?token=abc`);
    expect(res.status).toBe(200);
    await settle();
    expect(t.sink.spans).toHaveLength(1);
    const span = t.sink.spans[0]!;
    expect(span.name).toBe('GET /api/things/:id');
    expect(span.kind).toBe('server');
    expect(span.parentSpanId).toBeNull();
    expect(span.attributes['http.route']).toBe('/api/things/:id');
    expect(span.attributes['http.response.status_code']).toBe(200);
    expect(span.attributes['http.request.method']).toBe('GET');
    const keys = Object.keys(span.attributes);
    expect(keys).not.toContain('url.path');
    expect(keys).not.toContain('url.query');
    // ids are random hex and can hold "42" by chance: look only at what the request could leak
    const { 'app.request_id': _id, ...rest } = span.attributes;
    expect(JSON.stringify([span.name, rest])).not.toMatch(/42|abc/);
  });

  it('an unexpected error gives a 500, an error span and one capture with the spans', async () => {
    const t = setup();
    const base = await t.ready;
    const res = await fetch(`${base}/api/boom`);
    expect(res.status).toBe(500);
    await settle();
    const span = t.sink.spans[0]!;
    expect(span.status).toBe('error');
    expect(span.attributes['error.type']).toBe('TypeError');
    expect(span.attributes['http.response.status_code']).toBe(500);
    expect(t.captured).toHaveLength(1);
    const c = t.captured[0]!;
    expect(c.source).toBe('http');
    expect(c.location).toBe('GET /api/boom');
    expect(c.traceId).toBe(span.traceId);
    expect(c.spanId).toBe(span.spanId);
    expect(c.requestId).toBe(span.attributes['app.request_id']);
    expect(c.spans?.map((s) => s.spanId)).toEqual([span.spanId]);
    const { fingerprintOf } = await import('../errors/fingerprint.ts');
    expect(span.attributes['app.error.fingerprint']).toBe(
      fingerprintOf({ source: c.source, location: c.location, error: c.error }).fingerprint,
    );
    expect(JSON.stringify(span)).not.toMatch(/secret-value|alice|example\.test/);
  });

  it('an HttpError is not captured and leaves the status unset', async () => {
    const t = setup();
    const base = await t.ready;
    expect((await fetch(`${base}/api/missing`)).status).toBe(404);
    await settle();
    expect(t.captured).toHaveLength(0);
    expect(t.sink.spans[0]!.status).toBe('unset');
    expect(t.sink.spans[0]!.attributes['http.response.status_code']).toBe(404);
  });

  it('/api/health makes no span; untraced is configurable', async () => {
    const t = setup();
    const base = await t.ready;
    await fetch(`${base}/api/health`);
    await settle();
    expect(t.sink.spans).toHaveLength(0);
    await fetch(`${base}/api/things/1`);
    await settle();
    expect(t.sink.spans).toHaveLength(1);
  });

  const TP = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';

  it('a traceparent is ignored by default: a new trace, no link', async () => {
    const t = setup();
    const base = await t.ready;
    await fetch(`${base}/api/things/1`, { headers: { traceparent: TP } });
    await settle();
    const span = t.sink.spans[0]!;
    expect(span.traceId).not.toBe('0af7651916cd43dd8448eb211c80319c');
    expect(span.parentSpanId).toBeNull();
    expect(span.links).toHaveLength(0);
  });

  it("in 'link' mode a traceparent is a link, never the parent", async () => {
    const t = setup({ incomingTraceparent: 'link' });
    const base = await t.ready;
    await fetch(`${base}/api/things/1`, { headers: { traceparent: TP } });
    await fetch(`${base}/api/things/1`, { headers: { traceparent: 'garbage' } });
    await settle();
    const [a, b] = t.sink.spans;
    expect(a!.traceId).not.toBe('0af7651916cd43dd8448eb211c80319c');
    expect(a!.parentSpanId).toBeNull();
    expect(a!.links).toHaveLength(1);
    expect(a!.links[0]!.context.traceId).toBe('0af7651916cd43dd8448eb211c80319c');
    expect(b!.links).toHaveLength(0);
  });

  it('a path with an email and a token puts nothing of it on the span', async () => {
    const t = setup();
    const base = await t.ready;
    await fetch(`${base}/api/reset/someone@example.test?token=abc`);
    await fetch(`${base}/nowhere/someone@example.test?token=abc`);
    await settle();
    expect(t.sink.spans.length).toBeGreaterThan(0);
    for (const span of t.sink.spans) {
      // random hex ids can hold "abc" by chance, so read the name and the attributes
      const { 'app.request_id': _id, ...rest } = span.attributes;
      const text = JSON.stringify([span.name, rest]);
      expect(text).not.toMatch(/@|example|abc|someone/);
    }
  });

  it('an unknown method is named HTTP, never the client word', async () => {
    const t = setup();
    const base = await t.ready;
    await fetch(`${base}/api/things/1`, { method: 'PURGE' });
    await settle();
    const span = t.sink.spans[0]!;
    expect(span.name).toMatch(/^HTTP/);
    expect(JSON.stringify(span)).not.toMatch(/PURGE/);
  });

  it('the log line carries traceId and spanId with observe, and is the 1.0.62 line without', async () => {
    const on = setup();
    await fetch(`${await on.ready}/api/things/1`);
    await settle();
    const lineOn = JSON.parse(on.lines.find((l) => l.includes('"request"')) ?? '{}');
    expect(lineOn.traceId).toBe(on.sink.spans[0]!.traceId);
    expect(lineOn.spanId).toBe(on.sink.spans[0]!.spanId);
    await new Promise<void>((r) => server?.close(() => r()));

    const off = setup(false);
    await fetch(`${await off.ready}/api/things/1`);
    await settle();
    const raw = off.lines.find((l) => l.includes('"request"')) ?? '';
    const line = JSON.parse(raw);
    expect(Object.keys(line)).toEqual([
      'time',
      'level',
      'msg',
      'requestId',
      'method',
      'path',
      'status',
      'ms',
    ]);
    expect(off.sink.spans).toHaveLength(0);
    expect(off.captured).toHaveLength(0);
  });

  it('without observe an unexpected error logs exactly as before and captures nothing', async () => {
    const t = setup(false);
    const base = await t.ready;
    expect((await fetch(`${base}/api/boom`)).status).toBe(500);
    await settle();
    const line = JSON.parse(t.lines.find((l) => l.includes('unhandled error')) ?? '{}');
    expect(Object.keys(line)).toEqual([
      'time',
      'level',
      'msg',
      'requestId',
      'errorId',
      'method',
      'path',
      'errName',
      'errMessage',
    ]);
    expect(t.captured).toHaveLength(0);
  });

  it('a client that leaves ends the span; an error after that is still captured once', async () => {
    const t = setup();
    const base = await t.ready;
    hold();
    const gone = new AbortController();
    const pending = fetch(`${base}/api/slow`, { signal: gone.signal }).catch(() => undefined);
    await settle();
    expect(t.sink.spans).toHaveLength(0);
    gone.abort();
    await pending;
    await settle();
    expect(t.sink.spans).toHaveLength(1); // ended on 'close', not left open forever
    expect(t.sink.spans[0]!.attributes['http.response.status_code']).toBeUndefined();
    open();

    hold();
    const gone2 = new AbortController();
    const pending2 = fetch(`${base}/api/slow-boom`, { signal: gone2.signal }).catch(
      () => undefined,
    );
    await settle();
    gone2.abort();
    await pending2;
    await settle();
    open();
    await settle();
    expect(t.captured).toHaveLength(1);
    expect(t.captured[0]!.location).toBe('GET /api/slow-boom');
    expect((t.captured[0]!.error as Error).name).toBe('RangeError');
  });
});

import { describe, expect, it } from 'vitest';
import {
  ATTRIBUTE_KEYS,
  assertExtraAttributes,
  cleanAttributes,
  cleanSpanName,
  SPAN_NAME,
} from './attributes.ts';
import { memorySink } from './sinks.ts';
import { createTracer } from './tracer.ts';

describe('cleanAttributes', () => {
  it('drops unlisted keys and counts them', () => {
    const out = cleanAttributes({
      email: 'a@b.co',
      'url.path': '/reset/x',
      'url.query': 'token=1',
      'http.request.body': '{}',
      'db.query.text': 'SELECT 1',
      'user.id': 'u1',
      'http.route': '/api/things/:id',
    });
    expect(out).toEqual({ 'http.route': '/api/things/:id', 'app.dropped_attributes': 6 });
  });

  it('cuts strings at 256 and drops values that are not string, number or boolean', () => {
    const out = cleanAttributes({
      'app.actor': 'x'.repeat(300),
      'http.response.status_code': 200,
      'app.role': { nested: 1 },
      'server.port': Number.NaN,
      'app.job.attempt': true,
    });
    expect((out['app.actor'] as string).length).toBe(256);
    expect(out['http.response.status_code']).toBe(200);
    expect(out['app.job.attempt']).toBe(true);
    expect(out['app.role']).toBeUndefined();
    expect(out['app.dropped_attributes']).toBe(2);
  });

  it('the tracer-owned dropped key cannot be set by a caller', () => {
    expect(cleanAttributes({ 'app.dropped_attributes': 99 })).toEqual({});
  });

  it('allows extra keys only when passed, and only under app.', () => {
    expect(cleanAttributes({ 'app.room': 'a' }, ['app.room'])).toEqual({ 'app.room': 'a' });
    expect(cleanAttributes({ 'app.room': 'a' })['app.dropped_attributes']).toBe(1);
    expect(() => assertExtraAttributes(['email'])).toThrow(/must match/);
    expect(() => assertExtraAttributes(['url.path'])).toThrow(/must match/);
  });

  it('is not fooled by __proto__ or non-objects', () => {
    const input = JSON.parse('{"__proto__": {"x": 1}, "app.role": "a"}');
    const out = cleanAttributes(input);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['x']).toBeUndefined();
    expect(cleanAttributes(null)).toEqual({});
    expect(cleanAttributes('x')).toEqual({});
  });

  it('lists no forbidden key', () => {
    const forbidden = [
      'url.path',
      'url.query',
      'url.full',
      'http.request.body',
      'db.query.text',
      'user.id',
      'user.email',
    ];
    for (const key of forbidden)
      expect((ATTRIBUTE_KEYS as readonly string[]).includes(key)).toBe(false);
  });
});

describe('span names', () => {
  it('accepts names built from templates and registered values', () => {
    for (const name of [
      'GET /api/things/:id',
      'job errors.deliver',
      'SELECT users',
      'tools/call list_things',
      'chat claude-x',
      'transaction',
      'action things.create',
    ]) {
      expect(SPAN_NAME.test(name)).toBe(true);
      expect(cleanSpanName(name)).toEqual({ name, dropped: false });
    }
  });

  it('cuts anything else to its first word', () => {
    expect(cleanSpanName('GET /reset/a@b.co')).toEqual({ name: 'GET', dropped: true });
    expect(cleanSpanName("SELECT 'x'")).toEqual({ name: 'SELECT', dropped: true });
    expect(cleanSpanName('job x\ninjected')).toEqual({ name: 'job', dropped: true });
    expect(cleanSpanName(`GET /${'a'.repeat(300)}`)).toEqual({ name: 'GET', dropped: true });
  });

  it('falls back to span', () => {
    expect(cleanSpanName('a@b.co')).toEqual({ name: 'span', dropped: true });
    expect(cleanSpanName('')).toEqual({ name: 'span', dropped: true });
    expect(cleanSpanName('x'.repeat(300))).toEqual({ name: 'span', dropped: true });
    expect(cleanSpanName(42)).toEqual({ name: 'span', dropped: true });
  });

  it('the tracer counts a cleaned name and never stores the original', () => {
    const sink = memorySink();
    const tracer = createTracer({ service: { name: 't' }, sinks: [sink] });
    tracer.startSpan('GET /reset/a@b.co').end();
    const span = tracer.startSpan('GET /ok');
    span.updateName('GET /reset/a@b.co');
    span.end();
    expect(sink.spans[0]).toMatchObject({
      name: 'GET',
      attributes: { 'app.dropped_attributes': 1 },
    });
    expect(sink.spans[1]).toMatchObject({
      name: 'GET',
      attributes: { 'app.dropped_attributes': 1 },
    });
    expect(JSON.stringify(sink.spans)).not.toContain('a@b.co');
  });

  it('a forbidden key set later on a span never survives', () => {
    const sink = memorySink();
    const tracer = createTracer({ service: { name: 't' }, sinks: [sink] });
    tracer
      .startSpan('job a')
      .setAttribute('email', 'a@b.co')
      .setAttributes({ 'url.query': 'x=1' })
      .end();
    expect(sink.spans[0]!.attributes).toEqual({ 'app.dropped_attributes': 2 });
  });
});

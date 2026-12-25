import { describe, expect, it } from 'vitest';
import { DATE_TIME_PATTERN, dateTime, validate } from './schema.ts';

const SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 5 },
    days: { type: 'integer', enum: [7, 30] },
    ratio: { type: 'number', minimum: 0, maximum: 1 },
    on: { type: 'boolean' },
    day: { type: 'string', format: 'date' },
    tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] }, maxItems: 2 },
    spec: { type: 'object' },
    nested: {
      type: 'object',
      properties: { id: { type: 'string', pattern: '^[a-z]+$' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  required: ['title'],
  additionalProperties: false,
} as const;

describe('validate', () => {
  it('passes a good value through, typed', () => {
    const r = validate(SCHEMA, {
      title: 'Hi',
      days: 7,
      ratio: 0.5,
      on: true,
      day: '2026-10-15',
      tags: ['a'],
      spec: { anything: [1, 2] },
      nested: { id: 'abc' },
    });
    expect(r).toMatchObject({ ok: true, value: { days: 7, spec: { anything: [1, 2] } } });
    // the value is typed from the schema
    const days: 7 | 30 | undefined = r.ok ? r.value.days : undefined;
    expect(days).toBe(7);
  });

  it('names the first wrong field by its path', () => {
    const cases: [unknown, string][] = [
      [{}, 'title: is required'],
      [{ title: '' }, 'title: must not be empty'],
      [{ title: 'toolong' }, 'title: must be at most 5 characters'],
      [{ title: 'x', days: 8 }, 'days: must be one of 7, 30'],
      [{ title: 'x', days: 7.5 }, 'days: must be a whole number'],
      [{ title: 'x', ratio: 2 }, 'ratio: must be at most 1'],
      [{ title: 'x', on: 'yes' }, 'on: must be true or false'],
      [{ title: 'x', day: '15/10/2026' }, 'day: must be a date, YYYY-MM-DD'],
      [{ title: 'x', tags: ['a', 'c'] }, 'tags[1]: must be one of a, b'],
      [{ title: 'x', tags: ['a', 'b', 'a'] }, 'tags: must have at most 2 items'],
      [{ title: 'x', nested: {} }, 'nested.id: is required'],
      [{ title: 'x', nested: { id: 'A1' } }, 'nested.id: is not in the expected form'],
      [{ title: 'x', nested: { id: 'a', extra: 1 } }, 'nested.extra: is not a known field'],
      [{ title: 'x', sneaky: 1 }, 'sneaky: is not a known field'],
      ['nope', 'input: must be an object'],
    ];
    for (const [value, error] of cases) {
      expect(validate(SCHEMA, value)).toEqual({ ok: false, error });
    }
  });

  it('treats null as absent for an optional field, not a required one', () => {
    expect(validate(SCHEMA, { title: 'x', days: null })).toEqual({
      ok: true,
      value: { title: 'x' },
    });
    expect(validate(SCHEMA, { title: null })).toEqual({ ok: false, error: 'title: is required' });
  });

  it('drops unknown keys when the object allows them', () => {
    const open = { type: 'object', properties: { a: { type: 'string' } } } as const;
    expect(validate(open, { a: 'x', b: 1 })).toEqual({ ok: true, value: { a: 'x' } });
  });
});

describe('prototype keys', () => {
  it('treats "__proto__" and "constructor" as unknown fields', () => {
    const schema = {
      type: 'object',
      properties: { a: { type: 'string' } },
      required: ['a'],
    } as const;
    const raw = JSON.parse('{"a":"x","__proto__":{"b":1},"constructor":2}');
    const r = validate(schema, raw);
    expect(r).toEqual({ ok: true, value: { a: 'x' } });
    const strict = { ...schema, additionalProperties: false } as const;
    expect(validate(strict, raw).ok).toBe(false);
  });
});

describe('null and anyOf', () => {
  const nullable = {
    type: 'object',
    properties: {
      label: { anyOf: [{ type: 'string', maxLength: 3 }, { type: 'null' }] },
      note: { type: 'null' },
      plain: { type: 'string' },
    },
    required: ['label'],
    additionalProperties: false,
  } as const;

  it('accepts either branch and names the path when none match', () => {
    expect(validate(nullable, { label: 'ab' })).toEqual({ ok: true, value: { label: 'ab' } });
    expect(validate(nullable, { label: 'abcd' })).toEqual({
      ok: false,
      error: 'label: must match one of the allowed forms',
    });
    expect(validate(nullable, { label: 3 })).toEqual({
      ok: false,
      error: 'label: must match one of the allowed forms',
    });
  });

  it('keeps null where the schema accepts it, required or optional', () => {
    expect(validate(nullable, { label: null })).toEqual({ ok: true, value: { label: null } });
    expect(validate(nullable, { label: 'a', note: null })).toEqual({
      ok: true,
      value: { label: 'a', note: null },
    });
    const optionalNullable = {
      type: 'object',
      properties: { x: { anyOf: [{ type: 'integer' }, { type: 'null' }] } },
    } as const;
    expect(validate(optionalNullable, { x: null })).toEqual({ ok: true, value: { x: null } });
  });

  it("keeps today's meaning of null where it is not accepted", () => {
    expect(validate(nullable, { label: 'a', plain: null })).toEqual({
      ok: true,
      value: { label: 'a' },
    });
    const required = {
      type: 'object',
      properties: { p: { type: 'string' } },
      required: ['p'],
    } as const;
    expect(validate(required, { p: null })).toEqual({ ok: false, error: 'p: is required' });
  });

  it('type null refuses anything else', () => {
    expect(validate({ type: 'null' }, 'x')).toEqual({ ok: false, error: 'input: must be null' });
    expect(validate({ type: 'null' }, null)).toEqual({ ok: true, value: null });
  });
});

describe('boolean const', () => {
  it('accepts only the constant', () => {
    const t = { type: 'boolean', const: true } as const;
    expect(validate(t, true)).toEqual({ ok: true, value: true });
    expect(validate(t, false)).toEqual({ ok: false, error: 'input: must be true' });
    expect(validate(t, 'true')).toEqual({ ok: false, error: 'input: must be true or false' });
  });
});

describe('object oneOf', () => {
  const either = {
    type: 'object',
    properties: { a: { type: 'string' }, b: { type: 'string' } },
    oneOf: [
      { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
      { type: 'object', properties: { b: { type: 'string' } }, required: ['b'] },
    ],
  } as const;

  it('takes exactly one branch', () => {
    expect(validate(either, { a: 'x' })).toEqual({ ok: true, value: { a: 'x' } });
    expect(validate(either, { b: 'y' })).toEqual({ ok: true, value: { b: 'y' } });
    const none = { error: 'input: must match exactly one of the allowed forms' };
    expect(validate(either, {})).toEqual({ ok: false, ...none });
    expect(validate(either, { a: 'x', b: 'y' })).toEqual({ ok: false, ...none });
  });

  it('names the path of a nested object', () => {
    const outer = { type: 'object', properties: { pick: either }, required: ['pick'] } as const;
    expect(validate(outer, { pick: {} })).toEqual({
      ok: false,
      error: 'pick: must match exactly one of the allowed forms',
    });
  });
});

describe('date-time', () => {
  it('takes an instant ending in Z, with or without fractions', () => {
    const s = dateTime();
    for (const ok of [
      '2026-12-20T10:00:00Z',
      '2026-12-20T10:00:00.5Z',
      '2026-12-20T10:00:00.123456789Z',
    ]) {
      expect(validate(s, ok)).toEqual({ ok: true, value: ok });
    }
  });

  it('refuses a day the calendar does not have', () => {
    const s = { type: 'string', format: 'date' } as const;
    expect(validate(s, '2028-02-29').ok).toBe(true);
    for (const bad of ['2026-02-31', '2026-04-31', '2026-02-29', '2026-13-01', '2026-01-32'])
      expect([bad, validate(s, bad)]).toEqual([
        bad,
        { ok: false, error: 'input: must be a date, YYYY-MM-DD' },
      ]);
  });

  it('refuses offsets, impossible instants and other shapes', () => {
    const s = dateTime();
    for (const bad of [
      '2026-12-20T10:00:00+01:00',
      '2026-12-20T10:00:00',
      '2026-12-20',
      '2026-02-31T10:00:00Z',
      '2026-12-20T24:00:00Z',
      '2026-12-20T10:00:00.Z',
      'now',
    ]) {
      expect(validate(s, bad)).toEqual({
        ok: false,
        error: expect.stringMatching(/^input: must be a time|^input: is not in the expected form/),
      });
    }
    expect(validate(s, 5)).toEqual({ ok: false, error: 'input: must be a string' });
  });

  it('carries the pattern, and the pattern alone refuses an offset', () => {
    const s = dateTime({ description: 'when' });
    expect(s).toEqual({
      type: 'string',
      description: 'when',
      format: 'date-time',
      pattern: DATE_TIME_PATTERN,
    });
    const re = new RegExp(s.pattern);
    expect(re.test('2026-12-20T10:00:00Z')).toBe(true);
    expect(re.test('2026-12-20T10:00:00.250Z')).toBe(true);
    expect(re.test('2026-12-20T10:00:00+01:00')).toBe(false);
    expect(re.test('2026-12-20T10:00:00z')).toBe(false);
  });

  it('refuses a bare date-time schema without the pattern on a bad value too', () => {
    expect(validate({ type: 'string', format: 'date-time' }, '2026-12-20T10:00:00+01:00').ok).toBe(
      false,
    );
  });
});

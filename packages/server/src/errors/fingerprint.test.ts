import { beforeEach, describe, expect, it, vi } from 'vitest';

/* Records every string hashed, so a test can see what went into the fingerprint. */
const hashed: string[] = [];
vi.mock('node:crypto', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:crypto')>();
  return {
    ...real,
    createHash: (alg: string) => {
      const h = real.createHash(alg);
      const update = h.update.bind(h);
      h.update = ((data: string, ...rest: never[]) => {
        hashed.push(String(data));
        return update(data, ...rest);
      }) as typeof h.update;
      return h;
    },
  };
});

const { fingerprintOf, normaliseMessage } = await import('./fingerprint.ts');

const ROOT = '/srv/app';
const err = (message: string, frames: string[], name = 'Error'): Error => {
  const e = new Error(message);
  e.name = name;
  e.stack = [`${name}: ${message}`, ...frames.map((f) => `    at ${f}`)].join('\n');
  return e;
};
const outside = (m: string) => err(m, ['x (/elsewhere/lib.js:1:1)']);
const root = () => err('boom', ['load (/srv/app/server/things.ts:10:5)'], 'TypeError');
const base = { source: 'http', location: 'GET /api/things/:id' } as const;
const fp = (error: unknown, extra: { fingerprint?: string } = {}) =>
  fingerprintOf({ ...base, error, ...extra }, ROOT);

beforeEach(() => {
  hashed.length = 0;
});

describe('fingerprintOf', () => {
  it('is the same for the same function at a different line, and for a different message', () => {
    const a = err('first', ['load (/srv/app/server/things.ts:10:5)']);
    const b = err('second one', ['load (/srv/app/server/things.ts:99:1)']);
    expect(fp(a).fingerprint).toBe(fp(b).fingerprint);
    expect(fp(a).fingerprint).toMatch(/^[0-9a-f]{32}$/);
  });

  it('with no in-app frames, messages that differ only in values group, other words do not', () => {
    const pairs: [string, string][] = [
      ['user 1234 not found', 'user 99 not found'],
      ['user 1234567 not found', 'user 12 not found'],
      ['user a1b2c3d4e5 not found', 'user ffeeddccbb not found'],
      [
        'user 0190a8e2-7d3b-7c11-8f3a-1b2c3d4e5f60 not found',
        'user 0190a8e2-0000-7c11-8f3a-1b2c3d4e5f60 not found',
      ],
      ['user someone@example.test not found', 'user other@example.org not found'],
      ['user "Ada Lovelace" not found', "user 'Grace' not found"],
      ['user https://example.test/a?b=1 not found', 'user http://other.test/zzz not found'],
    ];
    for (const [x, y] of pairs) expect(fp(outside(x)).fingerprint).toBe(fp(outside(y)).fingerprint);
    expect(fp(outside('user 12 not found')).fingerprint).toBe(
      fp(outside('user 7 not found')).fingerprint,
    );
    expect(fp(outside('user 12 not found')).fingerprint).not.toBe(
      fp(outside('disk 12 is full')).fingerprint,
    );
  });

  it('a different location or source is a different group', () => {
    const e = err('x', ['load (/srv/app/server/things.ts:1:1)']);
    const here = fp(e).fingerprint;
    expect(fingerprintOf({ ...base, location: 'GET /other', error: e }, ROOT).fingerprint).not.toBe(
      here,
    );
    expect(
      fingerprintOf({ source: 'job', location: base.location, error: e }, ROOT).fingerprint,
    ).not.toBe(here);
  });

  it('skips node_modules, node: and out-of-root frames and keeps no line numbers', () => {
    const e = err('x', [
      'dep (/srv/app/node_modules/pkg/index.js:1:1)',
      'Module._load (node:internal/modules/cjs/loader:1:1)',
      'secret (/Users/someone/project/file.ts:5:5)',
      'sibling (/srv/app-other/x.ts:1:1)',
      'sneaky (/srv/app/../etc/passwd.ts:1:1)',
      'load (/srv/app/server/things.ts:10:5)',
      'async Object.<anonymous> (file:///srv/app/server/other.ts:3:3)',
      '/srv/app/server/bare.ts:7:7',
    ]);
    const r = fp(e);
    expect(r.frames).toEqual([
      'load@server/things.ts',
      '<anonymous>@server/other.ts'.replace('<anonymous>', 'Object.<anonymous>'),
      '<anonymous>@server/bare.ts',
    ]);
    expect(JSON.stringify(r)).not.toContain('/Users/someone');
    expect(JSON.stringify(r)).not.toContain(':10');
  });

  it('keeps five frames and hashes the top three', () => {
    const frames = ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => `${n} (/srv/app/${n}.ts:1:1)`);
    const r = fp(err('x', frames));
    expect(r.frames).toHaveLength(5);
    const deeper = fp(err('x', [...frames.slice(0, 3), 'z (/srv/app/z.ts:1:1)']));
    expect(deeper.fingerprint).toBe(r.fingerprint);
  });

  it('groups on the root cause and keeps the wrapper in error_type', () => {
    const wrapper = new Error('query failed', { cause: root() });
    wrapper.name = 'DbError';
    wrapper.stack = 'DbError: query failed\n    at run (/srv/app/server/db.ts:1:1)';
    const wrapped = fp(wrapper);
    const bare = fp(root());
    expect(wrapped.fingerprint).toBe(bare.fingerprint);
    expect(wrapped.errorType).toBe('DbError>TypeError');
    expect(bare.errorType).toBe('TypeError');
    expect(wrapped.frames).toEqual(bare.frames);
  });

  it('follows a cause chain at most five levels', () => {
    let e: Error = err('deep', ['deep (/srv/app/deep.ts:1:1)']);
    for (let i = 0; i < 7; i += 1) e = new Error(`wrap ${i}`, { cause: e });
    expect(fp(e).frames).not.toContain('deep@deep.ts');
  });

  it('groups an AggregateError on its first error', () => {
    const first = err('one', ['f (/srv/app/f.ts:1:1)'], 'RangeError');
    const agg = new AggregateError([first, new Error('two')], 'many');
    expect(fp(agg).fingerprint).toBe(fp(first).fingerprint);
    expect(fp(agg).errorType).toBe('AggregateError>RangeError');
  });

  it('an explicit key wins; an invalid one is ignored', () => {
    const a = err('a', ['x (/srv/app/x.ts:1:1)']);
    const b = err('b', ['y (/srv/app/y.ts:1:1)'], 'TypeError');
    expect(fp(a, { fingerprint: 'upstream.timeout' }).fingerprint).toBe(
      fp(b, { fingerprint: 'upstream.timeout' }).fingerprint,
    );
    expect(fp(a, { fingerprint: 'upstream.timeout' }).fingerprint).not.toBe(fp(a).fingerprint);
    expect(fp(a, { fingerprint: 'Not Valid!' }).fingerprint).toBe(fp(a).fingerprint);
  });

  it('takes a non-Error value', () => {
    expect(fp('plain string').errorType).toBe('NonError');
    expect(fp(undefined).fingerprint).toMatch(/^[0-9a-f]{32}$/);
    expect(fp({ message: 'x' }).frames).toEqual([]);
  });

  it('never hashes the message when a frame exists, and never returns it', () => {
    const e = err('SECRET-MESSAGE for ada@example.test', ['load (/srv/app/server/things.ts:1:1)']);
    const r = fp(e);
    expect(hashed.join('|')).not.toContain('SECRET');
    expect(hashed.join('|')).not.toContain('<n>');
    expect(JSON.stringify(r)).not.toContain('SECRET');
  });

  it('with no frame the message is hashed only normalised, and still not returned', () => {
    const r = fp(err('token 123456 for ada@example.test', []));
    expect(hashed.join('|')).toContain('msg:token <n> for <email>');
    expect(hashed.join('|')).not.toContain('ada@');
    expect(JSON.stringify(r)).not.toContain('ada');
  });

  it('only uses an identifier-shaped name or code', () => {
    const e = err('x', ['f (/srv/app/f.ts:1:1)'], 'secret value for ada');
    expect(fp(e).errorType).toBe('Error');
    const coded = err('x', ['f (/srv/app/f.ts:1:1)'], 'DatabaseError');
    (coded as { code?: string }).code = '23505';
    expect(fp(coded).errorType).toBe('DatabaseError:23505');
    (coded as { code?: string }).code = 'has spaces and ada@example.test';
    expect(fp(coded).errorType).toBe('DatabaseError');
    (coded as { code?: string }).code = 'ada.smith';
    expect(fp(coded).errorType).toBe('DatabaseError');
  });
});

describe('normaliseMessage', () => {
  it('replaces values with placeholders', () => {
    expect(
      normaliseMessage(
        'row 42 of "orders" at https://x.test/a for a@b.co id 0190a8e2-7d3b-7c11-8f3a-1b2c3d4e5f60 hex deadbeef',
      ),
    ).toBe('row <n> of <str> at <url> for <email> id <uuid> hex <hex>');
  });
});

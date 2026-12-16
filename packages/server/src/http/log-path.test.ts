import { describe, expect, it } from 'vitest';
import { loggablePath } from './log-path.ts';

describe('loggablePath', () => {
  it('hides an invitation token and leaves other paths alone', () => {
    expect(loggablePath('/api/auth/invite/abc_DEF-123')).toBe('/api/auth/invite/[redacted]');
    expect(loggablePath('/api/auth/login')).toBe('/api/auth/login');
    expect(loggablePath('/api/files/0190')).toBe('/api/files/0190');
  });
});

describe('loggablePath with a query', () => {
  const rules = [{ path: /^\/api\/cameras\/[^/]+\/still$/, keys: ['w', 'q'] }];

  it('drops the query when no rule names the path', () => {
    expect(loggablePath('/api/auth/login?next=/x')).toBe('/api/auth/login');
    expect(loggablePath('/api/auth/invite/tok?x=1')).toBe('/api/auth/invite/[redacted]');
    expect(loggablePath('/api/cameras/a/still?session=SECRET')).toBe('/api/cameras/a/still');
  });

  it('keeps only allow-listed keys with short plain values', () => {
    expect(loggablePath('/api/cameras/a/still?w=640&session=SECRET&q=80', rules)).toBe(
      '/api/cameras/a/still?w=640&session=[redacted]&q=80',
    );
    expect(loggablePath('/api/cameras/a/still?w=SECRET-LONG-VALUE', rules)).toBe(
      '/api/cameras/a/still?[redacted]',
    );
  });

  it('sees through encoded names and separators', () => {
    expect(loggablePath('/api/cameras/a/still?%73ession=S', rules)).toBe(
      '/api/cameras/a/still?session=[redacted]',
    );
    expect(loggablePath('/api/cameras/a/still?session%3DSECRET', rules)).toBe(
      '/api/cameras/a/still?session=[redacted]',
    );
    expect(loggablePath('/api/cameras/a/still?%zz', rules)).toBe('/api/cameras/a/still?[redacted]');
  });
});

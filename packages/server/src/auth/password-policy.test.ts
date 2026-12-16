import { describe, expect, it } from 'vitest';
import { COMMON_PASSWORDS } from './common-passwords.ts';
import { AuthError } from './errors.ts';
import { assertPasswordPolicy, checkPasswordPolicy } from './password-policy.ts';
import { effectiveRole, toSessionUser } from './session-user.ts';
import { emailLink, sha256Hex } from './tokens.ts';
import { describeUserAgent } from './user-agent.ts';

const EMAIL = 'sam.jones@example.com';

describe('password policy', () => {
  it('keeps the template rules', () => {
    expect(checkPasswordPolicy('correct horse battery staple', EMAIL)).toBeNull();
    expect(checkPasswordPolicy('x7Kp2mQz9', EMAIL)).toBe('password_too_short');
    expect(checkPasswordPolicy('😀'.repeat(9), EMAIL)).toBe('password_too_short');
    expect(checkPasswordPolicy('a1'.repeat(129), EMAIL)).toBe('password_too_long');
    expect(checkPasswordPolicy('PASSWORD123', EMAIL)).toBe('password_common');
    expect(checkPasswordPolicy('football2026!!', EMAIL)).toBe('password_common');
    expect(checkPasswordPolicy('zzzzzzzzzzzz', EMAIL)).toBe('password_repeated');
    expect(checkPasswordPolicy('xx-sam.jones-xx', EMAIL)).toBe('password_contains_email');
  });

  it('refuses the extra words an app adds, in any case and with a tail', () => {
    const extra = { extraBlocked: ['Acmeapp'] };
    expect(checkPasswordPolicy('acmeapp', EMAIL, extra)).toBe('password_too_short');
    expect(checkPasswordPolicy('ACMEAPP2026!', EMAIL, extra)).toBe('password_common');
    expect(checkPasswordPolicy('ACMEAPP2026!', EMAIL)).toBeNull();
    expect(checkPasswordPolicy('quiet-harbour-lamp', EMAIL, { extraBlocked: [''] })).toBeNull();
  });

  it('throws the error the app builds, with the field', () => {
    expect(() => assertPasswordPolicy('short', EMAIL, 'password')).toThrow(AuthError);
    const made: unknown[] = [];
    expect(() =>
      assertPasswordPolicy('short', EMAIL, 'password', {
        createError: (...args) => {
          made.push(args);
          return new Error('mine');
        },
      }),
    ).toThrow('mine');
    expect(made).toEqual([
      ['invalid', 'password_too_short', 'Use at least 10 characters.', 'password'],
    ]);
  });

  it('the bundled list is trimmed, lower-case and without duplicates', () => {
    expect(COMMON_PASSWORDS.every((w) => w === w.trim().toLowerCase() && w !== '')).toBe(true);
    expect(new Set(COMMON_PASSWORDS).size).toBe(COMMON_PASSWORDS.length);
    expect(COMMON_PASSWORDS.length).toBeGreaterThan(800);
  });
});

describe('small pieces', () => {
  it('a stored acting role only counts when it is below the real one', () => {
    expect(effectiveRole('admin', 'viewer')).toBe('viewer');
    expect(effectiveRole('editor', 'admin')).toBe('editor');
    expect(effectiveRole('editor', 'nonsense')).toBe('editor');
    expect(
      toSessionUser({ id: 'u', name: 'U', email: 'u@x.test', role: 'admin' }, 'editor'),
    ).toMatchObject({
      role: 'editor',
      realRole: 'admin',
      actingRole: 'editor',
    });
  });

  it('email links carry the token in the fragment, and tokens are hashed', () => {
    expect(emailLink('http://x.test/', 'reset-password', 'a b')).toBe(
      'http://x.test/reset-password#token=a%20b',
    );
    expect(sha256Hex('a')).toHaveLength(64);
  });

  it('describes a browser and a system', () => {
    expect(
      describeUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0 Safari/537.36',
      ),
    ).toBe('Chrome on macOS');
    expect(describeUserAgent(undefined)).toBe('Unknown device');
  });
});

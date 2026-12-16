import { COMMON_PASSWORDS } from './common-passwords.ts';
import { type CreateAuthError, defaultCreateError } from './errors.ts';

/* The one password policy: every place a password is set (accepting an invite, resetting,
   changing) goes through `assertPasswordPolicy`. OWASP ASVS V2.1: a minimum length, a generous
   maximum (long passphrases are welcome; the cap only stops a hashing denial of service), no
   composition rules, and a refusal of the passwords everyone tries first.

   - at least 10 and at most 256 characters (code points, so an emoji counts once);
   - not one of the common passwords (`common-passwords.ts` and the app's `extraBlocked`),
     compared lower-case, and also not one of them followed only by digits or punctuation
     ("password2026!");
   - not one repeated character;
   - does not contain the whole email address or its local part (3+ characters), in any case.
   It is checked on the server whatever the page's strength meter says: the meter informs, this
   decides. Sign-in does not use it (an old password must still work). */
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 256;
const MIN_LOCAL_PART = 3;

export interface PasswordPolicyOptions {
  /** Words refused too (the app's own name), on top of the bundled list. */
  extraBlocked?: readonly string[];
}

const BUNDLED: ReadonlySet<string> = new Set(COMMON_PASSWORDS);

export type PasswordProblem =
  | 'password_too_short'
  | 'password_too_long'
  | 'password_common'
  | 'password_repeated'
  | 'password_contains_email';

export const PASSWORD_MESSAGES: Readonly<Record<PasswordProblem, string>> = {
  password_too_short: `Use at least ${PASSWORD_MIN} characters.`,
  password_too_long: `Use at most ${PASSWORD_MAX} characters.`,
  password_common: 'That password is too common. Choose something harder to guess.',
  password_repeated: 'That password is one character repeated. Choose something harder to guess.',
  password_contains_email: 'The password must not contain your email address.',
};

/** What is wrong with a password, or null when it is acceptable. */
export function checkPasswordPolicy(
  password: string,
  email: string,
  opts: PasswordPolicyOptions = {},
): PasswordProblem | null {
  const length = [...password].length;
  if (length < PASSWORD_MIN) return 'password_too_short';
  if (length > PASSWORD_MAX) return 'password_too_long';
  const lower = password.toLowerCase();
  if (new Set(lower).size === 1) return 'password_repeated';
  const stripped = lower.replace(/[\d\s!@#$%^&*()_+=.,?-]+$/u, '');
  const extra = new Set(
    (opts.extraBlocked ?? []).map((w) => w.trim().toLowerCase()).filter((w) => w !== ''),
  );
  if (BUNDLED.has(lower) || BUNDLED.has(stripped) || extra.has(lower) || extra.has(stripped)) {
    return 'password_common';
  }
  const address = email.trim().toLowerCase();
  const local = address.split('@')[0] ?? '';
  if (
    (address !== '' && lower.includes(address)) ||
    (local.length >= MIN_LOCAL_PART && lower.includes(local))
  ) {
    return 'password_contains_email';
  }
  return null;
}

/** Throws a 400 (code from `PasswordProblem`, `field` for the form) when the password is not
    acceptable. */
export function assertPasswordPolicy(
  password: string,
  email: string,
  field: string,
  opts: PasswordPolicyOptions & { createError?: CreateAuthError } = {},
): void {
  const problem = checkPasswordPolicy(password, email, opts);
  if (problem) {
    throw (opts.createError ?? defaultCreateError)(
      'invalid',
      problem,
      PASSWORD_MESSAGES[problem],
      field,
    );
  }
}

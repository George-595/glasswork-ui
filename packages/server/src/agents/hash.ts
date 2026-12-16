import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/* Hashing and random tokens, shared by the store and the sign-in. */

export const sha256Hex = (v: string): string => createHash('sha256').update(v).digest('hex');
export const sha256Base64url = (v: string): string =>
  createHash('sha256').update(v).digest('base64url');
/** `n` random bytes as base64url. */
export const randomToken = (n = 32): string => randomBytes(n).toString('base64url');

/** Equal text, in constant time for a given length (a different length is a plain no). */
export function constantTimeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

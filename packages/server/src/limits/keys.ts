import { createHash } from 'node:crypto';

/* A limit's bucket is `<name>.<sha-256 of the key, first 40 hex>`: the name is a constant the app
   chose ("login.email"), the key is whatever identifies the caller (an email, an address). The key
   is never stored or logged raw, so a table dump or a log line holds no email or address. */
const NAME = /^[A-Za-z0-9_:.-]{1,59}$/;
const HASH_CHARS = 40;

export function bucketOf(name: string, key: string): string {
  if (!NAME.test(name)) {
    throw new Error(`rate limit name "${name}" must be 1 to 59 of letters, digits, _ : . -`);
  }
  return `${name}.${createHash('sha256').update(key).digest('hex').slice(0, HASH_CHARS)}`;
}

/** No window is longer than this: what `sweep` keeps. */
export const LONGEST_WINDOW_MS = 24 * 60 * 60 * 1000;

import type { Rng } from './rng.ts';

/* The fake data's short ids: "<prefix>_<6 characters>", the same for the same rng. Records the
   server creates get a UUIDv7 (`newId`, @glassyard/server/ids) instead. */
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const SUFFIX_LENGTH = 6;

export function createId(prefix: string, rng: Rng): string {
  let suffix = '';
  for (let i = 0; i < SUFFIX_LENGTH; i++) suffix += ALPHABET[rng.int(0, ALPHABET.length - 1)];
  return `${prefix}_${suffix}`;
}

export function slugify(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

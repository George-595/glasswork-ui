import { createHash } from 'node:crypto';
import { safeCode } from '../safe-code.ts';
import { type CapturedError, FINGERPRINT_VERSION } from './types.ts';

/* The grouping recipe, version 1 (SPEC section 3.F). First match wins:

   1. an explicit key from code;
   2. the ROOT CAUSE: follow `cause` up to 5 levels, an AggregateError to its first error. Group on
      that; the wrapper's type is kept for display (`Wrapper>Root`) but is not in the hash;
   3. its in-app frames (under the app root, not node_modules, not node:), without line and column
      so a redeploy does not split a group. The top 3 are hashed, the top 5 returned;
   4. no in-app frame: the error type plus the NORMALISED message, hashed and then forgotten.

   The message is never in the result and is never hashed when a frame exists. A change to this
   recipe bumps FINGERPRINT_VERSION; old groups are never merged into new ones. */

const EXPLICIT = /^[a-z0-9_.:-]{1,64}$/;
const TYPE_NAME = /^[A-Za-z_$][A-Za-z0-9_$.:-]{0,59}$/;
const FN_NAME = /^[A-Za-z0-9_$.<>[\] -]{1,80}$/;
const MAX_CAUSE_DEPTH = 5;
const HASHED_FRAMES = 3;
const KEPT_FRAMES = 5;

/** Digits, hex runs of 6 or more (with a letter in them), UUIDs, emails, URLs and quoted strings become placeholders, so
    two messages that differ only in a value are the same message. */
export function normaliseMessage(message: string): string {
  return message
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '<str>')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)"']+/gi, '<url>')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\b(?=[0-9a-f]*[a-f])[0-9a-f]{6,}\b/gi, '<hex>')
    .replace(/\d+/g, '<n>')
    .slice(0, 500);
}

/** A name or code is used only when it is identifier-shaped: a custom `name` can carry text. */
function typeOf(err: unknown, withCode: boolean): string {
  if (!(err instanceof Error)) return 'NonError';
  const name = TYPE_NAME.test(err.name) ? err.name : 'Error';
  const code = withCode ? safeCode((err as { code?: unknown }).code) : undefined;
  return code !== undefined ? `${name}:${code}` : name;
}

function rootOf(err: unknown): unknown {
  let cur = err;
  for (let i = 0; i < MAX_CAUSE_DEPTH && cur instanceof Error; i += 1) {
    const first = cur instanceof AggregateError ? cur.errors[0] : undefined;
    const next = first instanceof Error ? first : cur.cause;
    if (!(next instanceof Error)) break;
    cur = next;
  }
  return cur;
}

const slashed = (p: string): string => p.replaceAll('\\', '/');

/** The in-app frames of a stack, as `function@relative/file.ts`. Nothing outside `root`. */
function inAppFrames(stack: string | undefined, root: string): string[] {
  if (!stack) return [];
  const base = `${slashed(root).replace(/\/+$/, '')}/`;
  const out: string[] = [];
  for (const line of stack.split('\n')) {
    const m = /^\s*at (?:async )?(?:(.*?) \()?(.+?):\d+:\d+\)?\s*$/.exec(line);
    if (!m) continue;
    let file = slashed(m[2] ?? '');
    if (file.startsWith('node:') || file.includes('(')) continue;
    if (file.startsWith('file://')) file = decodeURIComponent(file.slice('file://'.length));
    if (!file.startsWith(base) || file.includes('node_modules')) continue;
    const rel = file.slice(base.length);
    if (rel === '' || rel.startsWith('/') || rel.split('/').includes('..')) continue;
    const fn = m[1] !== undefined && FN_NAME.test(m[1]) ? m[1] : '<anonymous>';
    out.push(`${fn}@${rel.slice(0, 160)}`);
    if (out.length === KEPT_FRAMES) break;
  }
  return out;
}

export function fingerprintOf(
  e: Pick<CapturedError, 'source' | 'location' | 'error' | 'fingerprint'>,
  root: string = process.cwd(),
): { fingerprint: string; errorType: string; frames: string[] } {
  const rootErr = rootOf(e.error);
  const rootType = typeOf(rootErr, true);
  const wrapped = rootErr !== e.error && e.error instanceof Error;
  const errorType = (wrapped ? `${typeOf(e.error, false)}>${rootType}` : rootType).slice(0, 120);
  const frames = rootErr instanceof Error ? inAppFrames(rootErr.stack, root) : [];
  const location = String(e.location).slice(0, 160);

  let basis: string;
  let typeInHash = rootType;
  if (typeof e.fingerprint === 'string' && EXPLICIT.test(e.fingerprint)) {
    // A known family ("upstream timeout") groups whatever type it throws.
    basis = `key:${e.fingerprint}`;
    typeInHash = '-';
  } else if (frames.length > 0) {
    basis = frames.slice(0, HASHED_FRAMES).join('\n');
  } else {
    const message =
      rootErr instanceof Error ? rootErr.message : typeof rootErr === 'string' ? rootErr : '';
    basis = `msg:${normaliseMessage(message)}`;
  }

  const fingerprint = createHash('sha256')
    .update(`v${FINGERPRINT_VERSION}|${e.source}|${location}|${typeInHash}|${basis}`)
    .digest('hex')
    .slice(0, 32);
  return { fingerprint, errorType, frames };
}

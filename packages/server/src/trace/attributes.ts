/* The only keys a span may carry, and the shape of a span name. Anything else is dropped and
   counted in `app.dropped_attributes`: the privacy rule is code, not a convention. */
import type { Attributes, AttrValue } from './types.ts';

export const ATTRIBUTE_KEYS = [
  // HTTP (stable semconv; url.path, url.query, url.full deliberately absent)
  'http.request.method',
  'http.route',
  'http.response.status_code',
  'url.scheme',
  'server.address',
  'server.port',
  'error.type',
  // database (stable)
  'db.system.name',
  'db.operation.name',
  'db.collection.name',
  'db.query.summary',
  'db.response.status_code',
  // model calls and MCP (development semconv)
  'gen_ai.operation.name',
  'gen_ai.provider.name',
  'gen_ai.request.model',
  'gen_ai.response.model',
  'gen_ai.usage.input_tokens',
  'gen_ai.usage.output_tokens',
  'gen_ai.tool.name',
  'mcp.method.name',
  'mcp.protocol.version',
  // ours
  'app.request_id',
  'app.role',
  'app.actor',
  'app.action.name',
  'app.action.effect',
  'app.action.outcome',
  'app.job.kind',
  'app.job.attempt',
  'app.job.outcome',
  'app.error.fingerprint',
  'app.dropped_attributes',
] as const;

/** A first word (an HTTP method, `job`, `action`, `tools/call`, an SQL keyword, `chat`,
    `transaction`), optionally a space and a target of safe characters. No spaces in the target,
    no `@`, no quotes. */
export const SPAN_NAME = /^[A-Za-z][A-Za-z_/]{0,29}( [A-Za-z0-9_.:/*{}-]{1,160})?$/;

const EXTRA_KEY = /^app\.[a-z0-9_.]{1,60}$/;
const MAX_STRING = 256;
const DROPPED = 'app.dropped_attributes';
const LISTED: ReadonlySet<string> = new Set(ATTRIBUTE_KEYS);

/** Throws unless every extra key is under `app.` and well formed. */
export function assertExtraAttributes(extra: readonly string[]): void {
  for (const key of extra) {
    if (typeof key !== 'string' || !EXTRA_KEY.test(key)) {
      throw new Error(`extra span attribute "${String(key).slice(0, 80)}" must match ${EXTRA_KEY}`);
    }
  }
}

/** Cleans one attribute set and says how many entries it dropped (not counting the tracer-owned
    `app.dropped_attributes` key, which an input cannot set). */
export function cleanAttributesDetailed(
  input: unknown,
  extra: readonly string[] = [],
): { attributes: Record<string, AttrValue>; dropped: number } {
  const attributes: Record<string, AttrValue> = {};
  let dropped = 0;
  if (input === null || typeof input !== 'object') return { attributes, dropped };
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (key === DROPPED) continue;
    if (!LISTED.has(key) && !extra.includes(key)) {
      dropped += 1;
      continue;
    }
    if (typeof value === 'string') {
      attributes[key] = value.length > MAX_STRING ? value.slice(0, MAX_STRING) : value;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      attributes[key] = value;
    } else if (typeof value === 'boolean') {
      attributes[key] = value;
    } else {
      dropped += 1;
    }
  }
  return { attributes, dropped };
}

/** Keeps listed keys with `string | number | boolean` values, cuts strings at 256 characters and
    counts the rest into `app.dropped_attributes`. */
export function cleanAttributes(input: unknown, extra: readonly string[] = []): Attributes {
  const { attributes, dropped } = cleanAttributesDetailed(input, extra);
  if (dropped > 0) attributes[DROPPED] = dropped;
  return attributes;
}

/** The name if it matches SPAN_NAME, else its first word if that matches, else `span`; `dropped`
    says something was cut (the tracer adds 1 to `app.dropped_attributes`). */
export function cleanSpanName(name: unknown): { name: string; dropped: boolean } {
  if (typeof name === 'string') {
    if (SPAN_NAME.test(name)) return { name, dropped: false };
    const first = name.split(/\s/, 1)[0] ?? '';
    if (SPAN_NAME.test(first)) return { name: first, dropped: true };
  }
  return { name: 'span', dropped: true };
}

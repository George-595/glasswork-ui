/* A small JSON Schema: the subset an action's input needs, written once and used twice. The
   model is sent it as the tool's input schema (both providers accept plain JSON Schema), and
   `validate` checks what comes back, from the model or from a page, before an action runs.
   `Infer<S>` gives the action's `run` the matching TypeScript type, so the schema, the check
   and the type cannot drift apart.

   Supported: string (enum, minLength, maxLength, pattern, format "date" or "date-time"), integer
   and number (minimum, maximum, enum), boolean (const), null, array (items, minItems, maxItems),
   object (properties, required, additionalProperties: false), and two composition forms: `anyOf`
   (a small union such as `string | null`) and an object-level `oneOf` (exactly one of a set of
   optional fields). An object with no `properties` accepts any object (a nested spec checked by
   its own schema later). Nothing else: no $ref or defaults, which providers handle unevenly, so
   an input schema keeps clear of `anyOf` and `oneOf` (outputs may use them, docs/CONTRACT.md).
   Unknown keys are refused when additionalProperties is false; otherwise they are dropped, so
   `value` holds only what the schema names. */

import { checkFile, type FileValue, isFileSchema } from './files.ts';

export * from './files.ts';

export type StringSchema = {
  readonly type: 'string';
  readonly description?: string;
  /** A file input (`fileInput` in files.ts): base64 text that `validate` turns into a `FileValue`. */
  readonly contentEncoding?: 'base64';
  readonly contentMediaType?: string;
  readonly maxBytes?: number;
  readonly enum?: readonly string[];
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
  /** 'date' = YYYY-MM-DD. 'date-time' = an ISO-8601 instant that ends in Z (UTC only, narrower
      than RFC 3339: no offsets); make it with `dateTime()`, which also sets the `pattern`. */
  readonly format?: 'date' | 'date-time';
};
export type NumberSchema = {
  readonly type: 'integer' | 'number';
  readonly description?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly enum?: readonly number[];
};
export type BooleanSchema = {
  readonly type: 'boolean';
  readonly description?: string;
  readonly const?: boolean;
};
export type NullSchema = { readonly type: 'null'; readonly description?: string };
export type ArraySchema = {
  readonly type: 'array';
  readonly description?: string;
  readonly items: Schema;
  readonly minItems?: number;
  readonly maxItems?: number;
};
export type ObjectSchema = {
  readonly type: 'object';
  readonly description?: string;
  readonly properties?: { readonly [key: string]: Schema };
  readonly required?: readonly string[];
  readonly additionalProperties?: false;
  /** Exactly one of these branches must accept the object: for mutually exclusive optional
      fields. The branches only constrain which keys are present; `Infer` is the object's own. */
  readonly oneOf?: readonly ObjectSchema[];
};
/** A small union such as `string | null`. */
export type AnyOfSchema = { readonly anyOf: readonly Schema[]; readonly description?: string };
export type Schema =
  | StringSchema
  | NumberSchema
  | BooleanSchema
  | NullSchema
  | ArraySchema
  | ObjectSchema
  | AnyOfSchema;

/** The `pattern` every `format: 'date-time'` schema carries, so a plain JSON Schema reader (which
    treats `date-time` as RFC 3339 and accepts offsets) refuses what `validate` refuses. */
export const DATE_TIME_PATTERN = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,9})?Z$';

export type DateTimeSchema = {
  readonly type: 'string';
  readonly description?: string;
  readonly format: 'date-time';
  readonly pattern: typeof DATE_TIME_PATTERN;
};

/** An ISO-8601 instant ending in Z, with the pattern that says so. */
export function dateTime(options: { description?: string } = {}): DateTimeSchema {
  return {
    type: 'string',
    ...(options.description === undefined ? {} : { description: options.description }),
    format: 'date-time',
    pattern: DATE_TIME_PATTERN,
  };
}

type Simplify<T> = { [K in keyof T]: T[K] } & {};
type InferObject<S extends ObjectSchema> = S['properties'] extends {
  readonly [key: string]: Schema;
}
  ? Simplify<
      {
        -readonly [K in keyof S['properties'] & ReqKeys<S>]: Infer<S['properties'][K]>;
      } & {
        -readonly [K in Exclude<keyof S['properties'], ReqKeys<S>>]?: Infer<S['properties'][K]>;
      }
    >
  : Record<string, unknown>;
type ReqKeys<S extends ObjectSchema> = S['required'] extends readonly (infer R)[]
  ? R & string
  : never;

/** The TypeScript type a value that passed `validate(schema, …)` has. */
export type Infer<S> = S extends AnyOfSchema
  ? readonly Schema[] extends S['anyOf']
    ? unknown // the wide `Schema` type itself: stop here, or the union would recurse without end
    : Infer<S['anyOf'][number]>
  : S extends NullSchema
    ? null
    : S extends { readonly contentEncoding: 'base64' }
      ? FileValue
      : S extends { readonly type: 'string'; readonly enum: readonly (infer E)[] }
        ? E
        : S extends StringSchema
          ? string
          : S extends { readonly type: 'integer' | 'number'; readonly enum: readonly (infer E)[] }
            ? E
            : S extends { readonly type: 'boolean'; readonly const: infer C extends boolean }
              ? C
              : S extends BooleanSchema
                ? boolean
                : S extends NumberSchema
                  ? number
                  : S extends { readonly type: 'array'; readonly items: infer I }
                    ? Infer<I>[]
                    : S extends ObjectSchema
                      ? InferObject<S>
                      : never;

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = new RegExp(DATE_TIME_PATTERN);

/** A day must round-trip too: `Date.parse` rolls 31 February over into March. */
function isRealDay(v: string): boolean {
  if (!DATE.test(v)) return false;
  const t = Date.parse(v);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

/* An instant must round-trip: the pattern says it looks right, and `toISOString()` of the parsed
   value says it is real, so 31 February and 24:00 are refused. Digits past milliseconds are
   allowed (the pattern takes up to nine) and ignored. */
function isRealInstant(v: string): boolean {
  if (!DATE_TIME.test(v)) return false;
  const t = Date.parse(v);
  if (Number.isNaN(t)) return false;
  const [head = '', frac = ''] = v.slice(0, -1).split('.');
  return new Date(t).toISOString() === `${head}.${frac.slice(0, 3).padEnd(3, '0')}Z`;
}

/** True when `null` is a value of the schema (`type: 'null'`, or an `anyOf` with one). */
function acceptsNull(s: Schema): boolean {
  if ('anyOf' in s) return s.anyOf.some(acceptsNull);
  return s.type === 'null';
}

/** The `type` of a schema, or undefined for an `anyOf` (which has none of its own). */
export function schemaType(s: Schema): Exclude<Schema, AnyOfSchema>['type'] | undefined {
  return 'anyOf' in s ? undefined : s.type;
}

/* Checks `value` against `schema`. The error names the first wrong field by its path
   ("filters.status[1]: must be one of paid, pending"), short enough to hand back to a model
   so it can correct its call. */
export function validate<S extends Schema>(schema: S, value: unknown): Validation<Infer<S>> {
  const out = check(schema, value, '');
  return 'error' in out
    ? { ok: false, error: out.error }
    : { ok: true, value: out.value as Infer<S> };
}

function check(s: Schema, v: unknown, path: string): { value: unknown } | { error: string } {
  const at = path === '' ? 'input' : path;
  const fail = (msg: string) => ({ error: `${at}: ${msg}` });
  if ('anyOf' in s) {
    for (const option of s.anyOf) {
      const r = check(option, v, path);
      if (!('error' in r)) return r;
    }
    return fail('must match one of the allowed forms');
  }
  switch (s.type) {
    case 'string': {
      if (isFileSchema(s)) return checkFile(s, v, at);
      if (typeof v !== 'string') return fail('must be a string');
      if (s.enum && !s.enum.includes(v)) return fail(`must be one of ${s.enum.join(', ')}`);
      if (s.minLength !== undefined && [...v].length < s.minLength)
        return fail(
          s.minLength === 1 ? 'must not be empty' : `must be at least ${s.minLength} characters`,
        );
      if (s.maxLength !== undefined && [...v].length > s.maxLength)
        return fail(`must be at most ${s.maxLength} characters`);
      if (s.pattern !== undefined && !new RegExp(s.pattern).test(v))
        return fail('is not in the expected form');
      if (s.format === 'date' && !isRealDay(v)) return fail('must be a date, YYYY-MM-DD');
      if (s.format === 'date-time' && !isRealInstant(v))
        return fail('must be a time, YYYY-MM-DDThh:mm:ssZ');
      return { value: v };
    }
    case 'integer':
    case 'number': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return fail('must be a number');
      if (s.type === 'integer' && !Number.isInteger(v)) return fail('must be a whole number');
      if (s.enum && !s.enum.includes(v)) return fail(`must be one of ${s.enum.join(', ')}`);
      if (s.minimum !== undefined && v < s.minimum) return fail(`must be at least ${s.minimum}`);
      if (s.maximum !== undefined && v > s.maximum) return fail(`must be at most ${s.maximum}`);
      return { value: v };
    }
    case 'boolean':
      if (typeof v !== 'boolean') return fail('must be true or false');
      return s.const !== undefined && v !== s.const ? fail(`must be ${s.const}`) : { value: v };
    case 'null':
      return v === null ? { value: null } : fail('must be null');
    case 'array': {
      if (!Array.isArray(v)) return fail('must be a list');
      if (s.minItems !== undefined && v.length < s.minItems)
        return fail(`must have at least ${s.minItems} item${s.minItems === 1 ? '' : 's'}`);
      if (s.maxItems !== undefined && v.length > s.maxItems)
        return fail(`must have at most ${s.maxItems} items`);
      const items: unknown[] = [];
      for (const [i, item] of v.entries()) {
        const r = check(s.items, item, `${path}[${i}]`);
        if ('error' in r) return r;
        items.push(r.value);
      }
      return { value: items };
    }
    case 'object': {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) return fail('must be an object');
      const record = v as Record<string, unknown>;
      if (!s.properties) return { value: record };
      const out: Record<string, unknown> = {};
      const required = new Set(s.required);
      for (const key of required) {
        const prop = Object.hasOwn(s.properties, key) ? s.properties[key] : undefined;
        if (
          record[key] === undefined ||
          (record[key] === null && !(prop !== undefined && acceptsNull(prop)))
        )
          return { error: `${path === '' ? key : `${path}.${key}`}: is required` };
      }
      for (const [key, item] of Object.entries(record)) {
        // own keys only: "__proto__" or "constructor" in the input is an unknown field, never a schema
        const prop = Object.hasOwn(s.properties, key) ? s.properties[key] : undefined;
        const sub = path === '' ? key : `${path}.${key}`;
        if (!prop) {
          if (s.additionalProperties === false) return { error: `${sub}: is not a known field` };
          continue;
        }
        // a model often sends null for "not given"; an optional field that does not accept null
        // treats it as absent, one that does keeps it as a value
        if (item === null && !required.has(key) && !acceptsNull(prop)) continue;
        const r = check(prop, item, sub);
        if ('error' in r) return r;
        out[key] = r.value;
      }
      if (s.oneOf !== undefined) {
        const passes = s.oneOf.filter((branch) => !('error' in check(branch, v, path))).length;
        if (passes !== 1) return fail('must match exactly one of the allowed forms');
      }
      return { value: out };
    }
  }
}

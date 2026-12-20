import type { Schema, StringSchema } from './schema.ts';

/* File inputs for actions (docs/ASSISTANT-AND-FILES.md, section B).

   `fileInput({ maxBytes, types })` is a JSON Schema string, `contentEncoding: base64`, so an MCP
   client or a model sends bytes as text. `validate` turns it into a `FileValue` before `run`:

   1. a string longer than the base64 form of `maxBytes` is refused before it is decoded, so a
      hostile body cannot make a large allocation;
   2. it is decoded strictly: no whitespace, no data-URL prefix, canonical padding;
   3. the type is sniffed from the bytes and refused unless it is one of `types`, whatever the
      caller claimed. A type the package cannot sniff throws when the action is defined, so a
      claim is never trusted;
   4. `run` gets `{ bytes, type, size }`.

   A page's raw request body (`http: { body: 'raw' }`) goes through the same sniff with
   `fileValueOf`, so both doors hand `run` one kind of value. A value built there is remembered
   in `made`, and only such a value passes `validate` as it is: JSON can never produce one. */

export interface FileValue {
  bytes: Uint8Array;
  /** The sniffed media type, one of the input's `types`. */
  type: string;
  size: number;
}

/** The most a file input may hold: bigger files need a streaming design. */
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
/** Room for the JSON around a base64 file. */
export const FILE_ENVELOPE_BYTES = 64 * 1024;

export type FileSchema = {
  readonly type: 'string';
  readonly description?: string;
  readonly contentEncoding: 'base64';
  /** The allowed media types, comma separated. */
  readonly contentMediaType: string;
  readonly maxBytes: number;
};

const bytesAt = (b: Uint8Array, at: number, text: string): boolean =>
  b.length >= at + text.length && [...text].every((c, i) => b[at + i] === c.charCodeAt(0));

/* The first bytes of each type. WebP needs "RIFF" at 0 and "WEBP" at 8. */
const SNIFFERS: Record<string, (b: Uint8Array) => boolean> = {
  'image/png': (b) =>
    b.length >= 8 &&
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, i) => b[i] === byte),
  'image/jpeg': (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': (b) => bytesAt(b, 0, 'RIFF') && bytesAt(b, 8, 'WEBP'),
  'image/gif': (b) => bytesAt(b, 0, 'GIF87a') || bytesAt(b, 0, 'GIF89a'),
  'application/pdf': (b) => bytesAt(b, 0, '%PDF-'),
};

/** The types `fileInput` can verify. */
export const SNIFFABLE_TYPES: readonly string[] = Object.keys(SNIFFERS);

const NAMES: Record<string, string> = {
  'image/png': 'PNG',
  'image/jpeg': 'JPEG',
  'image/webp': 'WebP',
  'image/gif': 'GIF',
  'application/pdf': 'PDF',
};

/** The type the first bytes say, or null. Never trusts a header or a filename. */
export function sniffFileType(head: Uint8Array): string | null {
  for (const [type, is] of Object.entries(SNIFFERS)) if (is(head)) return type;
  return null;
}

/** The length of `maxBytes` as base64. */
export const base64Length = (maxBytes: number): number => Math.ceil(maxBytes / 3) * 4;
/** The largest JSON body that can carry a file of `maxBytes`: its base64 form plus room for the
    rest of the input. */
export const fileJsonBodyLimit = (maxBytes: number): number =>
  base64Length(maxBytes) + FILE_ENVELOPE_BYTES;

export function fileInput(options: {
  maxBytes: number;
  types: readonly string[];
  description?: string;
}): FileSchema {
  const { maxBytes, types } = options;
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_FILE_BYTES) {
    throw new Error(`fileInput: maxBytes must be a whole number from 1 to ${MAX_FILE_BYTES}`);
  }
  if (types.length === 0) throw new Error('fileInput: name at least one type');
  for (const t of types) {
    if (!SNIFFERS[t]) {
      throw new Error(
        `fileInput: cannot verify "${t}" from its bytes (known: ${SNIFFABLE_TYPES.join(', ')})`,
      );
    }
  }
  return {
    type: 'string',
    ...(options.description === undefined ? {} : { description: options.description }),
    contentEncoding: 'base64',
    contentMediaType: [...new Set(types)].join(', '),
    maxBytes,
  };
}

export function isFileSchema(s: Schema | StringSchema): s is FileSchema {
  return (
    !('anyOf' in s) &&
    s.type === 'string' &&
    (s as Partial<FileSchema>).contentEncoding === 'base64' &&
    typeof (s as Partial<FileSchema>).maxBytes === 'number'
  );
}

export const fileTypesOf = (s: FileSchema): string[] =>
  s.contentMediaType.split(',').map((t) => t.trim());

/** The file fields of an object schema's top level, by name. */
export function fileFieldsOf(input: {
  properties?: { readonly [key: string]: Schema };
}): [string, FileSchema][] {
  return Object.entries(input.properties ?? {}).filter((e): e is [string, FileSchema] =>
    isFileSchema(e[1]),
  );
}

const made = new WeakSet<object>();

export type FileProblem = {
  kind: 'empty' | 'too_large' | 'type';
  message: string;
};

function typeList(types: readonly string[]): string {
  const names = types.map((t) => NAMES[t] ?? t);
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

/** Checks bytes against a file input and returns the value `run` gets. `claim` is a media type
    the sender declared (a Content-Type): the sniffed type must be it. */
export function fileValueOf(
  schema: FileSchema,
  bytes: Uint8Array,
  claim?: string,
): { ok: true; value: FileValue } | ({ ok: false } & FileProblem) {
  if (bytes.length === 0) return { ok: false, kind: 'empty', message: 'The upload was empty.' };
  if (bytes.length > schema.maxBytes) {
    return {
      ok: false,
      kind: 'too_large',
      message: `The file is larger than ${Math.round((schema.maxBytes / (1024 * 1024)) * 10) / 10} MB.`,
    };
  }
  const allowed = fileTypesOf(schema);
  const sniffed = sniffFileType(bytes);
  if (
    sniffed === null ||
    !allowed.includes(sniffed) ||
    (claim !== undefined && sniffed !== claim)
  ) {
    return { ok: false, kind: 'type', message: `Upload a ${typeList(allowed)} file.` };
  }
  const value: FileValue = { bytes, type: sniffed, size: bytes.length };
  made.add(value);
  return { ok: true, value };
}

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** `validate`'s check of a file field: a base64 string, or a value `fileValueOf` made. */
export function checkFile(
  schema: FileSchema,
  v: unknown,
  at: string,
): { value: FileValue } | { error: string } {
  const fail = (msg: string) => ({ error: `${at}: ${msg}` });
  if (typeof v === 'object' && v !== null && made.has(v)) {
    const file = v as FileValue;
    return file.size <= schema.maxBytes && fileTypesOf(schema).includes(file.type)
      ? { value: file }
      : fail(`must be a ${typeList(fileTypesOf(schema))} file`);
  }
  if (typeof v !== 'string') return fail('must be the file as a base64 string');
  if (v.length > base64Length(schema.maxBytes)) {
    return fail(`must be at most ${schema.maxBytes} bytes`);
  }
  if (v === '') return fail('must not be empty');
  if (!BASE64.test(v)) return fail('must be plain base64 (no spaces, no data: prefix)');
  const bytes = Buffer.from(v, 'base64');
  // canonical form only: the stray bits of a last character are not a second spelling
  if (bytes.toString('base64') !== v)
    return fail('must be plain base64 (no spaces, no data: prefix)');
  const r = fileValueOf(schema, new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length));
  return r.ok ? { value: r.value } : fail(r.message.replace(/^The /, 'the ').replace(/\.$/, ''));
}

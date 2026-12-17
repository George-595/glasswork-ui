import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';

/* A file an action returns, and how HTTP sends it (moved from the template's routes/files.ts).

   Headers (OWASP ASVS V12.5, V14.4):
   - Content-Type is the stored type for an image on the allowlist and application/octet-stream
     for anything else, with `nosniff`;
   - Content-Disposition: inline only for the image allowlist, attachment (a safe, percent-encoded
     name) for anything else, so an uploaded HTML or SVG is downloaded, never run;
   - Content-Security-Policy: default-src 'none'; sandbox, Cross-Origin-Resource-Policy: same-origin;
   - Cache-Control: private, max-age=3600, Vary: Cookie, and ETag = the SHA-256, with 304 on a
     matching If-None-Match (checked before the bytes are opened). */

export const FILE_RESULT = Symbol.for('@apps/server/file-result');

/** Media types shown inline (HTTP) and sent as `image` content (MCP). SVG is never one. */
export const INLINE_IMAGE_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export interface FileResultInit {
  /** Opens the bytes; called only when they are needed. */
  open: () => Promise<AsyncIterable<Uint8Array>>;
  /** The name a download is saved as. */
  name: string;
  type: string;
  size: number;
  /** Lower-case hex SHA-256 of the bytes, the ETag. */
  sha256: string;
}
export interface FileResult extends FileResultInit {
  readonly [FILE_RESULT]: true;
  /** What a model or a JSON reply sees: never the bytes. */
  toJSON(): { name: string; type: string; size: number };
}

export function fileResult(init: FileResultInit): FileResult {
  if (!Number.isSafeInteger(init.size) || init.size < 0) throw new Error('fileResult: bad size');
  if (!/^[0-9a-f]{64}$/.test(init.sha256)) throw new Error('fileResult: sha256 must be hex');
  return {
    ...init,
    [FILE_RESULT]: true,
    toJSON: () => ({ name: init.name, type: init.type, size: init.size }),
  };
}

export function isFileResult(v: unknown): v is FileResult {
  return (
    typeof v === 'object' && v !== null && (v as Record<symbol, unknown>)[FILE_RESULT] === true
  );
}

/* A header-safe download name: no path separators, quotes or control characters. `ascii` also
   drops everything outside printable ASCII (the plain `filename=` parameter must be Latin-1 at
   most; the full name travels percent-encoded in `filename*`). */
function downloadName(name: string, ascii = false): string {
  const cleaned = Array.from(name.slice(0, 120), (ch) => {
    const code = ch.charCodeAt(0);
    const bad = code < 0x20 || code === 0x7f || ch === '/' || ch === '\\' || ch === '"';
    return bad || (ascii && code > 0x7e) ? '_' : ch;
  }).join('');
  return cleaned === '' ? 'download' : cleaned;
}

function etagMatches(header: string | string[] | undefined, etag: string): boolean {
  if (typeof header !== 'string') return false;
  return header
    .split(',')
    .map((t) => t.trim().replace(/^W\//, ''))
    .some((t) => t === etag || t === '*');
}

export async function sendFile(
  req: IncomingMessage,
  res: ServerResponse,
  file: FileResult,
): Promise<void> {
  const etag = `"${file.sha256}"`;
  const headers: Record<string, string> = {
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, max-age=3600',
    etag,
    'content-security-policy': "default-src 'none'; sandbox",
    'cross-origin-resource-policy': 'same-origin',
    vary: 'Cookie',
  };
  if (etagMatches(req.headers['if-none-match'], etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const bytes = await file.open();
  const inline = INLINE_IMAGE_TYPES.has(file.type);
  res.writeHead(200, {
    ...headers,
    'content-type': inline ? file.type : 'application/octet-stream',
    'content-length': String(file.size),
    'content-disposition': inline
      ? 'inline'
      : `attachment; filename="${downloadName(file.name, true)}"; filename*=UTF-8''${encodeURIComponent(downloadName(file.name))}`,
  });
  try {
    await pipeline(bytes, res);
  } catch {
    // the client went away, or the disk failed after the headers: nothing more can be said
    res.destroy();
  }
}

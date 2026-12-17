import type { IncomingMessage } from 'node:http';
import { HttpError } from './errors.ts';

/* A raw request body, for an action whose `http` binding says `body: 'raw'` (a file upload sent
   as the bytes themselves, with no base64 cost).

   The protections an upload needs, in order: a Content-Type that is not allowed is refused (415)
   and a declared Content-Length over the cap is refused (413), both before a byte is read; the
   bytes are counted as they arrive and reading stops at the cap (413); an empty body is a 400.
   On 400, 413 and 415 what is left of the body is read (up to 4x the cap) so the answer is not
   lost to a connection reset, and the error closes the connection. */

/** The media type of a Content-Type header, lower-case, without parameters. */
export function mediaTypeOf(header: string | undefined): string {
  return (header ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
}

/** The declared Content-Length as a number, or undefined (chunked or missing). */
export function declaredLength(req: IncomingMessage): number | undefined {
  const raw = req.headers['content-length'];
  if (typeof raw !== 'string' || !/^\d{1,15}$/.test(raw)) return undefined;
  return Number(raw);
}

/** Reads and discards what is left of the request body, up to `limitBytes` more bytes or
    `timeoutMs`, whichever comes first. True when the body ended within the caps. */
export function drainBody(
  req: IncomingMessage,
  limitBytes: number,
  timeoutMs = 5000,
): Promise<boolean> {
  if (req.complete || req.destroyed) return Promise.resolve(req.complete);
  return new Promise((resolve) => {
    let seen = 0;
    const finish = (ended: boolean) => {
      clearTimeout(timer);
      req.off('readable', onReadable);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('close', onClose);
      resolve(ended);
    };
    // read() on 'readable', not resume() + 'data': an abandoned async iterator leaves a
    // 'readable' listener on the request, and while one is attached resume() starts nothing
    const onReadable = () => {
      for (let chunk = req.read() as Buffer | null; chunk !== null; chunk = req.read()) {
        seen += chunk.length;
        if (seen > limitBytes) return finish(false);
      }
    };
    const onEnd = () => finish(true);
    const onError = () => finish(false);
    const onClose = () => finish(req.complete);
    const timer = setTimeout(() => finish(false), timeoutMs);
    req.on('readable', onReadable);
    req.once('end', onEnd);
    req.once('error', onError);
    req.once('close', onClose);
    onReadable();
  });
}

export interface RawBodyOptions {
  maxBytes: number;
  /** Allowed Content-Type media types; any when omitted. */
  mediaTypes?: readonly string[];
}

/** Refuses with `status`, after reading what is left of the body so the answer lands. */
export async function refuseRaw(
  req: IncomingMessage,
  maxBytes: number,
  status: 400 | 413 | 415,
  code: string,
  message: string,
): Promise<never> {
  await drainBody(req, maxBytes * 4);
  throw new HttpError(status, code, message, true);
}

export async function readRawBody(
  req: IncomingMessage,
  options: RawBodyOptions,
): Promise<{ bytes: Buffer; mediaType: string }> {
  const { maxBytes } = options;
  const mediaType = mediaTypeOf(req.headers['content-type']);
  const tooLarge = () =>
    refuseRaw(req, maxBytes, 413, 'file_too_large', `The upload is larger than ${maxBytes} bytes.`);
  if (options.mediaTypes && !options.mediaTypes.includes(mediaType)) {
    return refuseRaw(
      req,
      maxBytes,
      415,
      'unsupported_media_type',
      'The Content-Type is not one this accepts.',
    );
  }
  const declared = declaredLength(req);
  if (declared !== undefined && declared > maxBytes) return tooLarge();

  /* Iterate by hand: leaving a `for await` early destroys the request and with it the socket,
     and the answer must still reach the client. */
  const chunks: Buffer[] = [];
  let total = 0;
  const it = req[Symbol.asyncIterator]();
  for (;;) {
    const next = await it.next();
    if (next.done) break;
    const chunk = next.value as Buffer;
    total += chunk.length;
    if (total > maxBytes) return tooLarge();
    chunks.push(chunk);
  }
  if (total === 0) return refuseRaw(req, maxBytes, 400, 'empty_body', 'The upload was empty.');
  return { bytes: Buffer.concat(chunks), mediaType };
}

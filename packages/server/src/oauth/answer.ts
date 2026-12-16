import { HttpError } from '../http/errors.ts';
import type { RequestContext } from '../http/types.ts';

/* One HTTP answer, as the sign-in decides it; `routes.ts` only writes it. */
export interface HttpAnswer {
  status: number;
  headers: Record<string, string>;
  /** Text (JSON or HTML) or none. */
  body: string | null;
}

const NO_STORE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } as const;
export const NO_CACHE = { 'cache-control': 'no-store', pragma: 'no-cache' } as const;

export const json = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): HttpAnswer => ({
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', ...NO_STORE, ...headers },
  body: JSON.stringify(body),
});

export const redirect = (location: string): HttpAnswer => ({
  status: 302,
  headers: { location, ...NO_STORE, 'referrer-policy': 'no-referrer' },
  body: null,
});

/** A page for a person, with fixed words and nothing taken from the request: a refusal that must
    never redirect. */
export function page(
  status: number,
  title: string,
  text: string,
  extra: Record<string, string> = {},
): HttpAnswer {
  return {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      ...NO_STORE,
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      ...extra,
    },
    body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head><body><main><h1>${title}</h1><p>${text}</p></main></body></html>`,
  };
}

export function write(ctx: RequestContext, a: HttpAnswer): void {
  ctx.res.writeHead(a.status, a.headers);
  ctx.res.end(a.body ?? undefined);
}

export async function readText(ctx: RequestContext, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of ctx.req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > limit) {
      throw new HttpError(413, 'body_too_large', `Request body exceeds ${limit} bytes`, true);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

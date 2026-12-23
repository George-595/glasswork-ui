import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';

/* The browser-facing security headers of the app shell, in one place. Two hosts send them and
   must agree:
   - Docker / `npm start`: static.ts adds them to index.html;
   - Vercel: its CDN serves dist/, so they live in vercel.json `headers`, which is GENERATED
     from this file (`node scripts/vercel-headers.mjs --write`) and proved equal by
     `npm run check:headers` and security-headers.test.ts.

   The one moving part is the inline theme script in index.html (it sets light/dark and the
   skin before first paint). `script-src 'self'` alone would block it, so its sha256 is part of
   the policy. static.ts computes the hash from the index.html it actually serves; vercel.json
   carries it, and the check fails when index.html and vercel.json drift apart. */

/** sha256 CSP source ('sha256-...') of every inline <script> in `html`. */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1] ?? '';
    if (/\bsrc\s*=/i.test(attrs)) continue;
    // a data block (JSON-LD and the like) never runs, so the policy has nothing to allow
    if (/\btype\s*=\s*["']?application\/(ld\+)?json/i.test(attrs)) continue;
    const digest = createHash('sha256')
      .update(m[2] ?? '', 'utf8')
      .digest('base64');
    hashes.push(`'sha256-${digest}'`);
  }
  return hashes.toSorted();
}

/** The policy. `blob:` images are the previews of the photo just taken (URL.createObjectURL).
    `connect` adds sources the page may open besides itself (a websocket relay: `wss://host`). */
export function contentSecurityPolicy(
  scriptHashes: readonly string[] = [],
  opts: { connect?: readonly string[] } = {},
): string {
  return [
    "default-src 'self'",
    "img-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'",
    `script-src ${["'self'", ...scriptHashes].join(' ')}`,
    // a service worker or web worker: its own files only. `script-src` would cover it by
    // fallback, but a policy that says so is not left to the fallback rules
    "worker-src 'self'",
    `connect-src ${["'self'", ...(opts.connect ?? [])].join(' ')}`,
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Camera for taking a photo and location for tagging a capture; no microphone. */
export const PERMISSIONS_POLICY = 'camera=(self), geolocation=(self), microphone=()';

/** One year. Only sent where the app is behind TLS (never on plain-http development). */
export const HSTS = 'max-age=31536000';
/** The same, promised for every subdomain too: only for a domain whose every subdomain is
    served over TLS (`hsts: { includeSubDomains: true }`). */
export const HSTS_SUBDOMAINS = 'max-age=31536000; includeSubDomains';

export interface SecurityDefaults {
  /** Strict-Transport-Security, only where the app is behind TLS (cookieSecure). */
  hsts?: boolean | { includeSubDomains: boolean };
}

/** The policy of a response with nothing to load. */
const MINIMAL_CSP = "default-src 'none'; frame-ancestors 'none'";
const NOTHING_TO_LOAD = /^(?:application\/json|text\/plain)\b/i;

/** The names and values `writeHead` was given: an object, or the flat `[name, value, …]` array. */
function givenHeaders(args: readonly unknown[]): Map<string, unknown> {
  const given = args.find((a) => typeof a === 'object' && a !== null);
  const pairs = Array.isArray(given)
    ? given.flatMap((name, i) => (i % 2 === 0 ? [[name, given[i + 1]]] : []))
    : Object.entries(given ?? {});
  return new Map(pairs.map(([name, value]) => [String(name).toLowerCase(), value]));
}

/** Gives `res` the security headers as its head is written, however it is written (JSON, an error, a
    redirect, a file, a stream). A header the response sets itself wins. The minimal
    Content-Security-Policy goes only where there is nothing to load: JSON, plain text, and a response
    with no content type (a redirect, a 204). Never on a script (a service worker is governed by the
    policy of its own response) and never on a 304, which would replace the policy of the cached copy. */
export function applySecurityDefaults(res: ServerResponse, opts: SecurityDefaults = {}): void {
  const writeHead = res.writeHead.bind(res) as (status: number, ...rest: unknown[]) => typeof res;
  res.writeHead = ((status: number, ...rest: unknown[]) => {
    const given = givenHeaders(rest);
    const add = (name: string, value: string): void => {
      if (!given.has(name) && !res.hasHeader(name)) res.setHeader(name, value);
    };
    const type = given.get('content-type') ?? res.getHeader('content-type');
    const nothingToLoad = type === undefined || NOTHING_TO_LOAD.test(String(type));
    if (opts.hsts) {
      const wide = typeof opts.hsts === 'object' && opts.hsts.includeSubDomains;
      add('strict-transport-security', wide ? HSTS_SUBDOMAINS : HSTS);
    }
    add('x-frame-options', 'DENY');
    add('referrer-policy', 'no-referrer');
    add('x-content-type-options', 'nosniff');
    add('permissions-policy', PERMISSIONS_POLICY);
    if (status !== 304 && nothingToLoad) add('content-security-policy', MINIMAL_CSP);
    return writeHead(status, ...rest);
  }) as typeof res.writeHead;
}

/** A websocket source for `connect` from a relay's address: `wss://host` for https, `ws://host`
    for http (development). Nothing for an address that is not a URL. */
export function relayConnectSources(relayUrl: string): string[] {
  try {
    const u = new URL(relayUrl);
    if (u.protocol === 'https:') return [`wss://${u.host}`];
    if (u.protocol === 'http:') return [`ws://${u.host}`];
  } catch {
    // not a URL: no source
  }
  return [];
}

/** The headers for an HTML page, names lower-case. */
export function securityHeaders(opts: {
  scriptHashes?: readonly string[];
  /** Send Strict-Transport-Security (the host is behind TLS: cookieSecure); with
      `includeSubDomains`, for every subdomain too. */
  hsts?: boolean | { includeSubDomains: boolean };
  /** Extra `connect-src` sources. */
  connect?: readonly string[];
}): Record<string, string> {
  const hsts =
    typeof opts.hsts === 'object' && opts.hsts.includeSubDomains ? HSTS_SUBDOMAINS : HSTS;
  return {
    'content-security-policy': contentSecurityPolicy(opts.scriptHashes, {
      connect: opts.connect ?? [],
    }),
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'permissions-policy': PERMISSIONS_POLICY,
    ...(opts.hsts ? { 'strict-transport-security': hsts } : {}),
  };
}

/** `content-security-policy` -> `Content-Security-Policy`, for vercel.json. */
export function headerCase(name: string): string {
  return name
    .split('-')
    .map((w) => (w[0] ?? '').toUpperCase() + w.slice(1))
    .join('-');
}

/** The vercel.json `headers` block: every response, the same map static.ts sends (no HSTS:
    Vercel sends its own on every deployment domain). */
export function vercelHeadersBlock(indexHtml: string): {
  source: string;
  headers: { key: string; value: string }[];
}[] {
  const map = securityHeaders({ scriptHashes: inlineScriptHashes(indexHtml) });
  return [
    {
      source: '/(.*)',
      headers: Object.entries(map).map(([key, value]) => ({ key: headerCase(key), value })),
    },
  ];
}

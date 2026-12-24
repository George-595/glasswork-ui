import { oauthStore } from '../agents/oauth-store.ts';
import type { DbExecutor } from '../db/types.ts';

/* Which clients may ask for a connection: a pre-registered client the app lists, or a client
   whose id is an `https:` URL that serves a Client ID Metadata Document (the OAuth CIMD draft,
   recommended by MCP 2026-07-28). The fetch goes through a port, so a test serves the document
   from a local host. Rules of the fetch: `https` only, optionally on an allow-listed host, no
   redirect followed, 5 seconds, at most 16 KB, `application/json`, and a document whose
   `client_id` is the URL character for character. A good answer is cached for 24 hours, a failed one
   for 5 minutes (in memory, a few thousand ids at most). `clientHosts` entries match the host
   exactly; `*.example` opts into subdomains.

   Where the person may be sent back is a second, separate check (`redirectOk`): the document's
   own list AND the app's `redirectHosts` (https) or a loopback callback. Deny by default. */

export const CLIENT_DOC_MAX_BYTES = 16 * 1024;
export const CLIENT_CACHE_MS = 24 * 3_600_000;
/** How long a failed document fetch is remembered, so a bad URL is not fetched on every call. */
export const CLIENT_FAIL_CACHE_MS = 5 * 60_000;
const CLIENT_FAIL_CACHE_MAX = 1000;
const NAME_MAX = 120;
const URI_MAX = 512;

export interface ClientDocResponse {
  status: number;
  contentType: string | null;
  /** The body as text, cut at `maxBytes + 1` so an over-long one is seen as such. */
  body: string;
  /** The answer was a redirect (the real fetch does not follow one). */
  redirected: boolean;
}
/** The port: fetches one URL as the rules above say. Never throws for a refusal; a failure is
    `null`. The real one is `createClientDocFetcher` in `client-fetch.ts`. */
export type ClientDocFetcher = (url: string) => Promise<ClientDocResponse | null>;

export interface PreRegisteredClient {
  name: string;
  /** The callbacks it may use; null means any the app's redirect rules allow. */
  redirectUris?: readonly string[] | null;
}

export interface ResolvedClient {
  clientId: string;
  clientName: string;
  /** The redirects the client's document lists; null for a pre-registered client without a list. */
  redirectUris: readonly string[] | null;
}

/** Whether a host is on the list: exactly, like `redirectHosts`. An entry that starts with `*.`
    opts into subdomains (`*.example` allows `a.example` and `b.a.example`, not `example`). */
export function hostAllowed(host: string, list: readonly string[]): boolean {
  const h = host.toLowerCase();
  return list.some((raw) => {
    const entry = raw.toLowerCase();
    return entry.startsWith('*.') ? h.endsWith(entry.slice(1)) : h === entry;
  });
}

export interface ClientIdRules {
  /** When given and not empty, a client document may be fetched only from these hosts. */
  clientHosts?: readonly string[] | undefined;
  /** Tests only: accept `http:` ids and ports (a document served from 127.0.0.1). */
  allowHttpClientIds?: boolean | undefined;
}

/** The URL of a CIMD client id, or null when the id is not one this server may fetch. */
export function clientDocUrl(clientId: string, rules: ClientIdRules = {}): URL | null {
  if (clientId.length > 512) return null;
  let u: URL;
  try {
    u = new URL(clientId);
  } catch {
    return null;
  }
  const loose = rules.allowHttpClientIds === true;
  if (u.protocol !== 'https:' && !(loose && u.protocol === 'http:')) return null;
  if (u.username !== '' || u.password !== '' || u.hash !== '') return null;
  if ((u.port !== '' && !loose) || u.pathname === '/' || u.pathname === '') return null;
  if (
    rules.clientHosts &&
    rules.clientHosts.length > 0 &&
    !hostAllowed(u.hostname, rules.clientHosts)
  )
    return null;
  // `new URL` normalises (a trailing dot, case, percent forms): the id must already be the normal form
  if (u.href !== clientId) return null;
  return u;
}

/** Reads and checks a metadata document; null when anything is off. */
export function parseClientDoc(
  url: string,
  res: ClientDocResponse | null,
): { clientName: string; redirectUris: string[] } | null {
  if (!res || res.redirected || res.status !== 200) return null;
  if (!/^application\/json(\s*;.*)?$/i.test(res.contentType ?? '')) return null;
  if (Buffer.byteLength(res.body, 'utf8') > CLIENT_DOC_MAX_BYTES) return null;
  let doc: unknown;
  try {
    doc = JSON.parse(res.body);
  } catch {
    return null;
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return null;
  const d = doc as Record<string, unknown>;
  if (d.client_id !== url) return null;
  if (
    typeof d.client_name !== 'string' ||
    d.client_name.trim().length < 1 ||
    d.client_name.length > NAME_MAX
  )
    return null;
  if (!Array.isArray(d.redirect_uris) || d.redirect_uris.length > 20) return null;
  const uris = d.redirect_uris.filter(
    (x): x is string => typeof x === 'string' && x.length <= URI_MAX,
  );
  if (uris.length !== d.redirect_uris.length) return null;
  return { clientName: d.client_name, redirectUris: uris };
}

export interface ClientsDeps {
  db: DbExecutor;
  fetchDoc: ClientDocFetcher;
  now: () => Date;
  rules: ClientIdRules;
  preRegistered?: Readonly<Record<string, PreRegisteredClient>> | undefined;
  newId: () => string;
}

export function createClients(deps: ClientsDeps) {
  const repo = oauthStore(deps.db);
  /** client id -> when the failure is forgotten */
  const failed = new Map<string, number>();
  return {
    /** The client for an id, or null (not allowed, not reachable, not valid). */
    async resolve(clientId: string): Promise<ResolvedClient | null> {
      // own names only: `constructor` is on every object and is nobody's client
      const listed = deps.preRegistered;
      const pre = listed && Object.hasOwn(listed, clientId) ? listed[clientId] : undefined;
      if (pre) return { clientId, clientName: pre.name, redirectUris: pre.redirectUris ?? null };
      const url = clientDocUrl(clientId, deps.rules);
      if (!url) return null;
      const at = deps.now();
      const cached = await repo.client(clientId);
      if (cached && Date.parse(cached.expiresAt) > at.getTime()) {
        return { clientId, clientName: cached.clientName, redirectUris: cached.redirectUris };
      }
      const until = failed.get(clientId);
      if (until !== undefined && until > at.getTime()) return null;
      // the port never throws for a refusal, but a port that does is a refusal too
      const fetched = await deps.fetchDoc(url.href).catch(() => null);
      const doc = parseClientDoc(clientId, fetched);
      if (!doc) {
        if (failed.size >= CLIENT_FAIL_CACHE_MAX) {
          for (const [k, t] of failed) if (t <= at.getTime()) failed.delete(k);
          if (failed.size >= CLIENT_FAIL_CACHE_MAX) failed.clear();
        }
        failed.set(clientId, at.getTime() + CLIENT_FAIL_CACHE_MS);
        return null;
      }
      failed.delete(clientId);
      await repo.upsertClient(
        {
          clientId,
          clientName: doc.clientName,
          redirectUris: doc.redirectUris,
          expiresAt: new Date(at.getTime() + CLIENT_CACHE_MS),
        },
        at,
      );
      return { clientId, clientName: doc.clientName, redirectUris: doc.redirectUris };
    },
  };
}
export type Clients = ReturnType<typeof createClients>;

/* ------------------------------------------------------------------ redirects */

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

function parse(uri: string): URL | null {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}

/** `http://127.0.0.1:*` or `http://localhost:*`: a callback on the person's own computer. */
export function isLoopbackRedirect(uri: string): boolean {
  const u = parse(uri);
  return (
    u !== null &&
    u.protocol === 'http:' &&
    LOOPBACK.has(u.hostname) &&
    u.username === '' &&
    u.password === ''
  );
}

export function redirectHostOf(uri: string): string {
  return parse(uri)?.host ?? '';
}

/** May this client send people back to this redirect? It must be in the client's document (when
    it has one) and either a loopback callback or an `https:` URL on one of `allowedHosts`
    (exact host). A loopback entry matches on any port, as RFC 8252 asks. No fragment, ever. */
export function redirectOk(
  client: ResolvedClient,
  redirectUri: string,
  allowedHosts: readonly string[],
): boolean {
  if (redirectUri.length > URI_MAX) return false;
  const u = parse(redirectUri);
  if (!u || u.hash !== '' || u.username !== '' || u.password !== '') return false;
  const loopback = isLoopbackRedirect(redirectUri);
  const secure =
    u.protocol === 'https:' && allowedHosts.some((h) => h.toLowerCase() === u.host.toLowerCase());
  if (!loopback && !secure) return false;
  if (client.redirectUris === null) return true;
  return client.redirectUris.some((listed) => {
    if (listed === redirectUri) return true;
    if (!loopback) return false;
    const l = parse(listed);
    return (
      l !== null &&
      isLoopbackRedirect(listed) &&
      l.hostname === u.hostname &&
      l.pathname === u.pathname &&
      l.search === u.search
    );
  });
}

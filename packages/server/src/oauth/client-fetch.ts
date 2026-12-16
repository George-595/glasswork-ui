import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import type { ClientDocFetcher, ClientDocResponse } from './clients.ts';

/* The real fetch of a client metadata document. The optional host allow-list says who may be asked;
   this file makes sure the answer to "who is that" cannot be the inside of the network either:

   - the host is resolved here, and EVERY address it resolves to must be a public one (never private, loopback,
     link-local, CGNAT, documentation, multicast, reserved, or an IPv6 unique-local, link-local, mapped, compatible,
     NAT64, 6to4 or Teredo form of one);
   - the connection is then made to that address, not to the name (no second lookup, so no DNS rebinding window), with
     the name kept as the TLS server name and the Host header, so the certificate is still checked against the name;
   - `https` only, no redirect followed, 5 seconds in all, at most 16 KB (+1) read.
   Node built-ins only. The resolver and the connection are ports so a test needs no network. */

export const CLIENT_DOC_TIMEOUT_MS = 5_000;
export const CLIENT_DOC_MAX_BYTES = 16 * 1024;

const v4Bytes = (ip: string): number[] | null => {
  const p = ip.split('.');
  if (p.length !== 4) return null;
  const n = p.map((x) => (/^\d{1,3}$/.test(x) ? Number(x) : Number.NaN));
  return n.every((x) => x >= 0 && x <= 255) ? n : null;
};

function v4Public(b: readonly number[]): boolean {
  const [a, c, d] = [b[0] ?? 0, b[1] ?? 0, b[2] ?? 0];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && c >= 64 && c <= 127) return false; // CGNAT
  if (a === 169 && c === 254) return false; // link-local
  if (a === 172 && c >= 16 && c <= 31) return false;
  if (a === 192 && c === 0 && (d === 0 || d === 2)) return false; // IETF protocol, TEST-NET-1
  if (a === 192 && c === 168) return false;
  if (a === 198 && (c === 18 || c === 19)) return false; // benchmarking
  if (a === 198 && c === 51 && d === 100) return false; // TEST-NET-2
  if (a === 203 && c === 0 && d === 113) return false; // TEST-NET-3
  return a < 224; // multicast, reserved and broadcast
}

/** The 16 bytes of an IPv6 address (with an embedded dotted tail allowed), or null when it is not one. */
function v6Bytes(ip: string): number[] | null {
  if (ip.includes('%')) return null; // a zone id names a local interface
  let text = ip;
  const dot = text.lastIndexOf(':');
  const tail = text.slice(dot + 1);
  if (tail.includes('.')) {
    const v4 = v4Bytes(tail);
    if (!v4) return null;
    const hex = (x: number, y: number) => ((x << 8) | y).toString(16);
    text = `${text.slice(0, dot + 1)}${hex(v4[0] ?? 0, v4[1] ?? 0)}:${hex(v4[2] ?? 0, v4[3] ?? 0)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const groups = (s: string) => (s === '' ? [] : s.split(':'));
  const head = groups(halves[0] ?? '');
  const rest = halves.length === 2 ? groups(halves[1] ?? '') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
  const all = [...head, ...(halves.length === 2 ? Array(missing).fill('0') : []), ...rest];
  const out: number[] = [];
  for (const g of all) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    const n = Number.parseInt(g, 16);
    out.push(n >> 8, n & 0xff);
  }
  return out.length === 16 ? out : null;
}

/** Whether an address is one a public server could have. Anything unparsable is not. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) {
    const b = v4Bytes(ip);
    return b !== null && v4Public(b);
  }
  if (family !== 6) return false;
  const b = v6Bytes(ip);
  if (!b) return false;
  // ::ffff:a.b.c.d (mapped) is the IPv4 address it carries
  if (b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff) {
    return v4Public(b.slice(12));
  }
  // only global unicast 2000::/3 may pass, less the ranges inside it that are not the public internet
  if (((b[0] ?? 0) & 0xe0) !== 0x20) return false; // loopback, unspecified, compatible, NAT64, ULA, link-local, multicast
  const [b0, b1, b2, b3] = [b[0] ?? 0, b[1] ?? 0, b[2] ?? 0, b[3] ?? 0];
  if (b0 === 0x20 && b1 === 0x01 && b2 === 0 && b3 === 0) return false; // Teredo
  if (b0 === 0x20 && b1 === 0x01 && b2 === 0x0d && b3 === 0xb8) return false; // documentation
  if (b0 === 0x20 && b1 === 0x02) return false; // 6to4
  if (b0 === 0x3f && b1 === 0xff && (b2 & 0xf0) === 0) return false; // documentation
  return true;
}

export type Resolver = (host: string) => Promise<string[]>;
/** One request to a resolved address; the name stays for TLS and the Host header. */
export interface PinnedRequest {
  address: string;
  host: string;
  path: string;
  timeoutMs: number;
  maxBytes: number;
}
export type PinnedConnect = (o: PinnedRequest) => Promise<ClientDocResponse | null>;

const resolveAll: Resolver = async (host) =>
  (await lookup(host, { all: true })).map((a) => a.address);

const connectPinned: PinnedConnect = (o) =>
  new Promise((resolve) => {
    let settled = false;
    const done = (v: ClientDocResponse | null) => {
      if (!settled) {
        settled = true;
        resolve(v);
      }
    };
    const req = httpsRequest(
      {
        host: o.address,
        port: 443,
        path: o.path,
        method: 'GET',
        servername: o.host,
        headers: { host: o.host, accept: 'application/json' },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.destroy();
          done({ status, contentType: null, body: '', redirected: true });
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (c: Buffer) => {
          chunks.push(c);
          total += c.length;
          if (total > o.maxBytes) res.destroy();
        });
        const finish = () =>
          done({
            status,
            contentType: res.headers['content-type'] ?? null,
            body: Buffer.concat(chunks).toString('utf8'),
            redirected: false,
          });
        res.on('end', finish);
        res.on('close', finish);
        res.on('error', () => done(null));
      },
    );
    req.setTimeout(o.timeoutMs, () => req.destroy());
    const overall = setTimeout(() => req.destroy(), o.timeoutMs);
    req.on('close', () => clearTimeout(overall));
    req.on('error', () => done(null));
    req.end();
  });

export interface ClientDocFetchDeps {
  resolve?: Resolver;
  connect?: PinnedConnect;
  /** The budget for resolve, connect and read together (default 5 s). */
  timeoutMs?: number;
}

/** The fetcher: resolve, refuse unless every address is public, then connect to the first one, pinned. */
export function createClientDocFetcher(deps: ClientDocFetchDeps = {}): ClientDocFetcher {
  const resolve = deps.resolve ?? resolveAll;
  const connect = deps.connect ?? connectPinned;
  const budget = deps.timeoutMs ?? CLIENT_DOC_TIMEOUT_MS;
  return async (url) => {
    // one deadline over the lookup, the connection and the read: a lookup that never answers
    // must not hold the request open
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<null>((done) => {
      timer = setTimeout(() => done(null), budget);
    });
    try {
      return await Promise.race([fetchOnce(url, started), deadline]);
    } finally {
      clearTimeout(timer);
    }
  };
  async function fetchOnce(url: string, started: number): Promise<ClientDocResponse | null> {
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:') return null;
      // an IP literal as host is refused by the same test (the allow-list never lists one anyway)
      const bare = u.hostname.replace(/^\[|\]$/g, '');
      const addresses = isIP(bare) ? [bare] : await resolve(bare);
      if (addresses.length === 0 || !addresses.every(isPublicAddress)) return null;
      const address = addresses[0];
      if (address === undefined) return null;
      return await connect({
        address,
        host: u.hostname,
        path: `${u.pathname}${u.search}`,
        timeoutMs: Math.max(1, budget - (Date.now() - started)),
        maxBytes: CLIENT_DOC_MAX_BYTES + 1,
      });
    } catch {
      return null;
    }
  }
}

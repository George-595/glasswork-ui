/* @glassyard/server/client: what a page needs to call an action (docs/CONTRACT.md 2c). Browser-safe:
   this file imports nothing at all, so a bundler never pulls server code into the page. */

export type ActionRoute = {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** The router's pattern: `:name` segments, a last `*name` for the rest. */
  readonly path: string;
  /** json: the other fields are the JSON body. query: they are the query string (GET, DELETE).
      input: the whole input is wrapped as `{ input }` (the generic door). raw: the one file
      field is the body. */
  readonly body: 'json' | 'query' | 'input' | 'raw';
  /** For `raw`: the input field that is the body. */
  readonly file?: string;
  readonly returns?: 'file';
};
export type ActionRoutes = Readonly<Record<string, ActionRoute>>;

/** What the app's own `send` is handed: the path is filled in and carries its query string. */
export interface SendRequest {
  method: ActionRoute['method'];
  path: string;
  json?: unknown;
  file?: Blob;
}

const SEGMENT = /(?<=\/)([:*])([A-Za-z0-9_]+)/g;

/** A segment a browser or proxy would rewrite (`/a/../b` is `/b`), so the call would land on
    another route than the one its gate was asked about. */
const MOVES = new Set(['', '.', '..']);

/** Fills a route pattern's `:name` segments (a string or number) and its last `*name` (a string,
    split on `/`) from an input, each part URI-encoded. The one fill both the client and the
    server's gate use (`gateRequestFor`), so a page calls exactly the path its gate checks.
    Strict (the client): a missing or unusable value throws. Lenient (the gate, before the input
    check): the segment is left as the pattern wrote it, and the input check refuses the call. */
export function fillPath(
  pattern: string,
  input: Readonly<Record<string, unknown>> | undefined,
  strict: boolean,
  filled?: Set<string>,
): string {
  return pattern.replace(SEGMENT, (whole, kind: string, field: string) => {
    const v = input?.[field];
    const usable =
      kind === ':' ? typeof v === 'string' || typeof v === 'number' : typeof v === 'string';
    const parts = usable ? (kind === '*' ? String(v).split('/') : [String(v)]) : [];
    if (!usable || parts.some((p) => MOVES.has(p))) {
      if (!strict) return whole;
      throw new Error(
        `"${field}" is needed for the path, as ${kind === ':' ? 'a string or number' : 'a string'} with no empty, "." or ".." part.`,
      );
    }
    filled?.add(field);
    return parts.map(encodeURIComponent).join('/');
  });
}

function queryOf(input: Record<string, unknown>, skip: ReadonlySet<string>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(input)) {
    if (skip.has(k) || v === undefined || v === null) continue;
    for (const item of Array.isArray(v) ? v : [v]) {
      if (item === undefined || item === null) continue;
      parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(item))}`);
    }
  }
  return parts.join('&');
}

/** Builds the calls of a route table. `send` is the app's: it does the fetch, the error
    handling and the base URL, and returns the parsed reply. */
export function createActionClient<C extends Record<string, { input: unknown; output: unknown }>>(
  routes: { readonly [K in keyof C]: ActionRoute },
  send: (req: SendRequest) => Promise<unknown>,
): {
  call<N extends keyof C & string>(name: N, input: C[N]['input']): Promise<C[N]['output']>;
  /** The URL a GET answers (an <img src>, a download link, an SSR cache key). */
  path<N extends keyof C & string>(name: N, input: C[N]['input']): string;
} {
  function build(name: string, raw: unknown): { req: SendRequest; filled: Set<string> } {
    const route = (routes as Readonly<Record<string, ActionRoute>>)[name];
    if (!route) throw new Error(`There is no action "${name}" in the route table.`);
    const input = (raw ?? {}) as Record<string, unknown>;
    const filled = new Set<string>();
    let path: string;
    try {
      path = fillPath(route.path, input, true, filled);
    } catch (err) {
      throw new Error(`${name}: ${(err as Error).message}`, { cause: err });
    }
    const req: SendRequest = { method: route.method, path };
    const rest = Object.fromEntries(Object.entries(input).filter(([k]) => !filled.has(k)));
    if (route.body === 'query') {
      const query = queryOf(input, filled);
      if (query !== '') req.path = `${path}?${query}`;
    } else if (route.body === 'input') req.json = { input: raw ?? {} };
    else if (route.body === 'raw') {
      if (route.file !== undefined) req.file = input[route.file] as Blob;
    } else req.json = rest;
    return { req, filled };
  }
  return {
    call: async (name, input) => (await send(build(name, input).req)) as never,
    path: (name, input) => build(name, input).req.path,
  };
}

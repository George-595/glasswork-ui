/* The MCP protocol core: pure, no node:http, no I/O. A transport authenticates a request and
   hands it here with the server's side (`McpServerSide`); this answers it. First written for
   Home OS and lifted here (docs/AGENT-ACCESS.md).

   Two protocol eras on one endpoint, chosen by how the client opens: the modern `2026-07-28`
   protocol (no handshake, every request carries its version in `params._meta`, headers mirror
   the body) and the legacy `initialize` handshake of `2025-11-25`, `2025-06-18` and
   `2025-03-26`. Only POST: no stream is offered, so there is no session id.

   Read from modelcontextprotocol.io/specification/2026-07-28: every result carries
   `resultType`; `ListToolsResult` and `DiscoverResult` also carry `ttlMs` and `cacheScope`; the
   `_meta` keys are `io.modelcontextprotocol/protocolVersion`, `.../clientInfo`,
   `.../clientCapabilities` and the server's `io.modelcontextprotocol/serverInfo`; error codes
   `-32020` HeaderMismatch and `-32022` UnsupportedProtocolVersion; the `MCP-Protocol-Version`,
   `Mcp-Method` and `Mcp-Name` headers (`=?base64?...?=` form), `404` with `-32601` for an
   unknown method, `405` for GET and DELETE. An unknown tool is a protocol error (`-32602`), a
   failed tool a result with `isError`. `structuredContent` is always an object (the 2025
   revisions allow nothing else), with the same JSON as text for older clients. */

export const MCP_MODERN_VERSIONS = ['2026-07-28'] as const;
export const MCP_LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;

const META = '_meta';
const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_SERVER_INFO = 'io.modelcontextprotocol/serverInfo';

export interface McpToolDef {
  name: string;
  title?: string;
  description: string;
  inputSchema: object;
  /** The shape of `structuredContent`, set when the action declares an output schema. */
  outputSchema?: object;
  annotations?: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: false;
  };
}
/** One item of a tool result's `content`. */
export type McpContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'resource'; resource: { uri: string; mimeType: string; blob: string } };

export interface McpToolOutcome {
  text: string;
  isError: boolean;
  /** What is sent as `content` instead of `text` alone (an image, an embedded file). */
  content?: McpContent[];
  /** The result as an object, sent as `structuredContent`. */
  structured?: Record<string, unknown>;
}

/** Thrown by `callTool` for a tool the caller cannot see: answered as protocol error -32602. */
export class McpUnknownTool extends Error {
  constructor(name: string) {
    super(`Unknown tool: ${name.slice(0, 64)}`);
    this.name = 'McpUnknownTool';
  }
}
export interface McpServerSide {
  info: { name: string; version: string };
  /** What the model is told about the server; empty says nothing. */
  instructions(): string;
  listTools(signal: AbortSignal): Promise<McpToolDef[]>;
  callTool(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<McpToolOutcome>;
}
export interface McpHttpRequest {
  method: string;
  headers: Readonly<Record<string, string | undefined>>;
  body: string;
}
export interface McpHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string | null;
}

const JSON_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' } as const;
const FAILED = 'The action failed on the server.';

type Id = string | number | null;

const rpcResult = (status: number, id: Id, result: unknown): McpHttpResponse => ({
  status,
  headers: { ...JSON_HEADERS },
  body: JSON.stringify({ jsonrpc: '2.0', id, result }),
});
const rpcError = (
  status: number,
  id: Id,
  code: number,
  message: string,
  data?: unknown,
): McpHttpResponse => ({
  status,
  headers: { ...JSON_HEADERS },
  body: JSON.stringify({
    jsonrpc: '2.0',
    id,
    error: { code, message, ...(data === undefined ? {} : { data }) },
  }),
});

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** `Mcp-Name`'s value after the base64 sentinel form `=?base64?…?=` is decoded, or null when it is not valid. */
function decodeHeaderValue(raw: string): string | null {
  if (raw.startsWith('=?base64?') && raw.endsWith('?=') && raw.length >= 11) {
    const b64 = raw.slice(9, -2);
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null;
    try {
      return Buffer.from(b64, 'base64').toString('utf8');
    } catch {
      return null;
    }
  }
  return raw;
}

function header(h: McpHttpRequest['headers'], name: string): string | undefined {
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(h)) if (k.toLowerCase() === want) return v;
  return undefined;
}

const argsOf = (params: Record<string, unknown>): Record<string, unknown> =>
  isObject(params.arguments) ? params.arguments : {};

const noContent = (): McpHttpResponse => ({
  status: 202,
  headers: { 'cache-control': 'no-store' },
  body: null,
});

/** One HTTP request to an MCP endpoint, after the transport has authenticated it. */
export async function handleMcpHttp(
  req: McpHttpRequest,
  side: McpServerSide,
  signal: AbortSignal,
): Promise<McpHttpResponse> {
  // 1. only POST: no stream is offered, so GET and DELETE are not allowed either
  if (req.method !== 'POST') {
    return { status: 405, headers: { allow: 'POST', 'cache-control': 'no-store' }, body: null };
  }
  // 2. a JSON-RPC request object with a string method
  let msg: unknown;
  try {
    msg = JSON.parse(req.body);
  } catch {
    return rpcError(400, null, -32700, 'Parse error');
  }
  if (!isObject(msg)) return rpcError(400, null, -32600, 'Invalid request');
  const id: Id = typeof msg.id === 'string' || typeof msg.id === 'number' ? msg.id : null;
  if (typeof msg.method !== 'string') return rpcError(400, id, -32600, 'Invalid request');
  // an id must be a string or a number (null is not allowed for a request)
  if (msg.id !== undefined && id === null) return rpcError(400, null, -32600, 'Invalid request');
  const method = msg.method;
  const hasId = msg.id !== undefined;
  const params = isObject(msg.params) ? msg.params : {};
  const meta = isObject(params[META]) ? (params[META] as Record<string, unknown>) : {};
  const metaVersion = meta[META_VERSION];

  const modern =
    method !== 'initialize' && metaVersion !== undefined && metaVersion !== null
      ? (MCP_MODERN_VERSIONS as readonly unknown[]).includes(metaVersion)
        ? 'modern'
        : (MCP_LEGACY_VERSIONS as readonly unknown[]).includes(metaVersion)
          ? 'legacy'
          : 'unsupported'
      : 'legacy';

  if (modern === 'unsupported') {
    return rpcError(400, id, -32022, 'Unsupported protocol version', {
      supported: [...MCP_MODERN_VERSIONS, ...MCP_LEGACY_VERSIONS],
      requested: typeof metaVersion === 'string' ? metaVersion : String(metaVersion),
    });
  }

  // a notification has no id and gets no answer
  if (!hasId) return noContent();

  if (modern === 'modern') {
    // the headers mirror the body (a load balancer must not route on one thing and the server run another)
    const mismatch = (what: string): McpHttpResponse =>
      rpcError(400, id, -32020, `Header mismatch: ${what}`);
    if (header(req.headers, 'mcp-protocol-version') !== metaVersion) {
      return mismatch('MCP-Protocol-Version is missing or differs from the request');
    }
    if (header(req.headers, 'mcp-method') !== method) {
      return mismatch('Mcp-Method is missing or differs from the request');
    }
    if (method === 'tools/call') {
      const named = header(req.headers, 'mcp-name');
      const decoded = named === undefined ? null : decodeHeaderValue(named);
      if (decoded === null || typeof params.name !== 'string' || decoded !== params.name) {
        return mismatch('Mcp-Name is missing or differs from the request');
      }
    }
    return modernRequest(method, id, params, side, signal);
  }
  return legacyRequest(method, id, params, side, signal);
}

/* A failure to list is an error the client sees, never an empty list that looks like "no tools". */
async function listed(
  side: McpServerSide,
  id: Id,
  status: number,
  signal: AbortSignal,
  wrap: (tools: McpToolDef[]) => unknown,
): Promise<McpHttpResponse> {
  try {
    return rpcResult(200, id, wrap(await side.listTools(signal)));
  } catch {
    return rpcError(status, id, -32603, 'Internal error');
  }
}
async function called(
  side: McpServerSide,
  id: Id,
  params: Record<string, unknown>,
  signal: AbortSignal,
  extra: Record<string, unknown>,
): Promise<McpHttpResponse> {
  const name = typeof params.name === 'string' ? params.name : '';
  let o: McpToolOutcome;
  try {
    o = await side.callTool(name, argsOf(params), signal);
  } catch (err) {
    if (err instanceof McpUnknownTool) return rpcError(200, id, -32602, err.message);
    o = { text: FAILED, isError: true };
  }
  return rpcResult(200, id, {
    ...extra,
    content: o.content ?? [{ type: 'text', text: o.text }],
    ...(o.structured ? { structuredContent: o.structured } : {}),
    isError: o.isError,
  });
}

async function legacyRequest(
  method: string,
  id: Id,
  params: Record<string, unknown>,
  side: McpServerSide,
  signal: AbortSignal,
): Promise<McpHttpResponse> {
  switch (method) {
    case 'initialize': {
      const asked = params.protocolVersion;
      const version = (MCP_LEGACY_VERSIONS as readonly unknown[]).includes(asked)
        ? (asked as string)
        : MCP_LEGACY_VERSIONS[0];
      const instructions = side.instructions();
      return rpcResult(200, id, {
        protocolVersion: version,
        capabilities: { tools: {} },
        serverInfo: side.info,
        ...(instructions === '' ? {} : { instructions }),
      });
    }
    case 'ping':
      return rpcResult(200, id, {});
    case 'tools/list':
      return listed(side, id, 200, signal, (tools) => ({ tools }));
    case 'tools/call':
      return called(side, id, params, signal, {});
    default:
      // (a request with no `MCP-Protocol-Version` header is read as 2025-03-26, which changes nothing here)
      return rpcError(200, id, -32601, 'Method not found');
  }
}

async function modernRequest(
  method: string,
  id: Id,
  params: Record<string, unknown>,
  side: McpServerSide,
  signal: AbortSignal,
): Promise<McpHttpResponse> {
  // a result is always "complete" and never cached: what it holds is one person's
  const base = { resultType: 'complete' } as const;
  const cache = { ttlMs: 0, cacheScope: 'private' } as const;
  switch (method) {
    case 'server/discover': {
      const instructions = side.instructions();
      return rpcResult(200, id, {
        ...base,
        supportedVersions: [...MCP_MODERN_VERSIONS, ...MCP_LEGACY_VERSIONS],
        capabilities: { tools: {} },
        _meta: { [META_SERVER_INFO]: side.info },
        ...(instructions === '' ? {} : { instructions }),
        ...cache,
      });
    }
    case 'ping':
      return rpcResult(200, id, { ...base });
    case 'tools/list':
      return listed(side, id, 500, signal, (tools) => ({ ...base, tools, ...cache }));
    case 'tools/call':
      return called(side, id, params, signal, base);
    default:
      return rpcError(404, id, -32601, 'Method not found');
  }
}

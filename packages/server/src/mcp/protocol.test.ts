import { describe, expect, it } from 'vitest';
import {
  handleMcpHttp,
  MCP_LEGACY_VERSIONS,
  MCP_MODERN_VERSIONS,
  type McpHttpRequest,
  type McpServerSide,
  type McpToolDef,
  McpUnknownTool,
} from './protocol.ts';

/* Every rule of `handleMcpHttp`, one test each. */

const TOOL: McpToolDef = {
  name: 'rename_note',
  title: 'Rename a note',
  description: 'Renames a note.',
  inputSchema: { type: 'object' },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
};
const calls: { name: string; args: Record<string, unknown> }[] = [];
const side = (over: Partial<McpServerSide> = {}): McpServerSide => ({
  info: { name: 'test-app', version: '1' },
  instructions: () => 'Be careful.',
  listTools: async () => [TOOL],
  callTool: async (name, args) => {
    calls.push({ name, args });
    return { text: 'done', isError: false };
  },
  ...over,
});
const signal = new AbortController().signal;
const META = 'io.modelcontextprotocol/protocolVersion';
const modernMeta = {
  [META]: '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'c', version: '1' },
};
const post = (
  body: unknown,
  headers: Record<string, string> = {},
  method = 'POST',
): McpHttpRequest => ({
  method,
  headers,
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const modernHeaders = (method: string, name?: string): Record<string, string> => ({
  'mcp-protocol-version': '2026-07-28',
  'mcp-method': method,
  ...(name === undefined ? {} : { 'mcp-name': name }),
});
const run = async (req: McpHttpRequest, s: McpServerSide = side()) => {
  const r = await handleMcpHttp(req, s, signal);
  return {
    ...r,
    json:
      r.body === null
        ? null
        : (JSON.parse(r.body) as {
            result?: Record<string, unknown>;
            error?: { code: number };
            id?: unknown;
          }),
  };
};
const modern = (method: string, params: Record<string, unknown> = {}, id = 1) => ({
  jsonrpc: '2.0',
  id,
  method,
  params: { ...params, _meta: modernMeta },
});

describe('rule 1: only POST', () => {
  it.each(['GET', 'DELETE', 'PUT', 'PATCH', 'HEAD'])('%s is 405 with Allow: POST', async (m) => {
    const r = await run(post('', {}, m));
    expect(r.status).toBe(405);
    expect(r.headers.allow).toBe('POST');
    expect(r.body).toBeNull();
  });
});

describe('rule 2: the body is a JSON-RPC request', () => {
  it('bad JSON is 400 -32700, an array or a scalar -32600, a missing or non-string method -32600', async () => {
    expect((await run(post('{nope'))).json?.error?.code).toBe(-32700);
    expect((await run(post('{nope'))).status).toBe(400);
    for (const body of [[{ jsonrpc: '2.0', id: 1, method: 'ping' }], 1, 'null', '"x"']) {
      const r = await run(post(typeof body === 'string' ? body : JSON.stringify(body)));
      expect([r.status, r.json?.error?.code]).toEqual([400, -32600]);
    }
    for (const body of [{ id: 1 }, { id: 1, method: 5 }]) {
      const r = await run(post(body));
      expect([r.status, r.json?.error?.code, r.json?.id]).toEqual([400, -32600, 1]);
    }
  });
});

describe('rule 3: legacy (initialize, or no version in _meta)', () => {
  it('echoes a legacy version the client asked for, and falls back to 2025-11-25', async () => {
    for (const v of MCP_LEGACY_VERSIONS) {
      const r = await run(
        post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: v } }),
      );
      expect(r.json?.result).toMatchObject({
        protocolVersion: v,
        capabilities: { tools: {} },
        serverInfo: { name: 'test-app' },
        instructions: 'Be careful.',
      });
    }
    for (const v of ['2026-07-28', '1999-01-01', undefined, 5]) {
      const r = await run(
        post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: v } }),
      );
      expect(r.json?.result?.protocolVersion).toBe('2025-11-25');
    }
  });

  it('mints no session and ignores one sent', async () => {
    const r = await run(
      post(
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
        { 'mcp-session-id': 'abc' },
      ),
    );
    expect(Object.keys(r.headers).map((k) => k.toLowerCase())).not.toContain('mcp-session-id');
  });

  it('leaves out empty instructions', async () => {
    const r = await run(
      post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      side({ instructions: () => '' }),
    );
    expect(r.json?.result).not.toHaveProperty('instructions');
  });

  it('a notification is 202 with no body', async () => {
    const r = await run(post({ jsonrpc: '2.0', method: 'notifications/initialized' }));
    expect([r.status, r.body]).toEqual([202, null]);
  });

  it('answers ping, tools/list and tools/call in the legacy shapes, with no resultType', async () => {
    expect((await run(post({ jsonrpc: '2.0', id: 2, method: 'ping' }))).json?.result).toEqual({});
    const list = await run(post({ jsonrpc: '2.0', id: 3, method: 'tools/list' }));
    expect(list.json?.result).toEqual({ tools: [TOOL] });
    const call = await run(
      post({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'rename_note', arguments: { a: 1 } },
      }),
    );
    expect(call.json?.result).toEqual({
      content: [{ type: 'text', text: 'done' }],
      isError: false,
    });
    expect(calls.at(-1)).toEqual({ name: 'rename_note', args: { a: 1 } });
  });

  it('works with no MCP-Protocol-Version header at all, and an unknown method is a JSON-RPC error', async () => {
    const r = await run(post({ jsonrpc: '2.0', id: 5, method: 'tools/list' }, {}));
    expect(r.status).toBe(200);
    const bad = await run(post({ jsonrpc: '2.0', id: 6, method: 'resources/list' }));
    expect([bad.status, bad.json?.error?.code]).toEqual([200, -32601]);
  });

  it('non-object arguments are an empty object', async () => {
    await run(
      post({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'x', arguments: [1] } }),
    );
    expect(calls.at(-1)).toEqual({ name: 'x', args: {} });
  });
});

describe('rule 4: modern (2026-07-28)', () => {
  it('server/discover answers the DiscoverResult with every required field', async () => {
    const r = await run(post(modern('server/discover'), modernHeaders('server/discover')));
    expect(r.status).toBe(200);
    expect(r.json?.result).toEqual({
      resultType: 'complete',
      supportedVersions: [...MCP_MODERN_VERSIONS, ...MCP_LEGACY_VERSIONS],
      capabilities: { tools: {} },
      _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'test-app', version: '1' } },
      instructions: 'Be careful.',
      ttlMs: 0,
      cacheScope: 'private',
    });
  });

  it('tools/list answers the ListToolsResult with resultType, ttlMs and cacheScope', async () => {
    const r = await run(post(modern('tools/list'), modernHeaders('tools/list')));
    expect(r.json?.result).toEqual({
      resultType: 'complete',
      tools: [TOOL],
      ttlMs: 0,
      cacheScope: 'private',
    });
  });

  it('tools/call answers the CallToolResult, and ping a bare complete result', async () => {
    const r = await run(
      post(
        modern('tools/call', { name: 'rename_note', arguments: { x: 2 } }),
        modernHeaders('tools/call', 'rename_note'),
      ),
    );
    expect(r.json?.result).toEqual({
      resultType: 'complete',
      content: [{ type: 'text', text: 'done' }],
      isError: false,
    });
    expect(calls.at(-1)).toEqual({ name: 'rename_note', args: { x: 2 } });
    const p = await run(post(modern('ping'), modernHeaders('ping')));
    expect(p.json?.result).toEqual({ resultType: 'complete' });
  });

  it('an unsupported version is 400 -32022 with the supported list and the one asked', async () => {
    const r = await run(
      post({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: { _meta: { [META]: '1900-01-01' } },
      }),
    );
    expect(r.status).toBe(400);
    expect(r.json?.error).toMatchObject({
      code: -32022,
      data: {
        supported: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'],
        requested: '1900-01-01',
      },
    });
  });

  it('a legacy version in _meta is served as legacy, not refused', async () => {
    const r = await run(
      post({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: { _meta: { [META]: '2025-06-18' } },
      }),
    );
    expect(r.status).toBe(200);
    expect(r.json?.result).toEqual({ tools: [TOOL] });
  });

  describe('-32020: the headers mirror the body', () => {
    const code = async (req: McpHttpRequest) => {
      const r = await run(req);
      return [r.status, r.json?.error?.code];
    };
    it('a missing or different MCP-Protocol-Version', async () => {
      expect(await code(post(modern('ping'), { 'mcp-method': 'ping' }))).toEqual([400, -32020]);
      expect(
        await code(
          post(modern('ping'), { 'mcp-protocol-version': '2025-06-18', 'mcp-method': 'ping' }),
        ),
      ).toEqual([400, -32020]);
    });
    it('a missing or different Mcp-Method', async () => {
      expect(await code(post(modern('ping'), { 'mcp-protocol-version': '2026-07-28' }))).toEqual([
        400, -32020,
      ]);
      expect(await code(post(modern('ping'), modernHeaders('tools/list')))).toEqual([400, -32020]);
    });
    it('a missing or different Mcp-Name on tools/call', async () => {
      const body = modern('tools/call', { name: 'rename_note' });
      expect(await code(post(body, modernHeaders('tools/call')))).toEqual([400, -32020]);
      expect(await code(post(body, modernHeaders('tools/call', 'other')))).toEqual([400, -32020]);
      expect(await code(post(modern('tools/call', {}), modernHeaders('tools/call', 'x')))).toEqual([
        400, -32020,
      ]);
    });
    it('Mcp-Name in the =?base64?…?= form is decoded before it is compared', async () => {
      const name = 'lumière';
      const enc = `=?base64?${Buffer.from(name).toString('base64')}?=`;
      const r = await run(post(modern('tools/call', { name }), modernHeaders('tools/call', enc)));
      expect(r.status).toBe(200);
      expect(calls.at(-1)?.name).toBe(name);
      // a plain value that merely looks like the sentinel is not decoded; a badly encoded one is a mismatch
      expect(
        await code(
          post(modern('tools/call', { name }), modernHeaders('tools/call', '=?base64?!!!?=')),
        ),
      ).toEqual([400, -32020]);
    });
    it('header names are case-insensitive', async () => {
      const r = await run(
        post(modern('ping'), { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'ping' }),
      );
      expect(r.status).toBe(200);
    });
    it('a notification needs no headers', async () => {
      const r = await run(
        post({ jsonrpc: '2.0', method: 'notifications/x', params: { _meta: modernMeta } }),
      );
      expect(r.status).toBe(202);
    });
  });

  it('an unknown method is 404 with -32601', async () => {
    const r = await run(post(modern('resources/list'), modernHeaders('resources/list')));
    expect([r.status, r.json?.error?.code]).toEqual([404, -32601]);
  });
});

describe('rules 5 and 6: JSON only, and a throwing tool', () => {
  it('every answer is application/json with no-store', async () => {
    for (const req of [
      post({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      post(modern('tools/list'), modernHeaders('tools/list')),
      post('{nope'),
    ]) {
      const r = await run(req);
      expect(r.headers['content-type']).toBe('application/json');
      expect(r.headers['cache-control']).toBe('no-store');
    }
  });

  it('a callTool that throws is an isError result with fixed words and nothing of the error', async () => {
    const boom = side({
      callTool: async () => {
        throw new Error('secret detail 10.0.0.5');
      },
    });
    const legacy = await run(
      post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x' } }),
      boom,
    );
    expect(legacy.json?.result).toEqual({
      content: [{ type: 'text', text: 'The action failed on the server.' }],
      isError: true,
    });
    expect(legacy.body).not.toContain('secret');
    const m = await run(
      post(modern('tools/call', { name: 'x' }), modernHeaders('tools/call', 'x')),
      boom,
    );
    expect(m.json?.result).toMatchObject({
      isError: true,
      content: [{ text: 'The action failed on the server.' }],
    });
  });

  it('a listTools that throws is an internal error, never an empty list', async () => {
    const r = await run(
      post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      side({
        listTools: async () => {
          throw new Error('x');
        },
      }),
    );
    expect(r.json?.error).toMatchObject({ code: -32603 });
    expect(r.json?.result).toBeUndefined();
  });

  it('an unknown tool is protocol error -32602; a request id of null is -32600', async () => {
    const unknown = await run(
      post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'nope' } }),
      side({
        callTool: async (name) => {
          throw new McpUnknownTool(name);
        },
      }),
    );
    expect(unknown.json?.error).toMatchObject({ code: -32602, message: 'Unknown tool: nope' });
    const nullId = await run(post({ jsonrpc: '2.0', id: null, method: 'ping' }), side({}));
    expect(nullId.json?.error).toMatchObject({ code: -32600 });
  });

  it('sends structuredContent beside the text when the side gives it', async () => {
    const r = await run(
      post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x' } }),
      side({
        callTool: async () => ({ text: '{"n":1}', isError: false, structured: { n: 1 } }),
      }),
    );
    expect(r.json?.result).toMatchObject({ structuredContent: { n: 1 }, isError: false });
  });

  it('hands the abort signal to the side', async () => {
    const seen: AbortSignal[] = [];
    const ctl = new AbortController();
    await handleMcpHttp(
      post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x' } }),
      side({
        callTool: async (_n, _a, s) => {
          seen.push(s);
          return { text: '', isError: false };
        },
      }),
      ctl.signal,
    );
    expect(seen[0]).toBe(ctl.signal);
  });
});

describe('purity (the hosted bundle may import it)', () => {
  it('imports nothing', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('./protocol.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/^\s*import\s/m);
  });
});

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { defineAction } from '../actions/define.ts';
import { createActionRegistry } from '../actions/registry.ts';
import { createApiServer } from '../http/server.ts';
import type { Principal } from '../http/types.ts';
import { silentLogger } from '../log/logger.ts';
import { createTracer, memorySink } from '../trace/index.ts';
import { createMcpRoutes, memoryAudit, memoryGrants } from './door.ts';

/* Spans of the MCP door (SPEC HK2): the tool name comes from the registry or is `unknown`, a
   client's traceparent is a link, a throwing tool is captured once. */

const roleRank = { viewer: 0, editor: 1, admin: 2 } as Record<string, number>;
const admin: Principal = { id: 'u1', name: 'A', email: 'a@example.test', role: 'admin' };
const TRACEPARENT = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';

const actions = [
  defineAction({
    name: 'list_things',
    title: 'List things',
    description: 'Lists.',
    effect: 'read',
    role: 'viewer',
    input: { type: 'object' },
    run: async () => ({ things: ['a'] }),
  }),
  defineAction({
    name: 'explode',
    title: 'Explode',
    description: 'Throws.',
    effect: 'read',
    role: 'viewer',
    input: { type: 'object' },
    run: async () => {
      throw new Error('internal detail secret@example.test');
    },
  }),
  defineAction({
    name: 'page_only',
    title: 'Page only',
    description: 'Not for agents.',
    effect: 'read',
    role: 'viewer',
    agent: false,
    input: { type: 'object' },
    run: async () => ({}),
  }),
];

let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

async function start() {
  const sink = memorySink();
  const tracer = createTracer({ service: { name: 't' }, sinks: [sink] });
  const captures: Record<string, unknown>[] = [];
  const registry = createActionRegistry(actions, { roleRank });
  const made = createApiServer({
    routes: createMcpRoutes({
      registry,
      serverInfo: { name: 'test-app', version: '1' },
      authenticate: async (t) =>
        t === 'tok'
          ? { principal: admin, connection: { id: 'c1', clientName: 'Test client' } }
          : null,
      grants: memoryGrants(),
      audit: memoryAudit(),
      resourceMetadataUrl: 'https://app.example.test/.well-known/oauth-protected-resource',
      tracer,
      errors: { capture: (e) => void captures.push(e as unknown as Record<string, unknown>) },
    }),
    settings: { allowedOrigins: ['https://app.example.test'], publicHosts: [] },
    authenticate: async () => admin,
    log: silentLogger,
  });
  server = made;
  await new Promise<void>((r) => made.listen(0, '127.0.0.1', () => r()));
  const url = `http://127.0.0.1:${(made.address() as AddressInfo).port}/api/mcp`;
  const call = async (name: string, meta: Record<string, unknown> = {}) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer tok' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: {}, _meta: meta },
      }),
    });
    return res.json() as Promise<{ result?: { isError?: boolean }; error?: unknown }>;
  };
  return { sink, captures, call };
}

const callSpans = (sink: ReturnType<typeof memorySink>) =>
  sink.spans.filter((s) => s.name.startsWith('tools/call'));

describe('MCP door spans', () => {
  it('tools/call list_things has the semconv keys and an action span under it', async () => {
    const { sink, call } = await start();
    await call('list_things', { 'io.modelcontextprotocol/protocolVersion': '2025-06-18' });
    const [span] = callSpans(sink);
    expect(span).toMatchObject({
      name: 'tools/call list_things',
      attributes: {
        'mcp.method.name': 'tools/call',
        'gen_ai.operation.name': 'execute_tool',
        'gen_ai.tool.name': 'list_things',
        'mcp.protocol.version': '2025-06-18',
        'app.actor': 'agent',
      },
    });
    const action = sink.spans.find((s) => s.name === 'action list_things');
    expect(action?.parentSpanId).toBe(span?.spanId);
    expect(action?.attributes['app.actor']).toBe('agent');
  });

  it('a tool named like an address is `unknown`, with no attribute holding an @', async () => {
    const { sink, call } = await start();
    await call('a@b.example');
    await call('page_only');
    const spans = callSpans(sink);
    expect(spans.map((s) => s.name)).toEqual(['tools/call unknown', 'tools/call unknown']);
    for (const s of spans) {
      expect(s.attributes['gen_ai.tool.name']).toBe('unknown');
      expect(Object.values(s.attributes).some((v) => String(v).includes('@'))).toBe(false);
    }
    expect(JSON.stringify(sink.spans)).not.toContain('page_only');
  });

  it('a protocol version that is not a date is dropped', async () => {
    const { sink, call } = await start();
    await call('list_things', { 'io.modelcontextprotocol/protocolVersion': 'x@y.example' });
    const [span] = callSpans(sink);
    expect(span?.attributes['mcp.protocol.version']).toBeUndefined();
  });

  it('a _meta.traceparent is a link, never the parent', async () => {
    const { sink, call } = await start();
    await call('list_things', { traceparent: TRACEPARENT });
    await call('list_things', { traceparent: 'not-a-traceparent' });
    const [withLink, without] = callSpans(sink);
    expect(withLink?.links).toHaveLength(1);
    expect(withLink?.links[0]?.context).toMatchObject({
      traceId: '0af7651916cd43dd8448eb211c80319c',
      spanId: 'b7ad6b7169203331',
      isRemote: true,
    });
    expect(withLink?.traceId).not.toBe('0af7651916cd43dd8448eb211c80319c');
    expect(withLink?.parentSpanId).toBeNull();
    expect(without?.links).toHaveLength(0);
  });

  it('a throwing tool gives one capture, with the registered name', async () => {
    const { sink, captures, call } = await start();
    await call('explode');
    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({ source: 'action', location: 'explode' });
    expect((captures[0]?.error as Error | undefined)?.message).toContain('internal detail');
    const [span] = callSpans(sink);
    expect(span?.status).toBe('error');
    expect(JSON.stringify(sink.spans)).not.toContain('secret@example.test');
  });

  it('a refused call (unknown tool) is not captured and not a span error', async () => {
    const { sink, captures, call } = await start();
    await call('nope');
    expect(captures).toHaveLength(0);
    expect(callSpans(sink)[0]?.status).toBe('unset');
  });
});

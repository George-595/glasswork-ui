import { describe, expect, it, vi } from 'vitest';
import {
  acceptsForcedTool,
  createAnthropicClient,
  createGeminiClient,
  createLlmClient,
  createLlmService,
  isCutOff,
  isLoopbackUrl,
  type LlmClient,
  LlmError,
  type LlmStreamEvent,
  type LlmUsageRecord,
} from './index.ts';

/* A recording fetch: it keeps every request and answers from a queue. No network. */
interface Recorded {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}
function recorder(replies: Array<Response | (() => Response)>) {
  const calls: Recorded[] = [];
  const queue = [...replies];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    const next = queue.shift();
    if (!next) throw new Error('no reply queued');
    return typeof next === 'function' ? next() : next;
  }) as typeof fetch;
  return { calls, fetchImpl };
}
const json = (v: unknown): Response =>
  new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
function sse(events: Array<{ event?: string; data: unknown }>, cut?: string): Response {
  const text =
    events
      .map((e) => `${e.event ? `event: ${e.event}\n` : ''}data: ${JSON.stringify(e.data)}\n\n`)
      .join('') + (cut ?? '');
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
async function collect(source: AsyncIterable<LlmStreamEvent>): Promise<LlmStreamEvent[]> {
  const out: LlmStreamEvent[] = [];
  for await (const e of source) out.push(e);
  return out;
}

const MESSAGE = {
  model: 'claude-sonnet-5-5',
  stop_reason: 'end_turn',
  content: [{ type: 'text', text: 'hi' }],
  usage: {
    input_tokens: 10,
    output_tokens: 4,
    cache_creation_input_tokens: 100,
    cache_read_input_tokens: 50,
  },
};
const anthropic = (fetchImpl: typeof fetch, extra: Record<string, unknown> = {}) =>
  createAnthropicClient({ apiKey: 'k-secret', model: 'claude-sonnet-5-5', fetchImpl, ...extra });
const gemini = (fetchImpl: typeof fetch, extra: Record<string, unknown> = {}) =>
  createGeminiClient({ apiKey: 'g-secret', model: 'gemini-x', fetchImpl, ...extra });
const ask = { messages: [{ role: 'user' as const, content: 'q' }] };

describe('anthropic request fields', () => {
  it('distinguishes caller cancellation from a provider timeout on complete()', async () => {
    const controller = new AbortController();
    const client = anthropic(async (_url, init) => {
      if (controller.signal.aborted) init?.signal?.throwIfAborted();
      throw new DOMException('timed out', 'TimeoutError');
    });
    await expect(client.complete(ask)).rejects.toMatchObject({ code: 'timeout' });
    controller.abort();
    await expect(client.complete(ask, { signal: controller.signal })).rejects.toMatchObject({
      code: 'aborted',
    });
  });

  it('effort and jsonSchema go in output_config', async () => {
    const r = recorder([json(MESSAGE), json(MESSAGE)]);
    const schema = { type: 'object', properties: { a: { type: 'string' } } };
    await anthropic(r.fetchImpl).complete({ ...ask, effort: 'high', jsonSchema: schema });
    await anthropic(r.fetchImpl).complete({ ...ask, effort: 'low' });
    expect(r.calls[0]?.body.output_config).toEqual({
      effort: 'high',
      format: { type: 'json_schema', schema },
    });
    expect(r.calls[1]?.body.output_config).toEqual({ effort: 'low' });
  });

  it('sends none of the optional fields unless asked', async () => {
    const r = recorder([json(MESSAGE)]);
    await anthropic(r.fetchImpl).complete({ ...ask, system: 's' });
    const body = r.calls[0]?.body ?? {};
    expect(body.system).toBe('s');
    for (const k of ['output_config', 'cache_control', 'tool_choice'])
      expect(body).not.toHaveProperty(k);
  });

  it('cacheSystem makes the system prompt a cache breakpoint block', async () => {
    const r = recorder([json(MESSAGE)]);
    await anthropic(r.fetchImpl).complete({ ...ask, system: 'rules', cacheSystem: true });
    expect(r.calls[0]?.body.system).toEqual([
      { type: 'text', text: 'rules', cache_control: { type: 'ephemeral' } },
    ]);
  });

  it('cache sets the top-level cache_control, with an optional ttl', async () => {
    const r = recorder([json(MESSAGE), json(MESSAGE)]);
    await anthropic(r.fetchImpl).complete({ ...ask, cache: true });
    await anthropic(r.fetchImpl).complete({ ...ask, cache: { ttl: '1h' } });
    expect(r.calls[0]?.body.cache_control).toEqual({ type: 'ephemeral' });
    expect(r.calls[1]?.body.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
  });

  const PICK = { name: 'pick', description: 'd', inputSchema: { type: 'object' } };
  const PICKED = {
    ...MESSAGE,
    stop_reason: 'tool_use',
    content: [{ type: 'tool_use', id: 't1', name: 'pick', input: { a: 1 } }],
  };

  it('forceTool sets tool_choice on a model that accepts a forced tool', async () => {
    for (const model of ['claude-haiku-5-5', 'claude-opus-5', 'claude-sonnet-4-6']) {
      const r = recorder([json(PICKED)]);
      await anthropic(r.fetchImpl, { model }).complete({
        ...ask,
        tools: [PICK],
        forceTool: 'pick',
      });
      expect(r.calls[0]?.body.tool_choice).toEqual({ type: 'tool', name: 'pick' });
      expect(r.calls[0]?.body.messages).toEqual([{ role: 'user', content: 'q' }]);
    }
  });

  it('forceTool asks by name on the 5.5 and 5.6 models, which 400 on a forced tool', async () => {
    for (const model of [
      'claude-sonnet-5-5',
      'claude-opus-5-6',
      'claude-sonnet-5-6',
      'claude-fable-5-2',
    ]) {
      const r = recorder([json(PICKED)]);
      const out = await anthropic(r.fetchImpl, { model }).complete({
        ...ask,
        tools: [PICK],
        forceTool: 'pick',
      });
      expect(r.calls[0]?.body.tool_choice).toEqual({
        type: 'auto',
        disable_parallel_tool_use: true,
      });
      expect(r.calls[0]?.body.messages).toEqual([
        { role: 'user', content: 'q' },
        { role: 'system', content: 'Reply by calling the pick tool, once, and nothing else.' },
      ]);
      expect(out.toolCalls?.[0]?.name).toBe('pick');
    }
  });

  it('acceptsForcedTool knows the ids, dated and [1m] forms included', () => {
    for (const id of [
      'claude-opus-5',
      'claude-opus-5-20260101',
      'claude-haiku-5-5',
      'claude-fable-5',
      'claude-sonnet-4-6',
    ])
      expect(acceptsForcedTool(id)).toBe(true);
    for (const id of [
      'claude-opus-5-5',
      'claude-opus-5-5[1m]',
      'claude-sonnet-5-5-20260101',
      'claude-opus-5-6',
      'claude-sonnet-5-6',
      'claude-fable-5-1',
      'claude-fable-5-2',
      'claude-opus-6',
      'claude-sonnet-6-1',
    ])
      expect(acceptsForcedTool(id)).toBe(false);
  });

  it('a reply that calls another tool besides the forced one is a bad_response', async () => {
    const both = {
      ...PICKED,
      content: [
        { type: 'tool_use', id: 't0', name: 'other', input: {} },
        { type: 'tool_use', id: 't1', name: 'pick', input: {} },
      ],
    };
    const r = recorder([json(both)]);
    const client = anthropic(r.fetchImpl, { model: 'claude-sonnet-5-6' });
    await expect(
      client.complete({ ...ask, tools: [PICK], forceTool: 'pick' }),
    ).rejects.toMatchObject({
      code: 'bad_response',
    });
    expect(r.calls[0]?.body.tool_choice).toEqual({ type: 'auto', disable_parallel_tool_use: true });
  });

  it('stream() with forceTool fails when the forced call never comes, and keeps the usage', async () => {
    const seen: LlmUsageRecord[] = [];
    const r = recorder([
      sse([
        { data: { type: 'message_start', message: { model: 'm', usage: { input_tokens: 9 } } } },
        {
          data: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'no' },
          },
        },
        {
          data: {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 2 },
          },
        },
        { data: { type: 'message_stop' } },
      ]),
    ]);
    const client = anthropic(r.fetchImpl, {
      model: 'claude-opus-5-6',
      onUsage: (u: LlmUsageRecord) => seen.push(u),
    });
    await expect(
      collect(client.stream({ ...ask, tools: [PICK], forceTool: 'pick' })),
    ).rejects.toMatchObject({
      code: 'bad_response',
    });
    expect(seen[0]).toMatchObject({ ok: false, usage: { inputTokens: 9 } });
  });

  it('dated and [1m] ids of a fallback model get fallbacks too', async () => {
    for (const model of ['claude-sonnet-5-5-20260101', 'claude-opus-5-6[1m]', 'claude-fable-5-2']) {
      const r = recorder([json(MESSAGE)]);
      await anthropic(r.fetchImpl, { model }).complete(ask);
      expect(r.calls[0]?.body.fallbacks).toBe('default');
    }
  });

  it('a reply with tool calls but not the forced one is a bad_response that keeps its usage', async () => {
    const seen: LlmUsageRecord[] = [];
    const other = {
      ...PICKED,
      content: [{ type: 'tool_use', id: 't0', name: 'other', input: {} }],
    };
    const r = recorder([json(other)]);
    const client = anthropic(r.fetchImpl, {
      model: 'claude-opus-5-6',
      onUsage: (u: LlmUsageRecord) => seen.push(u),
    });
    await expect(
      client.complete({ ...ask, tools: [PICK], forceTool: 'pick' }),
    ).rejects.toMatchObject({
      code: 'bad_response',
    });
    expect(seen[0]).toMatchObject({
      ok: false,
      model: 'claude-sonnet-5-5',
      usage: { inputTokens: 10 },
    });
  });

  it('a reply without the forced tool call is a bad_response that keeps its usage', async () => {
    const seen: LlmUsageRecord[] = [];
    const r = recorder([json(MESSAGE)]);
    const client = anthropic(r.fetchImpl, {
      model: 'claude-opus-5-6',
      onUsage: (u: LlmUsageRecord) => seen.push(u),
    });
    await expect(
      client.complete({ ...ask, tools: [PICK], forceTool: 'pick' }),
    ).rejects.toMatchObject({
      code: 'bad_response',
    });
    expect(seen[0]).toMatchObject({ ok: false, usage: { inputTokens: 10 } });
  });

  it('the 5.6 models get server-side fallbacks', async () => {
    for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6']) {
      const r = recorder([json(MESSAGE)]);
      await anthropic(r.fetchImpl, { model }).complete(ask);
      expect(r.calls[0]?.body.fallbacks).toBe('default');
    }
  });

  it('schema_enforcement_failed is a bad_response: no text or tool calls are used', async () => {
    const seen: LlmUsageRecord[] = [];
    const failed = { ...PICKED, stop_reason: 'schema_enforcement_failed' };
    const r = recorder([json(failed)]);
    const client = anthropic(r.fetchImpl, {
      model: 'claude-sonnet-5-6',
      onUsage: (u: LlmUsageRecord) => seen.push(u),
    });
    await expect(client.complete({ ...ask, jsonSchema: { type: 'object' } })).rejects.toMatchObject(
      {
        code: 'bad_response',
        message: 'The reply did not match the schema',
      },
    );
    expect(seen[0]).toMatchObject({ ok: false, usage: { inputTokens: 10 } });
  });

  it('a schema reply cut off at max_tokens is a bad_response; plain text passes with its stopReason', async () => {
    const seen: LlmUsageRecord[] = [];
    const cut = { ...PICKED, stop_reason: 'max_tokens' };
    const r = recorder([json(cut), json({ ...MESSAGE, stop_reason: 'max_tokens' })]);
    const client = anthropic(r.fetchImpl, { onUsage: (u: LlmUsageRecord) => seen.push(u) });
    await expect(client.complete({ ...ask, jsonSchema: { type: 'object' } })).rejects.toMatchObject(
      { code: 'bad_response', message: 'The reply was cut off at the token limit' },
    );
    expect(seen[0]).toMatchObject({ ok: false });
    const plain = await client.complete(ask);
    expect(plain.stopReason).toBe('max_tokens');
    expect(isCutOff(plain.stopReason)).toBe(true);
    expect(isCutOff('end_turn')).toBe(false);
    expect(isCutOff('MAX_TOKENS')).toBe(true);
  });

  it('schema_enforcement_failed ends a stream with a bad_response', async () => {
    const seen: LlmUsageRecord[] = [];
    const r = recorder([
      sse([
        { data: { type: 'message_start', message: { model: 'm', usage: { input_tokens: 7 } } } },
        {
          data: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: '{"a":' },
          },
        },
        {
          data: {
            type: 'message_delta',
            delta: { stop_reason: 'schema_enforcement_failed' },
            usage: { output_tokens: 3 },
          },
        },
        { data: { type: 'message_stop' } },
      ]),
    ]);
    await expect(
      collect(
        anthropic(r.fetchImpl, { onUsage: (u: LlmUsageRecord) => seen.push(u) }).stream({
          ...ask,
          jsonSchema: { type: 'object' },
        }),
      ),
    ).rejects.toMatchObject({ code: 'bad_response' });
    expect(seen[0]).toMatchObject({ ok: false, usage: { inputTokens: 7 } });
  });

  it('a tool call cut off at max_tokens is dropped; the text and done still come', async () => {
    const half = (stop: string) =>
      sse([
        { data: { type: 'message_start', message: { model: 'm', usage: { input_tokens: 7 } } } },
        {
          data: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'Half' },
          },
        },
        {
          data: {
            type: 'content_block_start',
            index: 1,
            content_block: { type: 'tool_use', id: 't1', name: 'pick' },
          },
        },
        {
          data: {
            type: 'content_block_delta',
            index: 1,
            delta: { type: 'input_json_delta', partial_json: '{"a":"un' },
          },
        },
        { data: { type: 'content_block_stop', index: 1 } },
        {
          data: {
            type: 'message_delta',
            delta: { stop_reason: stop },
            usage: { output_tokens: 9 },
          },
        },
        { data: { type: 'message_stop' } },
      ]);
    const events = await collect(anthropic(recorder([half('max_tokens')]).fetchImpl).stream(ask));
    expect(events.map((e) => e.type)).toEqual(['text', 'done']);
    expect(events.at(-1)).toMatchObject({ stopReason: 'max_tokens' });
    // the same broken input under any other stop is still an error
    await expect(
      collect(anthropic(recorder([half('tool_use')]).fetchImpl).stream(ask)),
    ).rejects.toMatchObject({ code: 'bad_response' });
  });

  it('images become base64 image blocks', async () => {
    const r = recorder([json(MESSAGE)]);
    await anthropic(r.fetchImpl).complete({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', mediaType: 'image/png', data: 'QUJD' },
            { type: 'text', text: 'what?' },
          ],
        },
      ],
    });
    const messages = r.calls[0]?.body.messages as Array<{ content: unknown[] }>;
    expect(messages[0]?.content[0]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'QUJD' },
    });
  });
});

describe('usage and onUsage', () => {
  it('complete() returns cache token counts and calls onUsage', async () => {
    const seen: LlmUsageRecord[] = [];
    const r = recorder([json(MESSAGE)]);
    const res = await anthropic(r.fetchImpl, {
      onUsage: (u: LlmUsageRecord) => seen.push(u),
    }).complete(ask);
    expect(res.usage).toEqual({
      inputTokens: 10,
      outputTokens: 4,
      cacheCreationInputTokens: 100,
      cacheReadInputTokens: 50,
    });
    expect(seen).toEqual([
      {
        provider: 'anthropic',
        model: 'claude-sonnet-5-5',
        usage: res.usage,
        stopReason: 'end_turn',
        streamed: false,
        ok: true,
      },
    ]);
  });

  it('a hook that throws does not fail the call', async () => {
    const r = recorder([json(MESSAGE)]);
    const hook = vi.fn<() => void>(() => {
      throw new Error('boom');
    });
    await expect(anthropic(r.fetchImpl, { onUsage: hook }).complete(ask)).resolves.toBeDefined();
    expect(hook).toHaveBeenCalledOnce();
  });

  it('a finished stream reports its usage with cache counts', async () => {
    const seen: LlmUsageRecord[] = [];
    const r = recorder([
      sse([
        {
          data: {
            type: 'message_start',
            message: { model: 'm', usage: { input_tokens: 8, cache_read_input_tokens: 20 } },
          },
        },
        {
          data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'a' } },
        },
        {
          data: {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 3 },
          },
        },
        { data: { type: 'message_stop' } },
      ]),
    ]);
    const events = await collect(
      anthropic(r.fetchImpl, { onUsage: (u: LlmUsageRecord) => seen.push(u) }).stream(ask),
    );
    expect(events.at(-1)).toEqual({
      type: 'done',
      model: 'm',
      stopReason: 'end_turn',
      usage: { inputTokens: 8, outputTokens: 3, cacheReadInputTokens: 20 },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ streamed: true, ok: true });
  });

  it('keeps the usage of an anthropic stream that fails part-way (it was billed)', async () => {
    const seen: LlmUsageRecord[] = [];
    const r = recorder([
      sse([
        { data: { type: 'message_start', message: { model: 'm', usage: { input_tokens: 40 } } } },
        {
          data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'a' } },
        },
        { event: 'error', data: { type: 'error', error: { message: 'overloaded k-secret' } } },
      ]),
    ]);
    const client = anthropic(r.fetchImpl, { onUsage: (u: LlmUsageRecord) => seen.push(u) });
    let caught: unknown;
    try {
      await collect(client.stream(ask));
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(LlmError);
    const err = caught as LlmError;
    expect(err.usage).toEqual({ inputTokens: 40 });
    expect(err.message).not.toContain('k-secret');
    expect(seen).toEqual([
      { provider: 'anthropic', model: 'm', usage: { inputTokens: 40 }, streamed: true, ok: false },
    ]);
  });

  it('keeps usage when the stream is cut off without a message_stop', async () => {
    const seen: LlmUsageRecord[] = [];
    const r = recorder([
      sse([
        { data: { type: 'message_start', message: { model: 'm', usage: { input_tokens: 5 } } } },
      ]),
    ]);
    const client = anthropic(r.fetchImpl, { onUsage: (u: LlmUsageRecord) => seen.push(u) });
    await expect(collect(client.stream(ask))).rejects.toMatchObject({
      code: 'bad_response',
      usage: { inputTokens: 5 },
    });
    expect(seen[0]).toMatchObject({ ok: false, usage: { inputTokens: 5 } });
  });

  it('reports usage when the consumer stops reading early', async () => {
    const seen: LlmUsageRecord[] = [];
    const r = recorder([
      sse([
        { data: { type: 'message_start', message: { model: 'm', usage: { input_tokens: 6 } } } },
        {
          data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'a' } },
        },
        {
          data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'b' } },
        },
        { data: { type: 'message_stop' } },
      ]),
    ]);
    const client = anthropic(r.fetchImpl, { onUsage: (u: LlmUsageRecord) => seen.push(u) });
    for await (const e of client.stream(ask)) {
      if (e.type === 'text') break;
    }
    expect(seen).toEqual([
      { provider: 'anthropic', model: 'm', usage: { inputTokens: 6 }, streamed: true, ok: false },
    ]);
  });

  it('a refusal on complete() still reports the billed usage', async () => {
    const seen: LlmUsageRecord[] = [];
    const r = recorder([json({ ...MESSAGE, stop_reason: 'refusal', content: [] })]);
    const client = anthropic(r.fetchImpl, { onUsage: (u: LlmUsageRecord) => seen.push(u) });
    await expect(client.complete(ask)).rejects.toMatchObject({ code: 'refusal' });
    expect(seen[0]).toMatchObject({ ok: false, usage: { inputTokens: 10 } });
  });
});

describe('gemini request fields', () => {
  const REPLY = {
    candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, cachedContentTokenCount: 2 },
  };

  it('jsonSchema, forceTool and images map to the Gemini fields', async () => {
    const r = recorder([json(REPLY)]);
    const schema = { type: 'object' };
    const tool = { name: 'pick', description: 'd', inputSchema: { type: 'object' } };
    await gemini(r.fetchImpl).complete({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', mediaType: 'image/jpeg', data: 'QUJD' },
            { type: 'text', text: 'x' },
          ],
        },
      ],
      jsonSchema: schema,
      tools: [tool],
      forceTool: 'pick',
      effort: 'high',
      cacheSystem: true,
    });
    const body = r.calls[0]?.body ?? {};
    expect(body.generationConfig).toMatchObject({
      responseMimeType: 'application/json',
      responseJsonSchema: schema,
    });
    expect(body.toolConfig).toEqual({
      functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['pick'] },
    });
    const contents = body.contents as Array<{ parts: unknown[] }>;
    expect(contents[0]?.parts[0]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } });
    expect(JSON.stringify(body)).not.toContain('cache_control');
    expect(JSON.stringify(body)).not.toContain('effort');
  });

  it('keeps the key in a header, never the URL, and reports cached tokens', async () => {
    const seen: LlmUsageRecord[] = [];
    const r = recorder([json(REPLY)]);
    const res = await gemini(r.fetchImpl, {
      onUsage: (u: LlmUsageRecord) => seen.push(u),
    }).complete(ask);
    expect(r.calls[0]?.url).not.toContain('g-secret');
    expect(r.calls[0]?.headers['x-goog-api-key']).toBe('g-secret');
    expect(res.usage).toEqual({ inputTokens: 5, outputTokens: 3, cacheReadInputTokens: 2 });
    expect(seen[0]).toMatchObject({ provider: 'gemini', streamed: false, ok: true });
  });

  it('counts thinking tokens as output, which is how they are billed', async () => {
    const usageMetadata = {
      promptTokenCount: 5,
      candidatesTokenCount: 100,
      thoughtsTokenCount: 2000,
    };
    const r = recorder([json({ ...REPLY, usageMetadata })]);
    const res = await gemini(r.fetchImpl).complete(ask);
    expect(res.usage).toEqual({ inputTokens: 5, outputTokens: 2100 });
  });

  it('keeps the usage of a gemini stream that fails part-way', async () => {
    const seen: LlmUsageRecord[] = [];
    const r = recorder([
      sse([
        {
          data: {
            candidates: [{ content: { parts: [{ text: 'a' }] } }],
            usageMetadata: { promptTokenCount: 9 },
          },
        },
        { data: { error: { message: 'quota g-secret' } } },
      ]),
    ]);
    const client = gemini(r.fetchImpl, { onUsage: (u: LlmUsageRecord) => seen.push(u) });
    const err = await collect(client.stream(ask)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect((err as LlmError).usage).toEqual({ inputTokens: 9 });
    expect((err as LlmError).message).not.toContain('g-secret');
    expect(seen[0]).toMatchObject({ ok: false, streamed: true, usage: { inputTokens: 9 } });
  });

  it('complete() keeps the billed usage on a safety refusal and on an unusable body', async () => {
    const bodies = [
      {
        candidates: [{ finishReason: 'SAFETY' }],
        usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 1 },
      },
      { candidates: [], usageMetadata: { promptTokenCount: 4 } },
      { promptFeedback: { blockReason: 'OTHER' }, usageMetadata: { promptTokenCount: 3 } },
    ];
    const usages = [{ inputTokens: 7, outputTokens: 1 }, { inputTokens: 4 }, { inputTokens: 3 }];
    const codes = ['refusal', 'bad_response', 'refusal'];
    for (const [i, body] of bodies.entries()) {
      const seen: LlmUsageRecord[] = [];
      const r = recorder([json(body)]);
      const client = gemini(r.fetchImpl, { onUsage: (u: LlmUsageRecord) => seen.push(u) });
      const err = await client.complete(ask).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LlmError);
      expect((err as LlmError).code).toBe(codes[i]);
      expect((err as LlmError).usage).toEqual(usages[i]);
      expect(seen).toEqual([
        { provider: 'gemini', model: 'gemini-x', usage: usages[i], streamed: false, ok: false },
      ]);
    }
  });
});

describe('test-environment guard', () => {
  it('refuses a non-loopback base with no injected fetch under NODE_ENV=test', () => {
    expect(process.env.NODE_ENV).toBe('test');
    expect(() => createAnthropicClient({ apiKey: 'k', model: 'm' })).toThrow(/loopback/);
    expect(() =>
      createGeminiClient({ apiKey: 'k', model: 'm', baseUrl: 'https://example.com' }),
    ).toThrow(LlmError);
  });

  it('allows a loopback base, or any base with an injected fetch', () => {
    expect(() =>
      createAnthropicClient({ apiKey: 'k', model: 'm', baseUrl: 'http://127.0.0.1:9999' }),
    ).not.toThrow();
    expect(() =>
      createGeminiClient({ apiKey: 'k', model: 'm', baseUrl: 'http://localhost:1/' }),
    ).not.toThrow();
    expect(() =>
      createAnthropicClient({
        apiKey: 'k',
        model: 'm',
        fetchImpl: (async () => json({})) as typeof fetch,
      }),
    ).not.toThrow();
  });

  it('knows loopback hosts', () => {
    expect(isLoopbackUrl('http://[::1]:80')).toBe(true);
    expect(isLoopbackUrl('http://127.5.5.5')).toBe(true);
    expect(isLoopbackUrl('http://localhost.evil.com')).toBe(false);
    expect(isLoopbackUrl('not a url')).toBe(false);
  });
});

describe('createLlmClient and createLlmService', () => {
  const cfg = {
    timeoutMs: 1000,
    anthropic: { apiKey: 'k', model: 'claude-sonnet-5-5', fallbacks: 'off' as const },
    gemini: { apiKey: undefined, model: 'g' },
  };

  it('throws a config error for a provider with no key', () => {
    expect(() =>
      createLlmClient('gemini', cfg, { fetchImpl: (async () => json({})) as typeof fetch }),
    ).toThrow(expect.objectContaining({ code: 'config' }));
  });

  it('passes onUsage through the factory', async () => {
    const seen: LlmUsageRecord[] = [];
    const r = recorder([json(MESSAGE)]);
    await createLlmClient('anthropic', cfg, {
      fetchImpl: r.fetchImpl,
      onUsage: (u) => seen.push(u),
    }).complete(ask);
    expect(seen).toHaveLength(1);
  });

  it('available() is false without a key; every request field reaches the client', async () => {
    const complete = vi.fn<LlmClient<'local' | 'remote'>['complete']>(async () => ({
      text: '',
      provider: 'local' as const,
      model: 'm',
      stopReason: 'x',
    }));
    // An app types its own provider names.
    type P = 'local' | 'remote';
    const client: LlmClient<P> = {
      provider: 'local',
      model: 'm',
      complete,
      stream: () => ({}) as never,
    };
    const svc = createLlmService<P>({
      defaultProvider: 'local',
      getClient: (p) => {
        if (p === 'remote') throw new LlmError('config', 'remote', 'no key');
        return client;
      },
    });
    expect(svc.available()).toBe(true);
    await svc.complete({ ...ask, effort: 'low', forceTool: 't', cache: true, provider: 'local' });
    expect(complete).toHaveBeenCalledWith(
      { ...ask, effort: 'low', forceTool: 't', cache: true },
      undefined,
    );
    expect(
      createLlmService<P>({
        defaultProvider: 'remote',
        getClient: () => {
          throw new LlmError('config', 'remote', 'no key');
        },
      }).available(),
    ).toBe(false);
  });
});

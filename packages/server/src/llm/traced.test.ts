import { describe, expect, it } from 'vitest';
import { memorySink } from '../trace/sinks.ts';
import { createTracer } from '../trace/tracer.ts';
import {
  createAnthropicClient,
  createGeminiClient,
  createLlmClient,
  type LlmClient,
  type LlmStreamEvent,
} from './index.ts';

const make = () => {
  const sink = memorySink();
  return { sink, tracer: createTracer({ service: { name: 'test' }, sinks: [sink] }) };
};
const json = (v: unknown, status = 200): Response =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
function sse(events: unknown[]): Response {
  const text = events.map((d) => `data: ${JSON.stringify(d)}\n\n`).join('');
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
const fetchOf = (reply: () => Response): typeof fetch => (async () => reply()) as typeof fetch;
const SECRET = 'my-secret-prompt-with-a@b.example';
const ask = { messages: [{ role: 'user' as const, content: SECRET }], system: SECRET };
async function drain(source: AsyncIterable<LlmStreamEvent>): Promise<void> {
  for await (const _ of source) void _;
}
const anthropic = (reply: () => Response, tracer: ReturnType<typeof make>['tracer'] | undefined) =>
  createAnthropicClient({
    apiKey: 'k',
    model: 'claude-sonnet-5-5',
    fetchImpl: fetchOf(reply),
    ...(tracer ? { tracer } : {}),
  });

describe('createLlmClient passes the tracer through', () => {
  const cfg = {
    timeoutMs: 1000,
    anthropic: { apiKey: 'k', model: 'claude-sonnet-5-5', fallbacks: 'off' as const },
    gemini: { apiKey: 'k', model: 'gemini-flash-latest' },
  };
  const reply = () =>
    json({
      model: 'claude-sonnet-5-5',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'x' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  it('anthropic: a span per call when a tracer is given, none otherwise', async () => {
    const { sink, tracer } = make();
    await createLlmClient('anthropic', cfg, { fetchImpl: fetchOf(reply), tracer }).complete(ask);
    expect(sink.spans.map((s) => s.name)).toEqual(['chat claude-sonnet-5-5']);
    const quiet = make();
    await createLlmClient('anthropic', cfg, { fetchImpl: fetchOf(reply) }).complete(ask);
    expect(quiet.sink.spans).toHaveLength(0);
  });
  it('gemini: a span per call when a tracer is given', async () => {
    const { sink, tracer } = make();
    const gem = () =>
      json({
        candidates: [{ content: { parts: [{ text: 'x' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
      });
    await createLlmClient('gemini', cfg, { fetchImpl: fetchOf(gem), tracer }).complete(ask);
    expect(sink.spans).toHaveLength(1);
    expect(sink.spans[0]?.attributes['gen_ai.provider.name']).toBe('gemini');
  });
});

describe('model-call spans', () => {
  it('complete: one client span with model and token counts, and no prompt anywhere', async () => {
    const { sink, tracer } = make();
    const client = anthropic(
      () =>
        json({
          model: 'claude-sonnet-5-5-20260101',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'reply with a@b.example' }],
          usage: { input_tokens: 10, output_tokens: 4 },
        }),
      tracer,
    );
    await client.complete({ ...ask, tools: [{ name: 't', description: SECRET, inputSchema: {} }] });
    expect(sink.spans).toHaveLength(1);
    expect(sink.spans[0]).toMatchObject({
      name: 'chat claude-sonnet-5-5',
      kind: 'client',
      status: 'unset',
      attributes: {
        'gen_ai.operation.name': 'chat',
        'gen_ai.provider.name': 'anthropic',
        'gen_ai.request.model': 'claude-sonnet-5-5',
        'gen_ai.response.model': 'claude-sonnet-5-5-20260101',
        'gen_ai.usage.input_tokens': 10,
        'gen_ai.usage.output_tokens': 4,
      },
    });
    expect(JSON.stringify(sink.spans)).not.toMatch(/a@b\.example|secret-prompt|reply with/);
  });

  it('is a child of the active span', async () => {
    const { sink, tracer } = make();
    const client = anthropic(
      () => json({ content: [], stop_reason: 'end_turn', usage: { input_tokens: 1 } }),
      tracer,
    );
    await tracer.startActiveSpan('POST /chat', { kind: 'server' }, async (root) => {
      await client.complete(ask);
      expect(sink.spans[0]?.parentSpanId).toBe(root.spanContext().spanId);
    });
  });

  it('a request model with unsafe characters is cleaned in the span name', async () => {
    const { sink, tracer } = make();
    const client = anthropic(() => json({ content: [], usage: {} }), tracer);
    await client.complete({ ...ask, model: 'bad model@x.example' });
    expect(sink.spans[0]?.name).toBe('chat');
  });

  it('an HTTP failure ends the span with status error and the error type, not the message', async () => {
    const { sink, tracer } = make();
    const client = anthropic(() => json({ error: { message: `bad ${SECRET}` } }, 500), tracer);
    await expect(client.complete(ask)).rejects.toThrow(/HTTP|bad|500/i);
    expect(sink.spans[0]?.status).toBe('error');
    expect(String(sink.spans[0]?.attributes['error.type'])).toMatch(/^LlmError/);
    expect(JSON.stringify(sink.spans)).not.toContain('a@b.example');
  });

  it('a stream ends its span with the model and usage of its done event', async () => {
    const { sink, tracer } = make();
    const client = anthropic(
      () =>
        sse([
          { type: 'message_start', message: { model: 'm-1', usage: { input_tokens: 8 } } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: SECRET } },
          {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 3 },
          },
          { type: 'message_stop' },
        ]),
      tracer,
    );
    await drain(client.stream(ask));
    expect(sink.spans).toHaveLength(1);
    expect(sink.spans[0]?.attributes).toMatchObject({
      'gen_ai.response.model': 'm-1',
      'gen_ai.usage.input_tokens': 8,
      'gen_ai.usage.output_tokens': 3,
    });
    expect(JSON.stringify(sink.spans)).not.toContain('a@b.example');
  });

  it('a stream that fails part-way ends its span with status error and the usage it had', async () => {
    const { sink, tracer } = make();
    const client = anthropic(
      () =>
        sse([
          { type: 'message_start', message: { model: 'm-1', usage: { input_tokens: 40 } } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'a' } },
          { type: 'error', error: { message: `overloaded ${SECRET}` } },
        ]),
      tracer,
    );
    await expect(drain(client.stream(ask))).rejects.toThrow(/./);
    expect(sink.spans).toHaveLength(1);
    expect(sink.spans[0]?.status).toBe('error');
    expect(sink.spans[0]?.attributes).toMatchObject({ 'gen_ai.usage.input_tokens': 40 });
    expect(JSON.stringify(sink.spans)).not.toContain('a@b.example');
  });

  it('a consumer that stops reading early still ends the span, once', async () => {
    const { sink, tracer } = make();
    const client = anthropic(
      () =>
        sse([
          { type: 'message_start', message: { model: 'm', usage: { input_tokens: 5 } } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'a' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'b' } },
          { type: 'message_stop' },
        ]),
      tracer,
    );
    for await (const _ of client.stream(ask)) {
      void _;
      break;
    }
    // the usage of an abandoned stream is known only to the client's own onUsage hook
    expect(sink.spans).toHaveLength(1);
    expect(sink.spans[0]?.status).toBe('unset');
  });

  it('gemini: one span with provider gemini and token counts', async () => {
    const { sink, tracer } = make();
    const client: LlmClient<'gemini'> = createGeminiClient({
      apiKey: 'g',
      model: 'gemini-x',
      fetchImpl: fetchOf(() =>
        json({
          candidates: [{ content: { parts: [{ text: SECRET }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3 },
        }),
      ),
      tracer,
    });
    await client.complete(ask);
    expect(sink.spans[0]).toMatchObject({
      name: 'chat gemini-x',
      attributes: {
        'gen_ai.provider.name': 'gemini',
        'gen_ai.usage.input_tokens': 5,
        'gen_ai.usage.output_tokens': 3,
      },
    });
    expect(JSON.stringify(sink.spans)).not.toContain('a@b.example');
  });

  it('without a tracer nothing is wrapped and nothing is recorded', async () => {
    const client = anthropic(() => json({ content: [], usage: {} }), undefined);
    await expect(client.complete(ask)).resolves.toBeDefined();
  });
});

import {
  DEFAULT_MAX_TOKENS,
  DEFAULT_TIMEOUT_MS,
  hasUsage,
  httpErrorMessage,
  isRecord,
  jsonData,
  numberOrUndefined,
  postJson,
  postStream,
  reportUsage,
  resolveTransport,
  traceClient,
  truncate,
} from './http.ts';
import {
  type LlmBlock,
  type LlmClient,
  type LlmClientOptions,
  type LlmCompleteRequest,
  type LlmCompleteResult,
  LlmError,
  type LlmMessage,
  type LlmStreamEvent,
  type LlmToolCall,
  type LlmUsage,
} from './types.ts';

export type AnthropicFallbacks = 'default' | 'off';

export interface AnthropicClientOptions extends LlmClientOptions {
  fallbacks?: AnthropicFallbacks;
}

/* The wire format follows the public Messages API reference:
   https://platform.claude.com/docs/en/api/messages (output_config.effort and .format,
   top-level and system-block cache_control, tool_choice, image sources, cache token usage). */
const PROVIDER = 'anthropic' as const;
const ANTHROPIC_VERSION = '2023-06-01';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/* The models that accept `fallbacks: "default"`. Any other model (Haiku has
   no fallback; older models predate the scalar form) would get a 400. */
const FALLBACK_MODELS = new Set([
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-opus-5-6',
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-6',
  'claude-sonnet-5-5',
]);
/* `claude-opus-5-5[1m]` and `claude-sonnet-5-5-20260101` are the same model for these lists. */
const baseModel = (model: string): string =>
  model.replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '');

/* Models that return a 400 for a forced `tool_choice` (`any` or `tool`): Fable and Mythos 5.1
   and later, Opus and Sonnet 5.5 and later (later majors too). For them `forceTool` becomes `auto` plus a
   mid-conversation system message naming the tool, and a reply without that call is an error. */
const NO_FORCED_TOOL =
  /^claude-(?:(?:fable|mythos)-(?:5-(?:[1-9]|\d\d)|(?:[6-9]|\d\d)(?:-\d+)?)|(?:opus|sonnet)-(?:5-(?:[5-9]|\d\d)|(?:[6-9]|\d\d)(?:-\d+)?))(?:$|[-@[])/;
export function acceptsForcedTool(model: string): boolean {
  return !NO_FORCED_TOOL.test(model);
}

/* Raw fetch against the Messages API. Never sends temperature or thinking:
   the 5.5 and 5.6 models reject both with a 400 (thinking is always on). */
export function createAnthropicClient(o: AnthropicClientOptions): LlmClient<'anthropic'> {
  if (o.apiKey === '') {
    throw new LlmError('config', PROVIDER, 'ANTHROPIC_API_KEY is not set');
  }
  const { fetchImpl, baseUrl } = resolveTransport(PROVIDER, o, 'https://api.anthropic.com');
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fallbacks = o.fallbacks ?? 'default';

  /* The URL, headers and body both calls send; `stream` is the only difference. */
  function build(req: LlmCompleteRequest, stream: boolean) {
    const model = req.model ?? o.model;
    const useFallbacks = fallbacks === 'default' && FALLBACK_MODELS.has(baseModel(model));

    const headers: Record<string, string> = {
      'x-api-key': o.apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
    };
    if (useFallbacks) headers['anthropic-beta'] = FALLBACK_BETA;

    const body: Record<string, unknown> = {
      model,
      max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
      messages: req.messages.map(toWireMessage),
    };
    if (req.system) {
      body.system = req.cacheSystem
        ? [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }]
        : req.system;
    }
    if (req.tools && req.tools.length > 0) {
      body.tools = req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema,
      }));
    }
    if (req.forceTool && acceptsForcedTool(model)) {
      body.tool_choice = { type: 'tool', name: req.forceTool };
    } else if (req.forceTool) {
      body.tool_choice = { type: 'auto', disable_parallel_tool_use: true };
      (body.messages as unknown[]).push({
        role: 'system',
        content: `Reply by calling the ${req.forceTool} tool, once, and nothing else.`,
      });
    }
    if (req.effort || req.jsonSchema) {
      body.output_config = {
        ...(req.effort ? { effort: req.effort } : {}),
        ...(req.jsonSchema ? { format: { type: 'json_schema', schema: req.jsonSchema } } : {}),
      };
    }
    if (req.cache) {
      const ttl = typeof req.cache === 'object' ? req.cache.ttl : undefined;
      body.cache_control = { type: 'ephemeral', ...(ttl ? { ttl } : {}) };
    }
    if (useFallbacks) body.fallbacks = 'default';
    if (stream) body.stream = true;
    return { model, headers, body, url: `${baseUrl}/v1/messages` };
  }

  const client: LlmClient<'anthropic'> = {
    provider: PROVIDER,
    model: o.model,
    async complete(req, opts) {
      const { model, headers, body, url } = build(req, false);
      const raw = await postJson({
        provider: PROVIDER,
        fetchImpl,
        url,
        headers,
        body,
        timeoutMs,
        apiKey: o.apiKey,
        signal: opts?.signal,
      });
      let served = model;
      try {
        const result = parseMessage(raw, model);
        served = result.model;
        // Cut off at maxTokens: JSON for a schema, or a tool call, is incomplete.
        if (result.stopReason === 'max_tokens' && (req.jsonSchema || result.toolCalls?.length)) {
          const cut = new LlmError(
            'bad_response',
            PROVIDER,
            'The reply was cut off at the token limit',
            200,
          );
          if (result.usage && hasUsage(result.usage)) cut.usage = result.usage;
          throw cut;
        }
        if (
          req.forceTool &&
          !onlyCalled(
            req.forceTool,
            (result.toolCalls ?? []).map((c) => c.name),
          )
        ) {
          const missed = missedTool(req.forceTool);
          if (result.usage && hasUsage(result.usage)) missed.usage = result.usage;
          throw missed;
        }
        reportUsage(o.onUsage, {
          provider: PROVIDER,
          model: result.model,
          usage: result.usage ?? {},
          stopReason: result.stopReason,
          streamed: false,
          ok: true,
        });
        return result;
      } catch (err) {
        // A refusal was still billed.
        if (err instanceof LlmError && err.usage) {
          reportUsage(o.onUsage, {
            provider: PROVIDER,
            model: served,
            usage: err.usage,
            streamed: false,
            ok: false,
          });
        }
        throw err;
      }
    },
    async *stream(req, opts) {
      const { model, headers, body, url } = build(req, true);
      const events = postStream({
        provider: PROVIDER,
        fetchImpl,
        url,
        headers,
        body,
        timeoutMs,
        apiKey: o.apiKey,
        signal: opts?.signal,
      });
      yield* readMessageStream(events, model, o.apiKey, o.onUsage, req.forceTool);
    },
  };
  return traceClient(client, o.tracer, o.model);
}

/* A neutral message as the Messages API wants it: a string stays a string, blocks map 1:1. */
function toWireMessage(m: LlmMessage): { role: string; content: unknown } {
  if (typeof m.content === 'string') return { role: m.role, content: m.content };
  return { role: m.role, content: m.content.map(toWireBlock) };
}
function toWireBlock(b: LlmBlock): Record<string, unknown> {
  switch (b.type) {
    case 'text':
      return { type: 'text', text: b.text };
    case 'image':
      return { type: 'image', source: { type: 'base64', media_type: b.mediaType, data: b.data } };
    case 'tool_use':
      return { type: 'tool_use', id: b.id, name: b.name, input: b.input };
    case 'tool_result':
      return {
        type: 'tool_result',
        tool_use_id: b.toolUseId,
        content: b.content,
        ...(b.isError ? { is_error: true } : {}),
      };
  }
}

/* A tool call's input, from the JSON the stream sent in pieces (empty means no arguments). */
function parseToolInput(json: string): Record<string, unknown> {
  if (json.trim() === '') return {};
  try {
    const parsed: unknown = JSON.parse(json);
    if (isRecord(parsed)) return parsed;
  } catch {
    // fall through
  }
  throw new LlmError('bad_response', PROVIDER, 'A tool call held input that was not a JSON object');
}

/* The Messages API stream: message_start (model, input tokens), then per block
   content_block_start / content_block_delta / content_block_stop, then message_delta (stop
   reason, output tokens so far) and message_stop. text_delta reaches the caller as it comes;
   a tool_use block's input arrives as input_json_delta pieces and is yielded whole, as one
   tool_call, at its content_block_stop. Thinking and fallback blocks are skipped. A mid-stream
   `error` event is a thrown LlmError, with the provider's words redacted of the key. */
async function* readMessageStream(
  events: AsyncIterable<{ event: string; data: string }>,
  requestedModel: string,
  apiKey: string,
  onUsage: AnthropicClientOptions['onUsage'],
  forceTool?: string,
): AsyncGenerator<LlmStreamEvent> {
  const called: string[] = [];
  let model = requestedModel;
  let stopReason: string | undefined;
  let usage: LlmUsage = {};
  let finished = false;
  // tool_use blocks being written, by content block index
  const tools = new Map<number, { id: string; name: string; json: string }>();
  /* A tool call whose input did not parse. Its block ends before the stop reason arrives: at
     max_tokens it is a half-written call and is dropped; any other stop makes it an error. */
  let unparsed: LlmError | undefined;
  try {
    for await (const { data } of events) {
      const payload = jsonData(data, PROVIDER);
      switch (payload.type) {
        case 'content_block_start': {
          const block = isRecord(payload.content_block) ? payload.content_block : undefined;
          if (
            block?.type === 'tool_use' &&
            typeof block.id === 'string' &&
            typeof block.name === 'string' &&
            typeof payload.index === 'number'
          ) {
            tools.set(payload.index, { id: block.id, name: block.name, json: '' });
          }
          break;
        }
        case 'content_block_stop': {
          const tool = typeof payload.index === 'number' ? tools.get(payload.index) : undefined;
          if (tool) {
            tools.delete(payload.index as number);
            let input: Record<string, unknown>;
            try {
              input = parseToolInput(tool.json);
            } catch (err) {
              if (!(err instanceof LlmError)) throw err;
              unparsed ??= err;
              break;
            }
            called.push(tool.name);
            yield { type: 'tool_call', id: tool.id, name: tool.name, input };
          }
          break;
        }
        case 'message_start': {
          const message = isRecord(payload.message) ? payload.message : undefined;
          if (typeof message?.model === 'string') model = message.model;
          usage = usageOf(message?.usage, usage);
          break;
        }
        case 'content_block_delta': {
          const delta = isRecord(payload.delta) ? payload.delta : undefined;
          if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text !== '') {
            yield { type: 'text', text: delta.text };
          } else if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
            const tool = typeof payload.index === 'number' ? tools.get(payload.index) : undefined;
            if (tool) tool.json += delta.partial_json;
          }
          break;
        }
        case 'message_delta': {
          const delta = isRecord(payload.delta) ? payload.delta : undefined;
          if (typeof delta?.stop_reason === 'string') stopReason = delta.stop_reason;
          usage = usageOf(payload.usage, usage);
          if (stopReason === SCHEMA_FAILED) throw schemaFailed();
          if (unparsed && stopReason !== 'max_tokens') throw unparsed;
          if (stopReason === 'refusal') {
            const details = isRecord(delta?.stop_details) ? delta.stop_details : undefined;
            const why = details?.explanation;
            throw new LlmError(
              'refusal',
              PROVIDER,
              typeof why === 'string' ? truncate(why) : 'Request declined',
              200,
            );
          }
          break;
        }
        case 'message_stop':
          if (unparsed && stopReason !== 'max_tokens') throw unparsed;
          if (forceTool && !onlyCalled(forceTool, called)) throw missedTool(forceTool);
          finished = true;
          reportUsage(onUsage, {
            provider: PROVIDER,
            model,
            usage,
            stopReason,
            streamed: true,
            ok: true,
          });
          yield {
            type: 'done',
            model,
            ...(stopReason ? { stopReason } : {}),
            usage,
          };
          return;
        case 'error': {
          const error = isRecord(payload.error) ? payload.error : undefined;
          const text = JSON.stringify({ error: { message: error?.message } });
          throw new LlmError('http', PROVIDER, httpErrorMessage(text, 500, apiKey));
        }
        default:
          // ping and event types added later
          break;
      }
    }
    throw new LlmError('bad_response', PROVIDER, 'The Anthropic stream ended before it finished');
  } catch (err) {
    // The provider already counted these tokens: the failure must not lose them.
    if (err instanceof LlmError && hasUsage(usage)) err.usage = usage;
    throw err;
  } finally {
    // Also runs when the consumer stops reading (an abort or a break) before the end.
    if (!finished && hasUsage(usage)) {
      reportUsage(onUsage, {
        provider: PROVIDER,
        model,
        usage,
        stopReason,
        streamed: true,
        ok: false,
      });
    }
  }
}

/* With `forceTool`, the reply must call that tool and no other. */
const onlyCalled = (tool: string, names: readonly string[]): boolean =>
  names.length > 0 && names.every((n) => n === tool);
const missedTool = (tool: string): LlmError =>
  new LlmError('bad_response', PROVIDER, `The model did not call the ${tool} tool`, 200);

/* Opus and Sonnet 5.6: with a JSON schema or a strict tool the output can end without matching it
   (HTTP 200). The reply is discarded, tool calls included, and the caller may ask again. */
const SCHEMA_FAILED = 'schema_enforcement_failed';
function schemaFailed(): LlmError {
  return new LlmError('bad_response', PROVIDER, 'The reply did not match the schema', 200);
}

function parseMessage(raw: unknown, requestedModel: string): LlmCompleteResult<'anthropic'> {
  if (!isRecord(raw) || !Array.isArray(raw.content)) {
    throw new LlmError('bad_response', PROVIDER, 'Unexpected Anthropic response shape');
  }

  const usage = usageOf(raw.usage);
  if (raw.stop_reason === SCHEMA_FAILED) {
    const failed = schemaFailed();
    if (hasUsage(usage)) failed.usage = usage;
    throw failed;
  }
  if (raw.stop_reason === 'refusal') {
    const explanation = isRecord(raw.stop_details) ? raw.stop_details.explanation : undefined;
    const refusal = new LlmError(
      'refusal',
      PROVIDER,
      typeof explanation === 'string' ? truncate(explanation) : 'Request declined',
      200,
    );
    if (hasUsage(usage)) refusal.usage = usage;
    throw refusal;
  }

  let text = '';
  const toolCalls: LlmToolCall[] = [];
  for (const block of raw.content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
      text += block.text;
    } else if (
      isRecord(block) &&
      block.type === 'tool_use' &&
      typeof block.id === 'string' &&
      typeof block.name === 'string'
    ) {
      toolCalls.push({
        id: block.id,
        name: block.name,
        input: isRecord(block.input) ? block.input : {},
      });
    }
  }

  return {
    text,
    provider: PROVIDER,
    model: typeof raw.model === 'string' ? raw.model : requestedModel,
    stopReason: typeof raw.stop_reason === 'string' ? raw.stop_reason : 'unknown',
    usage,
    toolCalls,
  };
}

/* Token counts from a Messages `usage` object. The cache counts are kept apart from the plain
   input count, as the API reports them; absent counts are left out. */
function usageOf(raw: unknown, into: LlmUsage = {}): LlmUsage {
  const u = isRecord(raw) ? raw : undefined;
  const out: LlmUsage = { ...into };
  const input = numberOrUndefined(u?.input_tokens);
  const output = numberOrUndefined(u?.output_tokens);
  const created = numberOrUndefined(u?.cache_creation_input_tokens);
  const read = numberOrUndefined(u?.cache_read_input_tokens);
  if (input !== undefined) out.inputTokens = input;
  if (output !== undefined) out.outputTokens = output;
  if (created !== undefined) out.cacheCreationInputTokens = created;
  if (read !== undefined) out.cacheReadInputTokens = read;
  return out;
}

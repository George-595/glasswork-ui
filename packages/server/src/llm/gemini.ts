import { randomUUID } from 'node:crypto';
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

/* The wire format follows the public generateContent reference:
   https://ai.google.dev/api/generate-content (generationConfig.responseMimeType and
   .responseJsonSchema, toolConfig.functionCallingConfig, inlineData, usageMetadata). */
const PROVIDER = 'gemini' as const;
const BLOCKING_FINISH_REASONS = ['SAFETY', 'PROHIBITED_CONTENT'];

/* Raw fetch against generateContent. The key goes in a header, never the URL. */
export function createGeminiClient(o: LlmClientOptions<'gemini'>): LlmClient<'gemini'> {
  if (o.apiKey === '') {
    throw new LlmError('config', PROVIDER, 'GEMINI_API_KEY is not set');
  }
  const { fetchImpl, baseUrl } = resolveTransport(
    PROVIDER,
    o,
    'https://generativelanguage.googleapis.com',
  );
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  function body(req: LlmCompleteRequest): Record<string, unknown> {
    const out: Record<string, unknown> = {
      contents: req.messages.map(toContent),
      generationConfig: {
        maxOutputTokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
        ...(req.jsonSchema
          ? { responseMimeType: 'application/json', responseJsonSchema: req.jsonSchema }
          : {}),
      },
    };
    if (req.system) out.systemInstruction = { parts: [{ text: req.system }] };
    if (req.tools && req.tools.length > 0) {
      out.tools = [
        {
          functionDeclarations: req.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parametersJsonSchema: t.inputSchema,
          })),
        },
      ];
      if (req.forceTool) {
        out.toolConfig = {
          functionCallingConfig: { mode: 'ANY', allowedFunctionNames: [req.forceTool] },
        };
      }
    }
    return out;
  }
  const endpoint = (model: string, method: string): string =>
    `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:${method}`;

  const client: LlmClient<'gemini'> = {
    provider: PROVIDER,
    model: o.model,
    async complete(req, opts) {
      const model = req.model ?? o.model;
      const raw = await postJson({
        provider: PROVIDER,
        fetchImpl,
        url: endpoint(model, 'generateContent'),
        headers: { 'x-goog-api-key': o.apiKey },
        body: body(req),
        timeoutMs,
        apiKey: o.apiKey,
        signal: opts?.signal,
      });
      try {
        const result = parseResponse(raw, model);
        reportUsage(o.onUsage, {
          provider: PROVIDER,
          model,
          usage: result.usage ?? {},
          stopReason: result.stopReason,
          streamed: false,
          ok: true,
        });
        return result;
      } catch (err) {
        // A safety refusal or an unusable body was still billed: report it, like Anthropic.
        if (err instanceof LlmError && err.usage) {
          reportUsage(o.onUsage, {
            provider: PROVIDER,
            model,
            usage: err.usage,
            streamed: false,
            ok: false,
          });
        }
        throw err;
      }
    },
    async *stream(req, opts) {
      const model = req.model ?? o.model;
      const events = postStream({
        provider: PROVIDER,
        fetchImpl,
        url: `${endpoint(model, 'streamGenerateContent')}?alt=sse`,
        headers: { 'x-goog-api-key': o.apiKey },
        body: body(req),
        timeoutMs,
        apiKey: o.apiKey,
        signal: opts?.signal,
      });
      yield* readChunkStream(events, model, o.apiKey, o.onUsage);
    },
  };
  return traceClient(client, o.tracer, o.model);
}

/* A neutral message as a Gemini Content. A tool call goes back with its thought signature
   (Gemini refuses a function-calling history whose signatures were dropped); a result is a
   functionResponse matched to its call by name. */
function toContent(m: LlmMessage): { role: string; parts: unknown[] } {
  const role = m.role === 'assistant' ? 'model' : 'user';
  if (typeof m.content === 'string') return { role, parts: [{ text: m.content }] };
  return { role, parts: m.content.map(toPart) };
}
function toPart(b: LlmBlock): Record<string, unknown> {
  switch (b.type) {
    case 'text':
      return { text: b.text };
    case 'image':
      return { inlineData: { mimeType: b.mediaType, data: b.data } };
    case 'tool_use':
      return {
        functionCall: { name: b.name, args: b.input },
        ...(b.signature ? { thoughtSignature: b.signature } : {}),
      };
    case 'tool_result':
      return {
        functionResponse: {
          name: b.name,
          response: b.isError ? { error: b.content } : { result: b.content },
        },
      };
  }
}

/* A functionCall part as a neutral tool call. Gemini gives a call no id of its own, so one is
   made here; it only has to pair the call with its result inside our own history. */
function toolCallOf(part: Record<string, unknown>): LlmToolCall | null {
  const call = isRecord(part.functionCall) ? part.functionCall : undefined;
  if (!call || typeof call.name !== 'string') return null;
  return {
    id: typeof call.id === 'string' && call.id !== '' ? call.id : `call_${randomUUID()}`,
    name: call.name,
    input: isRecord(call.args) ? call.args : {},
    ...(typeof part.thoughtSignature === 'string' ? { signature: part.thoughtSignature } : {}),
  };
}

/* streamGenerateContent?alt=sse: every event is a GenerateContentResponse holding the next
   piece of text. There is no closing event; the stream just ends, and the last chunk carries
   finishReason and usageMetadata. A functionCall arrives whole in one part and is yielded as a
   tool_call. Thought parts are skipped, as complete() skips them. */
async function* readChunkStream(
  events: AsyncIterable<{ data: string }>,
  model: string,
  apiKey: string,
  onUsage: LlmClientOptions<'gemini'>['onUsage'],
): AsyncGenerator<LlmStreamEvent> {
  let stopReason: string | undefined;
  let usage: LlmUsage = {};
  let chunks = 0;
  let finished = false;
  try {
    for await (const { data } of events) {
      const raw = jsonData(data, PROVIDER);
      if (isRecord(raw.error)) {
        const text = JSON.stringify({ error: { message: raw.error.message } });
        throw new LlmError('http', PROVIDER, httpErrorMessage(text, 500, apiKey));
      }
      const feedback = raw.promptFeedback;
      if (isRecord(feedback) && typeof feedback.blockReason === 'string') {
        throw new LlmError('refusal', PROVIDER, `Prompt blocked: ${feedback.blockReason}`, 200);
      }
      chunks++;
      usage = usageOf(raw.usageMetadata, usage);
      const candidate = Array.isArray(raw.candidates) ? raw.candidates[0] : undefined;
      if (!isRecord(candidate)) continue;
      if (typeof candidate.finishReason === 'string') {
        stopReason = candidate.finishReason;
        if (BLOCKING_FINISH_REASONS.includes(stopReason)) {
          throw new LlmError('refusal', PROVIDER, `Response blocked: ${stopReason}`, 200);
        }
      }
      const content = isRecord(candidate.content) ? candidate.content : undefined;
      if (!content || !Array.isArray(content.parts)) continue;
      for (const part of content.parts) {
        if (!isRecord(part) || part.thought === true) continue;
        const call = toolCallOf(part);
        if (call) yield { type: 'tool_call', ...call };
        else if (typeof part.text === 'string' && part.text !== '') {
          yield { type: 'text', text: part.text };
        }
      }
    }
    if (chunks === 0) {
      throw new LlmError('bad_response', PROVIDER, 'The Gemini stream was empty');
    }
    finished = true;
    reportUsage(onUsage, {
      provider: PROVIDER,
      model,
      usage,
      stopReason,
      streamed: true,
      ok: true,
    });
    yield { type: 'done', model, ...(stopReason ? { stopReason } : {}), usage };
  } catch (err) {
    // The provider already counted these tokens: the failure must not lose them.
    if (err instanceof LlmError && hasUsage(usage)) err.usage = usage;
    throw err;
  } finally {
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

/* Token counts from `usageMetadata`; absent counts are left out. */
function usageOf(raw: unknown, into: LlmUsage = {}): LlmUsage {
  const m = isRecord(raw) ? raw : undefined;
  const out: LlmUsage = { ...into };
  const input = numberOrUndefined(m?.promptTokenCount);
  const answer = numberOrUndefined(m?.candidatesTokenCount);
  // thinking is counted apart from the answer and billed as output
  const thoughts = numberOrUndefined(m?.thoughtsTokenCount);
  const output =
    answer === undefined && thoughts === undefined ? undefined : (answer ?? 0) + (thoughts ?? 0);
  const cached = numberOrUndefined(m?.cachedContentTokenCount);
  if (input !== undefined) out.inputTokens = input;
  if (output !== undefined) out.outputTokens = output;
  if (cached !== undefined) out.cacheReadInputTokens = cached;
  return out;
}

/** An error that keeps what the call was billed (the usage Gemini reported with it). */
function billed(err: LlmError, usage: LlmUsage): LlmError {
  if (hasUsage(usage)) err.usage = usage;
  return err;
}

function parseResponse(raw: unknown, model: string): LlmCompleteResult<'gemini'> {
  if (!isRecord(raw)) {
    throw new LlmError('bad_response', PROVIDER, 'Unexpected Gemini response shape');
  }
  const usage = usageOf(raw.usageMetadata);

  const feedback = raw.promptFeedback;
  if (isRecord(feedback) && typeof feedback.blockReason === 'string') {
    throw billed(
      new LlmError('refusal', PROVIDER, `Prompt blocked: ${feedback.blockReason}`, 200),
      usage,
    );
  }

  if (!Array.isArray(raw.candidates) || !isRecord(raw.candidates[0])) {
    throw billed(
      new LlmError('bad_response', PROVIDER, 'Gemini response has no candidates'),
      usage,
    );
  }
  const candidate = raw.candidates[0];
  const finish = typeof candidate.finishReason === 'string' ? candidate.finishReason : 'unknown';
  if (BLOCKING_FINISH_REASONS.includes(finish)) {
    throw billed(new LlmError('refusal', PROVIDER, `Response blocked: ${finish}`, 200), usage);
  }

  let text = '';
  const toolCalls: LlmToolCall[] = [];
  const content = isRecord(candidate.content) ? candidate.content : undefined;
  if (content && Array.isArray(content.parts)) {
    for (const part of content.parts) {
      if (!isRecord(part) || part.thought === true) continue;
      const call = toolCallOf(part);
      if (call) toolCalls.push(call);
      else if (typeof part.text === 'string') text += part.text;
    }
  }

  return {
    text,
    provider: PROVIDER,
    model,
    stopReason: finish,
    usage,
    toolCalls,
  };
}

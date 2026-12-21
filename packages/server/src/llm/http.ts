import { errorTypeOf } from '../trace/tracer.ts';
import type { Span, Tracer } from '../trace/types.ts';
import { parseSse, type SseEvent } from './sse.ts';
import {
  type LlmClient,
  type LlmCompleteRequest,
  LlmError,
  type LlmStreamEvent,
  type LlmUsage,
  type LlmUsageRecord,
} from './types.ts';

/* Shared plumbing for the raw-fetch provider clients: one JSON POST with a
   timeout, error mapping, and key redaction. Not exported from index.ts. */

export const DEFAULT_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_TOKENS = 16_000;
const MAX_ERROR_CHARS = 300;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function truncate(text: string): string {
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS)}...` : text;
}

interface PostJsonArgs {
  provider: string;
  fetchImpl: typeof fetch;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  timeoutMs: number;
  apiKey: string;
  signal?: AbortSignal | undefined;
}

/* Resolves with the parsed JSON body of a 2xx response. Every failure is an
   LlmError; none of them carries the API key. */
export async function postJson(args: PostJsonArgs): Promise<unknown> {
  const timeout = AbortSignal.timeout(args.timeoutMs);
  const signal = args.signal ? AbortSignal.any([timeout, args.signal]) : timeout;
  try {
    const response = await args.fetchImpl(args.url, {
      method: 'POST',
      headers: { ...args.headers, 'content-type': 'application/json' },
      body: JSON.stringify(args.body),
      signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new LlmError(
        'http',
        args.provider,
        httpErrorMessage(text, response.status, args.apiKey),
        response.status,
      );
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new LlmError('bad_response', args.provider, 'Provider response was not JSON');
    }
  } catch (err) {
    if (err instanceof LlmError) throw err;
    if (args.signal?.aborted) {
      throw new LlmError('aborted', args.provider, 'The request was cancelled');
    }
    const name = errorName(err);
    if (name === 'AbortError' || name === 'TimeoutError') {
      throw new LlmError('timeout', args.provider, `${args.provider} request timed out`);
    }
    throw new LlmError('http', args.provider, `Could not reach ${args.provider}`);
  }
}

function errorName(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('name' in err)) return undefined;
  return typeof err.name === 'string' ? err.name : undefined;
}

export function httpErrorMessage(text: string, status: number, apiKey: string): string {
  let message = `Provider returned HTTP ${status}`;
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed) && isRecord(parsed.error) && typeof parsed.error.message === 'string') {
      message = parsed.error.message;
    }
  } catch {
    // Non-JSON error bodies are not echoed; the status alone is reported.
  }
  if (apiKey !== '') message = message.split(apiKey).join('[redacted]');
  return truncate(message);
}

interface PostStreamArgs extends PostJsonArgs {
  /** Silence longer than this (no bytes from the provider) ends the stream as a timeout. */
  timeoutMs: number;
}

/* POSTs the body and yields the provider's server-sent events as they arrive. The timeout is
   an idle one (it restarts with every event, and stops while the consumer is busy), so a long
   reply is fine and a stalled one is not. Every failure is an LlmError without the key. */
export async function* postStream(args: PostStreamArgs): AsyncGenerator<SseEvent> {
  const idle = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      idle.abort();
    }, args.timeoutMs);
  };
  const signal = args.signal ? AbortSignal.any([idle.signal, args.signal]) : idle.signal;
  try {
    arm();
    const response = await args.fetchImpl(args.url, {
      method: 'POST',
      headers: { ...args.headers, 'content-type': 'application/json' },
      body: JSON.stringify(args.body),
      signal,
    });
    if (!response.ok) {
      throw new LlmError(
        'http',
        args.provider,
        httpErrorMessage(await response.text(), response.status, args.apiKey),
        response.status,
      );
    }
    if (!response.body) {
      throw new LlmError('bad_response', args.provider, 'Provider sent no stream');
    }
    for await (const event of parseSse(response.body)) {
      clearTimeout(timer);
      yield event;
      arm();
    }
  } catch (err) {
    if (err instanceof LlmError) throw err;
    if (args.signal?.aborted) {
      throw new LlmError('aborted', args.provider, 'The request was cancelled');
    }
    const name = errorName(err);
    if (timedOut || name === 'AbortError' || name === 'TimeoutError') {
      throw new LlmError('timeout', args.provider, `${args.provider} stream timed out`);
    }
    throw new LlmError('http', args.provider, `Lost the connection to ${args.provider}`);
  } finally {
    clearTimeout(timer);
  }
}

/* Parses one event's data as a JSON object, or throws bad_response. */
export function jsonData(data: string, provider: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(data);
    if (isRecord(parsed)) return parsed;
  } catch {
    // fall through
  }
  throw new LlmError('bad_response', provider, 'Provider stream held data that was not JSON');
}

/* Whether a base URL points at this machine: localhost, 127.0.0.0/8 or ::1. */
export function isLoopbackUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  return host === 'localhost' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host);
}

/* The base URL and fetch a client uses. Under NODE_ENV=test with no injected fetch a test would
   reach the real network (and spend money), so anything but a loopback base is refused. */
export function resolveTransport(
  provider: string,
  o: { fetchImpl?: typeof fetch | undefined; baseUrl?: string | undefined },
  defaultBase: string,
): { fetchImpl: typeof fetch; baseUrl: string } {
  const baseUrl = (o.baseUrl ?? defaultBase).replace(/\/+$/, '');
  if (!o.fetchImpl && process.env.NODE_ENV === 'test' && !isLoopbackUrl(baseUrl)) {
    throw new LlmError(
      'config',
      provider,
      `${provider}: refusing a non-loopback base URL under NODE_ENV=test without an injected fetch`,
    );
  }
  return { fetchImpl: o.fetchImpl ?? globalThis.fetch, baseUrl };
}

export function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

/* Calls a usage hook without letting it break the call it observes. */
export function reportUsage<P extends string>(
  hook: ((record: LlmUsageRecord<P>) => void) | undefined,
  record: LlmUsageRecord<P>,
): void {
  if (!hook) return;
  try {
    hook(record);
  } catch {
    // A broken hook must not fail a paid call that already happened.
  }
}

/* True when any token count was seen (a usage object worth keeping). */
export function hasUsage(u: LlmUsage): boolean {
  return Object.values(u).some((v) => v !== undefined);
}

/* Model-call spans. One `client` span `chat <model>` per call; the model id is the configured one
   (SPAN_NAME cleans it), and the span carries token counts and nothing the caller sent or the
   model wrote. A call made with no tracer is returned untouched. */
function startChatSpan(tracer: Tracer, provider: string, model: string): Span {
  return tracer.startSpan(`chat ${model}`, {
    kind: 'client',
    attributes: {
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': provider,
      'gen_ai.request.model': model,
    },
  });
}

function finishChatSpan(
  span: Span,
  responseModel: string | undefined,
  usage: LlmUsage | undefined,
): void {
  if (responseModel) span.setAttribute('gen_ai.response.model', responseModel);
  if (usage?.inputTokens !== undefined)
    span.setAttribute('gen_ai.usage.input_tokens', usage.inputTokens);
  if (usage?.outputTokens !== undefined)
    span.setAttribute('gen_ai.usage.output_tokens', usage.outputTokens);
  span.end();
}

export function traceClient<P extends string>(
  client: LlmClient<P>,
  tracer: Tracer | undefined,
  defaultModel: string,
): LlmClient<P> {
  if (!tracer) return client;
  const modelOf = (req: LlmCompleteRequest): string => req.model ?? defaultModel;
  return {
    provider: client.provider,
    model: client.model,
    async complete(req, opts) {
      const span = startChatSpan(tracer, client.provider, modelOf(req));
      try {
        const result = await client.complete(req, opts);
        finishChatSpan(span, result.model, result.usage);
        return result;
      } catch (err) {
        span.setStatus({ code: 'error', errorType: errorTypeOf(err) });
        finishChatSpan(span, undefined, err instanceof LlmError ? err.usage : undefined);
        throw err;
      }
    },
    async *stream(req, opts) {
      const span = startChatSpan(tracer, client.provider, modelOf(req));
      let responseModel: string | undefined;
      let usage: LlmUsage | undefined;
      try {
        for await (const event of client.stream(req, opts) as AsyncIterable<LlmStreamEvent>) {
          if (event.type === 'done') {
            responseModel = event.model;
            usage = event.usage;
          }
          yield event;
        }
      } catch (err) {
        span.setStatus({ code: 'error', errorType: errorTypeOf(err) });
        if (err instanceof LlmError && err.usage) usage = err.usage;
        throw err;
      } finally {
        // Also runs when the consumer stops reading early.
        finishChatSpan(span, responseModel, usage);
      }
    },
  };
}

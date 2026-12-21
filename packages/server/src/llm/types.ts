/* The one LLM interface every provider implements. Providers are raw fetch clients (no SDKs): a
   deliberate supply-chain choice. API keys come from the app (its env), never from this package,
   and are never logged, stored or put in an error message. */
import type { Tracer } from '../trace/types.ts';

/** The providers this package ships. An app with another one (a local model) types its own. */
export type LlmProvider = 'anthropic' | 'gemini';

/* A message is plain text, or blocks when tools or images are in play: the model's text and the
   tool calls it made (assistant), and the results of those calls and any pictures (user). The
   block shapes are provider-neutral; each client maps them to its own wire format. */
export type LlmBlock =
  | { type: 'text'; text: string }
  | {
      /** A picture, base64 encoded (user messages). */
      type: 'image';
      /** image/png, image/jpeg, image/gif or image/webp. */
      mediaType: string;
      /** Base64 data, no `data:` prefix. */
      data: string;
    }
  | {
      type: 'tool_use';
      id: string;
      name: string;
      input: Record<string, unknown>;
      /** Gemini's thought signature for this call, sent back with it on the next turn. */
      signature?: string;
    }
  | {
      type: 'tool_result';
      toolUseId: string;
      /** The tool's name (Gemini matches a result to its call by name). */
      name: string;
      content: string;
      isError?: boolean;
    };
export interface LlmMessage {
  role: 'user' | 'assistant';
  content: string | readonly LlmBlock[];
}
/* A tool the model may call. `inputSchema` is a JSON Schema object, the same one the server
   validates the call's input against. */
export interface LlmTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}
export interface LlmToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
  signature?: string;
}
/** How hard the model thinks (Anthropic `output_config.effort`; Gemini ignores it). */
export type LlmEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface LlmCompleteRequest {
  system?: string;
  messages: readonly LlmMessage[];
  maxTokens?: number;
  model?: string;
  tools?: readonly LlmTool[];
  /** Anthropic only: how much effort the model spends. */
  effort?: LlmEffort;
  /** Structured output: the reply is JSON matching this JSON Schema (both providers). */
  jsonSchema?: Record<string, unknown>;
  /** Anthropic only: mark the system prompt as a cache breakpoint. */
  cacheSystem?: boolean;
  /** Anthropic only: automatic prompt caching of the whole prefix (top-level `cache_control`). */
  cache?: boolean | { ttl?: '5m' | '1h' };
  /** Make the model call this tool (it must be in `tools`). */
  forceTool?: string;
}
/** Token counts. The cache counts are separate from `inputTokens`, as the providers report them. */
export interface LlmUsage {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  /** Tokens written to the prompt cache (Anthropic). */
  cacheCreationInputTokens?: number | undefined;
  /** Tokens read from the prompt cache (Anthropic cache read, Gemini cached content). */
  cacheReadInputTokens?: number | undefined;
}
export interface LlmCompleteResult<P extends string = LlmProvider> {
  text: string;
  provider: P;
  model: string;
  stopReason: string;
  usage?: LlmUsage;
  /** The tools the model asked to call, in order (empty without tools). */
  toolCalls?: LlmToolCall[];
}
/* One step of a streamed reply: any number of text deltas and tool calls (each call whole,
   once its input is complete), then exactly one done. A failure (including one after some
   text) is a thrown LlmError, never an event, and it can come after tool calls (a schema failure, a
   missed forced tool): act on the calls only after `done`. */
export type LlmStreamEvent =
  | { type: 'text'; text: string }
  | ({ type: 'tool_call' } & LlmToolCall)
  | {
      type: 'done';
      model: string;
      stopReason?: string;
      usage?: LlmUsage;
    };
export interface LlmClient<P extends string = LlmProvider> {
  readonly provider: P;
  readonly model: string;
  complete(req: LlmCompleteRequest, opts?: { signal?: AbortSignal }): Promise<LlmCompleteResult<P>>;
  /* The same request as complete(), answered as it is written. Failures before the first
     event (no key, HTTP error, refusal of the prompt) throw from the first next(); the
     caller can still answer with a plain error. Once text has flowed, a failure throws from
     a later next() and nothing is retried. Aborting `signal` closes the upstream connection
     and throws LlmError('aborted'). */
  stream(req: LlmCompleteRequest, opts?: { signal?: AbortSignal }): AsyncIterable<LlmStreamEvent>;
}
/* True when the provider stopped because the reply reached `maxTokens` (Anthropic `max_tokens`,
   Gemini `MAX_TOKENS`): the text is cut off mid-way, not a finished answer. Thinking counts
   toward the limit on Opus and Sonnet 5.5 and later, so a higher effort reaches it sooner. */
export function isCutOff(stopReason: string | undefined): boolean {
  return stopReason === 'max_tokens' || stopReason === 'MAX_TOKENS';
}

export type LlmErrorCode = 'config' | 'http' | 'refusal' | 'timeout' | 'bad_response' | 'aborted';
export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly provider: string;
  readonly status: number | undefined;
  /** Set when a stream failed after the provider had already counted tokens (they were billed). */
  usage: LlmUsage | undefined;
  constructor(code: LlmErrorCode, provider: string, message: string, status?: number) {
    super(message);
    this.name = 'LlmError';
    this.code = code;
    this.provider = provider;
    this.status = status;
  }
}

/* What `onUsage` receives, once per call that the provider counted: after complete(), after a
   finished stream, and after a stream that failed or was stopped part-way (`ok: false`: it was
   billed all the same). */
export interface LlmUsageRecord<P extends string = LlmProvider> {
  provider: P;
  model: string;
  usage: LlmUsage;
  stopReason?: string | undefined;
  streamed: boolean;
  ok: boolean;
}

export interface LlmClientOptions<P extends string = LlmProvider> {
  apiKey: string;
  model: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Under NODE_ENV=test with no `fetchImpl`, only a loopback base is accepted. */
  baseUrl?: string;
  /** Called with the usage of each call (never throws into the caller; an error is dropped). */
  onUsage?: (record: LlmUsageRecord<P>) => void;
  /** Each call makes one `client` span `chat <model>` with the model, provider and token counts
      (never the prompt, messages, tools or output). Without it nothing is traced. */
  tracer?: Tracer;
}

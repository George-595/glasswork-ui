/* @glassyard/server/llm: raw-fetch clients for the Anthropic Messages API and Gemini generateContent,
   the client factory and the text-completion service. No SDKs. Keys are the app's: they come in as
   options, are never logged or stored here, and are redacted from provider error text. */
import type { Tracer } from '../trace/types.ts';
import { type AnthropicFallbacks, createAnthropicClient } from './anthropic.ts';
import { createGeminiClient } from './gemini.ts';
import type {
  LlmClient,
  LlmCompleteRequest,
  LlmCompleteResult,
  LlmProvider,
  LlmStreamEvent,
  LlmUsageRecord,
} from './types.ts';

export {
  type AnthropicClientOptions,
  type AnthropicFallbacks,
  acceptsForcedTool,
  createAnthropicClient,
} from './anthropic.ts';
export { createGeminiClient } from './gemini.ts';
export { isLoopbackUrl } from './http.ts';
export type {
  LlmBlock,
  LlmClient,
  LlmClientOptions,
  LlmCompleteRequest,
  LlmCompleteResult,
  LlmEffort,
  LlmErrorCode,
  LlmMessage,
  LlmProvider,
  LlmStreamEvent,
  LlmTool,
  LlmToolCall,
  LlmUsage,
  LlmUsageRecord,
} from './types.ts';
export { isCutOff, LlmError } from './types.ts';

/* The subset of an app's config the clients need. */
export interface LlmProviderSettings {
  timeoutMs: number;
  anthropic: { apiKey?: string | undefined; model: string; fallbacks: AnthropicFallbacks };
  gemini: { apiKey?: string | undefined; model: string };
}

export interface CreateLlmClientOptions {
  fetchImpl?: typeof fetch | undefined;
  /** Called with the usage of every call, including a stream that failed part-way. */
  onUsage?: ((record: LlmUsageRecord<LlmProvider>) => void) | undefined;
  /** Each call makes one `chat <model>` span (never its prompt, messages or output). */
  tracer?: Tracer | undefined;
}

/* Throws LlmError('config') when the chosen provider has no API key. */
export function createLlmClient(
  provider: LlmProvider,
  cfg: LlmProviderSettings,
  opts: CreateLlmClientOptions = {},
): LlmClient<LlmProvider> {
  if (provider === 'anthropic') {
    return createAnthropicClient({
      apiKey: cfg.anthropic.apiKey ?? '',
      model: cfg.anthropic.model,
      fallbacks: cfg.anthropic.fallbacks,
      timeoutMs: cfg.timeoutMs,
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      ...(opts.onUsage ? { onUsage: opts.onUsage } : {}),
      ...(opts.tracer ? { tracer: opts.tracer } : {}),
    });
  }
  return createGeminiClient({
    apiKey: cfg.gemini.apiKey ?? '',
    model: cfg.gemini.model,
    timeoutMs: cfg.timeoutMs,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    ...(opts.onUsage ? { onUsage: opts.onUsage } : {}),
    ...(opts.tracer ? { tracer: opts.tracer } : {}),
  });
}

/* Text completion through the configured provider. `P` lets an app type its own provider names
   (a local model) while the package's two stay the default. The route validates the body; this
   picks the provider and calls it. Every request field reaches the client. */
export function createLlmService<P extends string = LlmProvider>(deps: {
  defaultProvider: P;
  getClient: (provider: P) => LlmClient<P>;
}) {
  return {
    /** Whether the default provider can be called at all (it has a key). */
    available(): boolean {
      try {
        deps.getClient(deps.defaultProvider);
        return true;
      } catch {
        return false;
      }
    },
    complete(
      req: LlmCompleteRequest & { provider?: P },
      opts?: { signal?: AbortSignal },
    ): Promise<LlmCompleteResult<P>> {
      const { provider, ...rest } = req;
      return deps.getClient(provider ?? deps.defaultProvider).complete(rest, opts);
    },
    /* The same call, answered as it is written. getClient() throws LlmError('config') at once
       when the provider has no key; the rest throws while the events are read. */
    stream(
      req: LlmCompleteRequest & { provider?: P },
      opts?: { signal?: AbortSignal },
    ): { provider: P; events: AsyncIterable<LlmStreamEvent> } {
      const { provider, ...rest } = req;
      const client = deps.getClient(provider ?? deps.defaultProvider);
      return { provider: client.provider, events: client.stream(rest, opts) };
    },
  };
}
export type LlmService<P extends string = LlmProvider> = ReturnType<typeof createLlmService<P>>;

import {
  type AnthropicFallbacks,
  createLlmClient as createPackageLlmClient,
  type LlmClient,
  type LlmProvider,
} from '@apps/server/llm';
import type { Tracer } from '@apps/server/trace';

export type {
  LlmClient,
  LlmClientOptions,
  LlmCompleteRequest,
  LlmCompleteResult,
  LlmErrorCode,
  LlmMessage,
  LlmProvider,
  LlmStreamEvent,
} from '@apps/server/llm';
/* The adapters are `@apps/server/llm`; this keeps the template's import path and signature. */
export { createAnthropicClient, createGeminiClient, LlmError } from '@apps/server/llm';

/* The subset of server config the LLM clients need. Structurally matches
   ServerEnv['llm'] without importing config/. */
export interface LlmProviderSettings {
  timeoutMs: number;
  anthropic: { apiKey?: string | undefined; model: string; fallbacks: AnthropicFallbacks };
  gemini: { apiKey?: string | undefined; model: string };
}

/* Throws LlmError('config') when the chosen provider has no API key. */
export function createLlmClient(
  provider: LlmProvider,
  cfg: LlmProviderSettings,
  opts: { fetchImpl?: typeof fetch; tracer?: Tracer } = {},
): LlmClient {
  return createPackageLlmClient(provider, cfg, opts);
}

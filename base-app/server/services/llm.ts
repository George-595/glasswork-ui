/* Text completion is `@apps/server/llm`'s `createLlmService`; this keeps the template's import
   path. The route validates the body; the service picks the provider and calls it. */
export { createLlmService, type LlmService } from '@apps/server/llm';

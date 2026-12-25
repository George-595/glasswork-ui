# server/infra/llm

The clients are `@glassyard/server/llm` (raw `fetch` to the Anthropic Messages API and Gemini `generateContent`; its
README is in `packages/server/src/llm`). `types.ts` re-exports the types and `LlmError` for the rest of the server.

- **Tests here:** `anthropic.test.ts`, `gemini.test.ts` and `stream.test.ts` run against the package's adapters.
  Inject `fetchImpl`. Nothing here calls the real APIs.
- **Imports:** `@glassyard/server/llm` only. It never reads `process.env` or imports `config/`.

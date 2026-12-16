# server/infra/llm

Thin re-exports of `@apps/server/llm`, the raw-`fetch` clients for the Anthropic Messages API and Gemini
`generateContent` (its README and tests are in `packages/server/src/llm`). They keep the template's import paths
(`types.ts`, `anthropic.ts`, `gemini.ts`, `index.ts`) and `createLlmClient(provider, cfg, fetchImpl?)`.

- **Tests here:** `anthropic.test.ts`, `gemini.test.ts` and `stream.test.ts` run against the package's adapters.
  Inject `fetchImpl`. Nothing here calls the real APIs.
- **Imports:** `@apps/server/llm` only. It never reads `process.env` or imports `config/`.
- **Imported by:** `infra/http/routes` (via `types.ts`) and `server/main.ts`.

# One contract: types, OpenAPI and MCP from the actions (queue item 2)

Status: spec, 20 Dec 2026; revised the same day for five review findings (reply envelope by
form, MCP output mismatch after a write, `x-maxBytes` and the `date-time` pattern, overload 3,
the served document rebuilt per caller). Decision it builds on (George, 17 Dec 2026): no oRPC, no tRPC for now;
`defineAction` stays the contract; OpenAPI and a typed client are generated **from** the actions.
Background: [`SERVER-PACKAGE.md`](SERVER-PACKAGE.md) §6 and §6a, [`AGENT-ACCESS.md`](AGENT-ACCESS.md),
[`ASSISTANT-AND-FILES.md`](ASSISTANT-AND-FILES.md).

Factory stages run for this spec: **intake** (the brief above), **prior art** (inward and outward,
with the v10 options table below), **coverage pass, partial** (four seats: the page builder, the
agent author, the security reviewer, the next maintainer; 14 sources, 9 primary; no second
independent researcher, since this session cannot start one: named under "Unverified"), **design**
(this page), **job split**. Not run: build, review, verify (no code is written here).

## Prior art

- **What we have.** `packages/server/src/schema.ts` (a JSON Schema 2020-12 subset with `Infer`),
  `actions/define.ts` (the action, its `http` binding), `actions/http.ts` (REST routes from
  actions), `mcp/door.ts` (`toolOf`: tools from actions, `inputSchema` is `action.input` as is),
  `http/route-input.ts` (`Route.input`). The template's response types are hand-written in
  `base-app/shared/api.ts` (719 lines) and its calls in `src/core/api/endpoints.ts` (403 lines):
  two copies of what the actions already say, kept equal by hand. One downstream app hand-writes
  an OpenAPI 3.1 file for a chat assistant's "action" integration. Another app has its own schema
  superset (`hub/lib/schema.ts`: `null`, `anyOf`, `date-time`, boolean `const`, object `oneOf`)
  and a read-only package view of its actions (its J8, `services/actions/package-view.ts`).
- **What the best do.** One definition, many surfaces: oRPC and ts-rest generate OpenAPI from
  the procedure contract ([oRPC OpenAPI docs](https://orpc.unnoq.com/docs/openapi/openapi-specification),
  read 20 Dec 2026); Fastify serves its route schemas as OpenAPI; OpenAPI 3.1 adopted JSON Schema
  2020-12 as its schema dialect, so a JSON Schema contract needs no translation; MCP tools carry
  `inputSchema` and an optional `outputSchema`, and "if an output schema is provided, servers
  MUST provide structured results that conform to this schema"
  ([MCP 2025-11-25, tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools), read 20 Dec 2026).
  Clients are generated from the document (openapi-typescript, hey-api) or inferred from the
  router type (tRPC, oRPC).
- **Choice: enhance.** Our schema is JSON Schema 2020-12 with two marks, so OpenAPI 3.1 and MCP
  take it almost unchanged: the emitter writes our `maxBytes` as `x-maxBytes` (Redocly 2.91.0
  rejects a bare `maxBytes`: "Property maxBytes is not expected here"), and our Z-only
  `date-time` also carries an explicit `pattern`, so a standard validator, which accepts offsets,
  refuses what we refuse. We add an optional output schema to actions, generate the document and a typed
  client ourselves (about 700 lines with tests), and prove the three surfaces agree with one test.

### Options table (v10)

Package facts from the npm registry, 20 Dec 2026 (`registry.npmjs.org/<name>`, latest version and
its publish date, licence, maintainer count); transitive counts from
`npm install --dry-run --before=2026-12-13 <name>` in an empty folder the same day (so the count is
for the newest version that passes the 7-day quarantine).

| Option | Fit to our code | Licence | Maintainers, activity | Deps (transitive) | Maturity, quarantine |
|---|---|---|---|---|---|
| **Build our own** (OpenAPI 3.1 + TS types + client from `schema.ts`) | Exact: the subset is JSON Schema 2020-12, which is OpenAPI 3.1's dialect, so schemas are copied with two marks (`x-maxBytes`, the `date-time` pattern). Knows our `http` bindings, raw file bodies, the envelope, roles, `sensitive`. Cannot: everything is ours to test; no 3rd-party validator in the loop | ours (PolyForm Shield, the kit's) | us | 0 runtime, 0 dev | new code; nothing to quarantine |
| Keep what we have (hand-written `shared/api.ts` + `endpoints.ts`) | Works today; drifts silently (two hand copies of each action's shape); no OpenAPI; no MCP `outputSchema` | ours | us | 0 | stable |
| `@asteasolutions/zod-to-openapi` | Needs every schema in Zod: ~57 template actions and 11-12 action files in each downstream app rewritten, `Infer` swapped for `z.infer`, MCP then needs `z.toJSONSchema`. Generators for 3.0, 3.1 and 3.2 ([README](https://github.com/asteasolutions/zod-to-openapi), read 20 Dec 2026) | MIT | 3; 9.3.0 on 15 Dec 2026, repo since Apr 2022 | 4 (itself, `zod`, `openapi3-ts`, `yaml`); peer `zod` | stable; **9.3.0 fails** quarantine, 9.2.0 passes |
| `zod-openapi` | Same Zod rewrite; uses Zod 4 `.meta()` | MIT | 1; 6.0.3 on 24 Nov 2026 | 2 (itself, `zod`) | stable; passes |
| `@orpc/openapi` | Generates from an oRPC router or contract with Standard Schema validators; our schemas are neither, so every action becomes an oRPC procedure plus a custom converter: the oRPC adoption declined on 17 Dec | MIT | 1 on npm; 1.17.4 on 16 Dec 2026 | 21 (with `@orpc/server`, `@orpc/contract`) | stable 1.x; **1.17.4 fails**, 1.17.3 passes |
| `openapi-typescript` + `openapi-fetch` | Client half only: types from a document we must still generate. Keys by path and method, not action name; no file bodies; would sit beside our own emitter | MIT | 2 and 3; both last released 11 Feb 2026 (10 months) | 33 dev (incl. `typescript`) + 2 runtime | 7.x stable, `openapi-fetch` 0.x; pass |
| `@hey-api/openapi-ts` | Full SDK generator from a document; same "document first" gap; heavy output to review | MIT | 1; 0.99.0 on 22 Jun 2026; does not follow semver, a minor bump may break ([npm page](https://classic.yarnpkg.com/en/package/@hey-api/openapi-ts), read 20 Dec 2026) | 72 dev | pre-1.0; passes |

**Verdict: build our own.** Every library either needs a schema rewrite to Zod (rejected with
oRPC on 17 Dec, and it breaks package rule 2, no runtime dependencies) or only generates the
client from a document that we would still have to produce. **Switching cost later:** low.
The document is standard OpenAPI 3.1 at a fixed path, so moving the *client* to
openapi-typescript/openapi-fetch later means swapping `contract.gen.ts` and `@glassyard/server/client`
(two generated files and about 100 lines per app). Moving the *schemas* to Zod later remains
the big move (every action file).

OpenAPI 3.2.0 was released in Sept 2025 ([OpenAPI Initiative](https://www.openapis.org/?p=4078),
read 20 Dec 2026). We emit **3.1.1**: 3.2 uses the same JSON Schema dialect, so moving up later
changes only the version line, and 3.1 is what the client generators above read today.

## 1. What the contract is

Three things, all in `@glassyard/server`:

1. **Actions** (`defineAction`), unchanged, plus one optional field, `output`.
2. **Declared routes** (`Route`), the non-action routes, which already declare `input` (§6a), plus
   optional `output` and `summary`.
3. **The schema subset**, which grows by the five forms another app already uses, so its view stops
   casting and outputs can say "or null".

### 1a. Schema additions (`packages/server/src/schema.ts`)

```ts
export type NullSchema = { readonly type: 'null'; readonly description?: string };
export type AnyOfSchema = { readonly anyOf: readonly Schema[]; readonly description?: string };
// StringSchema.format: 'date' | 'date-time'   ('date-time' = ISO-8601 instant ending in Z)
// BooleanSchema.const?: boolean
// ObjectSchema.oneOf?: readonly ObjectSchema[] (exactly one of a set of optional fields)
export type Schema = StringSchema | NumberSchema | BooleanSchema | NullSchema
  | ArraySchema | ObjectSchema | AnyOfSchema;
```

`Infer`: `null` → `null`; `anyOf` → the union of `Infer` of each; `const: true` → `true`;
object `oneOf` → `InferObject<S>` (the branches only constrain which optional keys are present at
run time). `validate`: a `null` on a property whose schema accepts null (`type: 'null'` or an
`anyOf` with it) is a value and kept, required or not; a `null` elsewhere keeps today's meaning
(absent when optional, "is required" when required). Every keyword stays JSON Schema 2020-12
except `maxBytes` (the document writes it as `x-maxBytes`). A `format: 'date-time'` schema made
by the helper `dateTime()` also carries `pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,9})?Z$'`, so
the rule "ends in Z" is in the schema every reader sees, not only in our `validate`; `validate`
`defineAction` throws at start-up for a `date-time` schema (input or output) without that exact
pattern, so the two can never disagree. No `$ref`, no defaults.

### 1b. Action output (`packages/server/src/actions/define.ts`)

```ts
/** A file reply (sendFile on a page, image or embedded resource over MCP). */
export interface FileOutput { readonly kind: 'file'; readonly types?: readonly string[] }
export const fileOutput = (types?: readonly string[]): FileOutput => ({ kind: 'file', ...(types ? { types } : {}) });
export type OutputSpec = Schema | FileOutput;

export interface ActionDef<S extends ObjectSchema, O> {
  // ...every field as today...
  /** What `run` returns. With it, `run` must return `Infer<output>` (or a FileResult for
      `fileOutput()`), the OpenAPI response and the MCP `outputSchema` are generated from it, and
      a test checks real results against it. Without it the reply is documented as "an object". */
  output?: OutputSpec;
}

// overloads: the output schema types `run`
export function defineAction<const S extends ObjectSchema, const R extends Schema>(
  def: ActionDef<S, Infer<R>> & { output: R }): Action;
export function defineAction<const S extends ObjectSchema>(
  def: ActionDef<S, FileResult> & { output: FileOutput }): Action;
export function defineAction<const S extends ObjectSchema, O>(
  def: ActionDef<S, O> & { output?: undefined }): Action; // no output: run is unchecked


// Action (the erased form) gains:
//   output: OutputSpec | undefined;
```

Without `& { output?: undefined }` on the third overload, a `run` whose return does not match
`output` would fall through to it and typecheck.

**The reply envelope is decided by the output form, and the form is fixed at define time.**

| Output form | Web reply (`actions/http.ts`) | MCP `structuredContent` |
|---|---|---|
| **object form**: an object schema, or `anyOf` whose every branch is an object schema | `{ ...result, ok: true }` | the result |
| **value form**: anything else (string, number, boolean, array, null, `anyOf` of non-objects) | `{ ok: true, result }` | `{ result }` |
| **no output**: undefined result | `{ ok: true }` | `{}` |
| `fileOutput()` | the file | image or resource content |

`defineAction` throws at start-up for:
- an `output` `anyOf` mixing object and non-object branches at the top level, a nullable object
  included (return an object with a nullable field instead: `{ item: anyOf[obj, null] }`);
- an object-form output with an `ok` property in any branch (it would overwrite the envelope);
- an `http` GET or DELETE whose non-path input property is an object, an array of objects, an
  `anyOf`, or a `null` type, or an array of those (a query string has no null and cannot say which
  branch `12` is; `fromQuery` switches on `schema.type`). Refusing is chosen over teaching
  `fromQuery` branches: no template GET needs them, and a guess at a branch is a silent bug.

Without an `output`, the runtime keeps choosing by value as today (so undeclared actions do not
change), with two fixes in P2: the web reply spreads `ok: true` **last** so a result's own `ok`
cannot overwrite it, and MCP's `asStructured(undefined)` is `{}`, not `{ result: null }`, matching
the web's `{ ok: true }`. A declared output whose result is `undefined` fails the output check.

### 1c. Output checks (`actions/registry.ts`, `mcp/door.ts`)

```ts
export interface RegistryOptions {
  roleRank: Readonly<Record<AppRole, number>>;
  /** Check each web result against the action's `output`. 'throw' in tests, 'log' in development,
      'off' (default) in production. Uses `validate` for its verdict only: the web reply is the
      result unchanged, never the stripped copy. */
  outputCheck?: 'off' | 'log' | 'throw';
  onOutputMismatch?(action: string, error: string): void; // used by 'log'
}
```

The MCP door **always** checks a result whose tool carries an `outputSchema` (the spec's MUST),
and sends `validate`'s **stripped copy**: the output schema is an allow-list, so a field the
action did not declare never reaches an agent (the page, which the app itself ships, gets the
result unchanged). The check runs after `run`, so a write has already happened. On a mismatch:

- the agent gets `isError: true`, no `structuredContent`, and the text "It ran, but its reply
  could not be shown; do not run it again." (never "failed": a retry would write twice);
- the audit row finishes `'ok'` with code `output_mismatch` (it did run);
- `onError({ stage: 'output', action })` receives only `validate`'s message, which names a path
  and a rule and never a value (a P2 test puts a secret-looking string in a bad result and checks
  it is absent from the text, the audit row and the `onError` argument).

### 1d. Declared routes (`packages/server/src/http/types.ts`)

```ts
export interface Route {
  // ...every field as today...
  /** The success body, for the document only. App tests check real replies with
      `assertResponseMatches` (§2f). */
  output?: Schema;
  /** One line for the document. */
  summary?: string;
}
```

## 2. What is generated

New subpath **`@glassyard/server/contract`** (`packages/server/src/contract/`), server-only, and
**`@glassyard/server/client`** (`packages/server/src/client/`), browser-safe (imports nothing but
types, checked by a test that reads the file).

### 2a. The OpenAPI 3.1.1 document

```ts
/** The fields the builder reads: a package `Action`, or another app's read-only view of one. */
export type ContractAction = Pick<Action, 'name' | 'title' | 'description' | 'effect' | 'role'
  | 'confirm' | 'destructive' | 'idempotent' | 'sensitive' | 'agent' | 'http' | 'input' | 'output'>;

export interface OpenApiOptions {
  title: string;
  actions: readonly ContractAction[];
  /** The non-action routes to describe (action-backed routes are found and skipped). */
  routes?: readonly Route[];
  /** The generic door for actions with no `http` binding. Default: the template's
      POST /api/actions/{name}, body { input }, reply { ok, result, summary?, visual? }. */
  genericDoor?: { path: string; request(input: ObjectSchema): Schema; response(output: Schema | undefined): Schema } | false;
  security: { sessionCookie: string; agentOAuth?: AgentOAuthUrls & { scope: string }; mcpPath?: string };
}
export type OpenApiDocument = { openapi: '3.1.1'; info: { title: string; version: string }; paths: Record<string, unknown>; components: Record<string, unknown>; security: unknown[]; tags: unknown[] };
export function buildOpenApi(options: OpenApiOptions): OpenApiDocument;
```

Rules, each with a test:

| Piece | Rule |
|---|---|
| operation per action | exactly one. `operationId` = action name, `summary` = title, `description` = description, `tags` = first path segment after `/api/` (`actions` for the generic door). Extensions: `x-effect`, `x-role`, `x-sensitive`, `x-agent`, `x-confirm`, `x-destructive`, `x-idempotent` |
| path | `:name` → `{name}`; a route's `*rest` → `{rest}` with `x-splat: true`. An unbound action is the literal path `/api/actions/<name>` (POST) |
| inputs | path segments → `in: path, required: true`. GET and DELETE: other properties → `in: query`, arrays `style: form, explode: true` (repeated keys, as `inputOf` reads them). Others: `requestBody` `application/json` with the input schema minus path properties. Raw body (`http.body: 'raw'`): `requestBody.content` keyed by each allowed media type (or `application/octet-stream`), no schema |
| success reply | status `http.status ?? 200`, by the output form of §1b. Object form: each object branch with `ok: { const: true }` added to `properties` and `required` (an `anyOf` stays an `anyOf` of those). Value form: `{ ok, result: output }`. No output: `{ ok: { const: true } }` with `required: ['ok']`, open. `fileOutput`: `content` keyed by each type (or `application/octet-stream`), `format: binary` |
| schema marks | `maxBytes` is written `x-maxBytes`; `date-time` keeps its pattern (§1a). `assertContractAgrees` maps `x-maxBytes` back before comparing |
| errors | `components.schemas.ApiError` = `ApiErrorBody`. `components.responses` `BadRequest` 400, `Unauthenticated` 401, `Forbidden` 403, `NotFound` 404 (also "role too low": the registry answers 404), `TooLarge` 413, `Unsupported` 415, `RateLimited` 429. Each action: 400, 401, 404, `default`; raw bodies add 413, 415 |
| security | `components.securitySchemes.session` = `{ type: 'apiKey', in: 'cookie', name: sessionCookie }`, the document default. `auth: 'public'` routes say `security: []`. `info.description` states that a POST, PUT, PATCH or DELETE must carry an allowed `Origin` (the router's cross-site check) |
| agents | when `agentOAuth` is set: `securitySchemes.agentOAuth` = `oauth2` `authorizationCode` with `authorizationUrl`, `tokenUrl` and the one scope, used **only** by the `POST {mcpPath}` operation (body and reply "JSON-RPC 2.0, see MCP"), which also carries `x-mcp: true`. REST routes do not accept bearer tokens today, and the document never says they do |
| routes | a route whose method and path match `genericDoor` (POST `/api/actions/:name`) is dropped: each unbound action already has its literal path. Then each other non-action route under `/api/` with `operationId` `<method>_<path words>` (unique, checked), its `{ json }` input as `requestBody`, `{ custom }` as a body whose `description` is the reason, `output` when declared, `summary` |
| version | `info.version` = first 12 hex of SHA-256 of the canonical document without `info`. It moves exactly when the contract does. No `/v1` in URLs: the page and the server ship in one deploy, and agents read live tool lists |
| determinism | paths sorted, methods in `get, put, post, delete, patch` order, keys in a fixed order, `JSON.stringify(doc, null, 2) + '\n'`. No host, no dates |

`OpenApiOptions.actions` takes the **top-role** view: everything, sensitive included. That is the
committed snapshot and the source of the client.

### 2b. The served document

```ts
export function openApiRoute(options: { build: Omit<OpenApiOptions, 'actions' | 'routes'>; registry: Pick<ActionRegistry, 'list'>;
  routes: readonly Route[]; authorize(principal: Principal, route: Route): boolean; path?: string }): Route;
```

`GET`, `auth: 'user'`. It **rebuilds** per request, never prunes the snapshot:
`buildOpenApi({ ...build, actions: registry.list(principal), routes: routes.filter(r => authorize(principal, r)) })`.
`registry.list` is the same set `GET /api/actions` lists, so a viewer never learns which admin
operations exist (the registry's 404-not-403 rule), and the `tags` list and `info.version` are
computed over what that caller sees (a pruned snapshot would keep admin tags and a version hashed
over the full document). The generic door's own route is dropped by `buildOpenApi` (§2a, routes row). The rebuild is pure and small (milliseconds for ~60 actions). `Cache-Control: private, no-store`. Exempt from
`assertAgentComplete`, with the reason "the description of the API; agents read tools over MCP".

### 2c. The typed client

Two generated files per app, both from the document (never from the TypeScript of the actions,
which the browser cannot import):

```ts
export function contractTypes(doc: OpenApiDocument): string;  // shared/contract.gen.ts
export function contractRoutes(doc: OpenApiDocument): string; // src/core/api/routes.gen.ts
```

`shared/contract.gen.ts` (type-only, imports nothing, so it passes `shared-boundary.test.ts`):

```ts
/* Generated by @glassyard/server/contract from openapi.json. Do not edit: npm run contract:update. */
export interface ActionContract {
  mark_notification_read: { input: { id: string }; output: { ok: true; unreadCount: number } };
  upload_avatar: { input: { file: Blob }; output: { ok: true; avatarUrl: string | null } };
  get_file: { input: { id: string }; output: Blob };
  // an action with no output yet:
  search_transactions: { input: { search?: string /* … */ }; output: { ok: true; [key: string]: unknown } };
}
export type ActionName = keyof ActionContract;
export type ActionInput<N extends ActionName> = ActionContract[N]['input'];
export type ActionOutput<N extends ActionName> = ActionContract[N]['output'];
```

The emitter maps exactly as `Infer` does, with two client-side differences: a file input on a raw
route is `Blob` (base64 `string` on a JSON route); a `fileOutput` is `Blob`. The envelope follows
§1b: an object-form `anyOf` becomes a union of `{ ok: true } & branch`. A package type test
proves the emitter equals `Infer` for a fixture set (every schema form, optional, nullable,
enums, nested arrays and objects).

`src/core/api/routes.gen.ts`:

```ts
import type { ActionRoutes } from '@glassyard/server/client';
export const ACTION_ROUTES = {
  mark_notification_read: { method: 'POST', path: '/api/notifications/:id/read', body: 'json' },
  search_transactions: { method: 'POST', path: '/api/actions/search_transactions', body: 'input' },
  upload_avatar: { method: 'PUT', path: '/api/account/avatar', body: 'raw', file: 'file' },
  get_file: { method: 'GET', path: '/api/files/:id', body: 'query', returns: 'file' },
} as const satisfies ActionRoutes;
```

`@glassyard/server/client`:

```ts
export type ActionRoute = { readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; readonly path: string;
  readonly body: 'json' | 'query' | 'input' | 'raw'; readonly file?: string; readonly returns?: 'file' };
export type ActionRoutes = Readonly<Record<string, ActionRoute>>;
export interface SendRequest { method: ActionRoute['method']; /** filled, with query */ path: string; json?: unknown; file?: Blob }
export function createActionClient<C extends Record<string, { input: unknown; output: unknown }>>(
  routes: { readonly [K in keyof C]: ActionRoute },
  send: (req: SendRequest) => Promise<unknown>,
): {
  call<N extends keyof C & string>(name: N, input: C[N]['input']): Promise<C[N]['output']>;
  /** The URL a GET answers (an <img src>, a download link, an SSR cache key). */
  path<N extends keyof C & string>(name: N, input: C[N]['input']): string;
};
```

Path segments are `encodeURIComponent`ed; query arrays repeat the key, booleans are `true`/`false`,
`undefined` is skipped; `'input'` wraps the body as `{ input }`; `'raw'` sends the one file field
as the body. `send` is the app's (the template's wraps `apiGet`/`apiPost`/`apiPutFile`, so
`ApiError` and `config.apiBase` stay as they are). Pages call
`actions.call('mark_notification_read', { id })`; `api.*` in `endpoints.ts` shrinks to the calls
that are not actions (sign-in, streams).

### 2d. MCP `outputSchema` (`mcp/door.ts`, `mcp/protocol.ts`)

`McpToolDef` gains `outputSchema?: object`. `toolOf` sets it when `action.output` is a `Schema`,
by the form of §1b: object form as is (an `anyOf` of objects stays one); value form wrapped as
`{ type: 'object', properties: { result: output }, required: ['result'] }`. A `fileOutput` gets
none (its reply is image or resource content).

### 2e. All three agree: the proof

```ts
export function assertContractAgrees(args: {
  actions: readonly ContractAction[]; document: OpenApiDocument;
  tools: readonly McpToolDef[];               // from a real tools/list
  assistantTools?: readonly { name: string; input_schema: object }[];
  routes: ActionRoutes;                       // ACTION_ROUTES
}): void;
```

It throws one error listing every problem (after mapping `x-maxBytes` back to `maxBytes`): an
action with no operation or two; an operation's
path, query and body properties, put back together, not deep-equal to `action.input`
(`required` compared as sets); a 2xx schema that is not the envelope of `action.output`; a tool
whose `inputSchema` is not deep-equal to its action's `input`, or whose `outputSchema` is not
the §2d form; a tool for an action `agentVisible` would hide, or a missing one; an
`ACTION_ROUTES` entry whose method or path differs from the document. The app's test gets
`tools` through the real door (`POST /api/mcp`, `tools/list`, a test connection with every write
granted, at the role cap), so the door's own filtering is part of the proof.

### 2f. Responses match the document

```ts
export function assertResponseMatches(doc: OpenApiDocument, method: string, path: string, status: number, body: unknown): void;
```

For app tests of plain routes (sign-in, health) that declare `output`: finds the operation by
method and concrete path and validates the body against its schema for that status.

## 3. What stays out

| Out | Where it shows instead |
|---|---|
| sensitive and `agent: false` actions from **MCP** | unchanged (`agentVisible`) |
| actions above the caller's role from the **served** document | the committed snapshot has them (it is the build's source, like the code beside it) |
| sign-in, OAuth, SSE, redirects, health from **MCP** | the full document lists them as routes, marked `x-agent: false`; `AGENT_EXEMPT_ROUTES` is unchanged |
| bearer tokens on REST | not offered (open question 1) |
| `visual`, `summary`, `forModel` | chat concerns, not wire contract; the generic door's `visual` is documented as an open object |
| routes outside `/api/` (pages, `/.well-known/`, `/s/`) | not in the document |

## 4. Versioning and the drift check

- Each app commits three generated files: `openapi.json` (app root), `shared/contract.gen.ts`,
  `src/core/api/routes.gen.ts`. They are ignored by biome and oxlint (`biome.json`
  `files.ignore`, `base-app/.oxlintrc.json` `ignorePatterns`) so formatting can never fight the generator.
- `server/contract.test.ts` builds the document from the started test app and checks each file
  with Vitest's `toMatchFileSnapshot`. `npm run contract:update`
  (`vitest run server/contract.test.ts -u`) rewrites them. A changed action without regenerated
  files fails `npm run verify`.
- When the snapshot differs, the test first prints `contractChanges(committed, built)`:
  **breaking** (an operation gone, method or path changed, a new required input, an input
  property removed under `additionalProperties: false`, an enum value removed, an output property
  removed or made optional or nullable, a type changed) and **additive** (the rest). The PR body
  pastes it. Breaking changes are allowed (one deploy ships both sides) but never silent.
- The same test fails while any action has no `output` (until T2c a shrinking list,
  `CONTRACT_OUTPUT_TODO`, named the ones still to do).
- On a merge conflict in a generated file: take `main`'s, then `npm run contract:update`.

## 5. How each app adopts it

- **glassyard `base-app`** (the template): first, on the workspace copy (jobs T1-T3).
- **glassyard-templates `base-app`**: mirrors the template. Today (origin/main, 20 Dec 2026) it
  pins `@glassyard/server` 1.0.59, as do the author's site (`base-app/package.json`) and another app
  (`hub/package.json`); each moves to R1's release, then gets the same three files and tests (D1).
- **The author's site**: same as glassyard-templates (D2). Its `assistantRegistry` filter feeds
  `assistantTools` in the agreement test. Its hand-written chat-assistant OpenAPI file stays as
  it is: that integration needs bearer REST access, which this spec does not add.
- **Another app**: its own `Action` type and guarded runner stay. P1 makes the package schema equal
  its superset, so `packageViewOf` drops the `as unknown as` cast and gains `output: undefined`
  (or the action's own, once its actions declare one). `buildOpenApi({ actions:
  packageView(all).all, genericDoor: <its own door's shapes> })` feeds a committed `openapi.json`
  and its drift test. Not served, and no agreement test against its two personal MCP doors (they
  are not the package door; convergence is its own later work). No typed client until it chooses
  to adopt one (H1).

## 6. Jobs (each one PR; no file in two jobs that can run at once)

Order: **P1 → P2 → P3 → P4 → R1 → T1 → T2a → T2b → T2c → T3**; D1, D2, H1 after R1, in
parallel with T1-T3 and each other (other repos). CHANGELOG lines are written only by R1. P2
follows P1 (it reads `AnyOfSchema`, `NullSchema` and the `date-time` pattern).

| Job | Files | Acceptance |
|---|---|---|
| **P1** schema forms | `packages/server/src/schema.ts`, `schema.test.ts`, new `schema.type.test.ts` | each new form validates and refuses with a path-named error; null kept where accepted (required and optional), absent elsewhere as today; `date-time` refuses offsets; `dateTime()` carries the pattern and a standard 2020-12 reading of it (the pattern alone, tested with `RegExp`) refuses `+01:00`; `expectTypeOf<Infer<…>>()` for each form; every existing schema test unchanged and green; package `typecheck` green |
| **P2** action output | `actions/define.ts`, `actions/registry.ts`, `actions/actions.test.ts`, `actions/http.ts`, `actions/http.test.ts`, `mcp/door.ts`, `mcp/protocol.ts`, `mcp/door.test.ts`, `http/types.ts` | a `run` returning a value not assignable to `Infer<output>` fails typecheck (`// @ts-expect-error` test), and so does a wrong return with an output the first two overloads reject (overload 3's `output?: undefined`); `fileOutput` requires a `FileResult`; define time throws for: GET/DELETE query field that is an object, `anyOf` or `null` (and arrays of them), an output mixing object and non-object branches, an object-form output with `ok`, a `date-time` without the pattern; a fixture action of each form of §1b replies as that table says on the web route and over MCP, including a result carrying `ok: false` (web still says `ok: true`) and `undefined` (`{ ok: true }` / `{}`); `outputCheck: 'throw'` throws on a bad result, `'off'` does nothing; `tools/list` carries `outputSchema` (object and wrapped forms, none for files, none without `output`); MCP sends the stripped copy (an undeclared field is absent from `structuredContent`); a mismatching result over MCP is `isError` with the "do not run it again" text and no `structuredContent`, an audit row `ok`/`output_mismatch`, and one `onError({ stage: 'output' })` whose message has no value from the result; every existing door test green |
| **P3** document | new `src/contract/{index,openapi,agree,changes,route}.ts` and tests, `src/client/index.ts` (stub), `package.json` exports `./contract` and `./client`, `packages/server/README.md` rows | a fixture registry (raw upload, file download, GET with arrays, unbound action, public route, `{custom}` route, splat, sensitive, `agent: false`) yields a document matching a committed fixture `tests/fixtures/openapi.fixture.json`; the same build twice is byte-identical; duplicate `operationId` throws; `assertContractAgrees` passes on the fixture and fails, naming the action, for each of: a tool with an altered input, a dropped operation, a wrong route path, a tool for a sensitive action; `openApiRoute` for a viewer: the reply JSON (as a string) contains no name, title or tag that only an admin action has, its `info.version` differs from the admin's, and it has no `/api/actions/{name}` path; `x-maxBytes` is emitted and `assertContractAgrees` passes over it; `contractChanges` classifies one example of each breaking kind; one-off `npx @redocly/cli@2.91.0 lint` on the fixture is clean, the `x-maxBytes` field included (pasted in the PR, not a dependency) |
| **P4** client and types | `src/contract/typescript.ts` and test, new `tests/contract-types.type.test.ts`, `tests/fixtures/contract.fixture.gen.ts`, `src/client/index.ts` and `client.test.ts` | emitted types equal `Infer` for every fixture form (type test under `tsc`); `createActionClient` builds the right method, path (encoded), query (repeated keys) and body for json, query, input and raw routes; `path()` matches the server's `gateRequestFor` path for the same input; `client/index.ts` has no value import (a test reads it) |
| **R1** release | three `package.json` versions, `CHANGELOG.md` (lines for P1-P4; `Route.output` and `McpToolDef.outputSchema` are additive, not breaking), `releases/`, `base-app` version lines | `kit-release --check` imports `node/contract/index.js` and `node/client/index.js` with plain Node; root `npm run verify` green locally, and the PR's required GitHub `verify` status check green (glassyard's branch rule blocks the merge without it) |
| **T1** template wiring | `base-app/server/contract.test.ts`, `base-app/openapi.json`, `base-app/shared/contract.gen.ts`, `base-app/src/core/api/routes.gen.ts`, `base-app/src/core/api/actions.ts` (client + `send`), `base-app/src/core/api/README.md`, `base-app/server/routes/index.ts` (mount `openApiRoute`), `base-app/server/routes/exempt.ts`, `base-app/server/testing.ts` (`outputCheck: 'throw'`), `base-app/server/main.ts` (`'log'` in development), `base-app/package.json` (`contract:update`), `base-app/biome.json`, `base-app/.oxlintrc.json`, `base-app/server/services/actions/notifications.ts` (outputs for its 8 actions, the first proof), `base-app/server/services/actions/data.ts` (`list_transactions` only: `anyOf` of its two object replies, the real mixed-shape case) | snapshot test green; one real reply of each output form (object: `mark_notification_read`; `anyOf` of objects: `list_transactions` with and without a page query; none: any action still on the ratchet; value form: a template action of that form if one exists, else named as covered by P2's fixture) is sent through its web route, checked with `assertResponseMatches`, and through the MCP door's `tools/call`, its `structuredContent` validated against the tool's `outputSchema`; agreement test green against the real MCP `tools/list` and the assistant's offered tools; `GET /api/openapi.json` as viewer omits admin operations and as admin includes them; `CONTRACT_OUTPUT_TODO` lists the other actions still without one (51 on 21 Dec 2026: the template has 60); the notifications page works through `actions.call` (run the app, mark one read: expected and observed in the PR) |
| **T2a** outputs: account, users, agent access | `services/actions/{account,users,agent-access}.ts`, regenerated files, `contract.test.ts` (list shrinks) | `outputCheck: 'throw'` green across the whole e2e suite; list shrinks by 17; any GET action refused by the new define-time rules is named in the PR with its fix |
| **T2b** outputs: data, catalog | `services/actions/{catalog,data,queries,visuals}.ts`, regenerated files, `contract.test.ts` | same; visual results stay without `output` only if their union cannot be said as an `anyOf` of objects (§1b refuses a mixed one; named in the PR) |
| **T2c** outputs: files, conversations, platform | `services/actions/{files,conversations,platform}.ts`, regenerated files, `contract.test.ts` | same; `get_file` uses `fileOutput`; `CONTRACT_OUTPUT_TODO` empty or each entry with a reason |
| **T3** pages on the typed client | `src/core/api/endpoints.ts`, `endpoints.test.ts`, `shared/api.ts` (action response types become aliases of `ActionOutput<…>`), `server/shared-boundary.test.ts` (allows `import type` from `./contract.gen.ts` only), `scripts/check-rules.mjs` (new rule: no `apiGet`/`apiPost` to an action path outside `src/core/api/`), `apiPaths` built from `actions.path` | typecheck green with the aliases (proof the hand types equalled the schemas, or the diff fixed); `npm run verify` green; three pages exercised in the running app |
| **D1** glassyard-templates | `base-app/package.json` pins, lockfile, and T1's file list for that repo | as T1, in that repo; its full verify |
| **D2** the author's site | same | as T1, plus `assistantTools` from its `assistantRegistry`; its full verify |
| **H1** another app | `hub/package.json` pins, lockfile, `hub/server/services/actions/package-view.ts`, new `hub/server/contract.test.ts`, new `hub/openapi.json` | the cast is gone and typecheck is green; snapshot test green; `assertAgentComplete` (its J8 test) unchanged; `verify:affected` green. Waits for another app's server-package J9 |

## 7. Risks

- **Provider handling of `anyOf`/`oneOf` in input schemas.** The note in `schema.ts` says providers
  handle them unevenly. They are allowed (another app uses them), but the template keeps them out of
  inputs: P1 adds no input use, and a later input use names its tested providers in its PR.
- **Output checks are off in production.** A result can drift from its schema between tests; the
  page would not notice, MCP would (fail closed, §1c). The e2e suite running with `'throw'` is the
  guard; actions with thin test coverage are the gap.
- **Generated-file churn.** Every action change touches three generated files; T2a-T2c are
  sequential for that reason. Conflicts are resolved by regenerating, never by hand.
- **A stale page after deploy** calls the new server with the old client. Unchanged from today;
  `contractChanges` makes the breaking ones visible in the PR.
- **The served document grows the surface.** It is rebuilt from what the caller may already run,
  via the same `list` as `GET /api/actions`, so its tags and version say nothing about admin
  actions; P3 tests that by string search.
- **A write ran but its MCP reply failed the check.** The agent is told not to run it again and
  the audit row says it ran; a person still has to fix the action's shape.
- **Public repo.** The fixture registry uses generic names only; no app's document is committed here
  except the template's.

## 8. Unverified

- That the document is valid OpenAPI 3.1.1 beyond our own tests: only the one-off Redocly lint in P3.
  The bare-`maxBytes` failure is from a Redocly 2.91.0 run reported in review; that `x-maxBytes`
  and the `date-time` pattern lint clean is expected (`x-` keys are allowed) but not yet run.
- That Claude Code, Codex CLI or any MCP client uses `outputSchema` well; only the official SDK's
  conformance test (already pinned) will be run against it.
- Exact action counts per downstream file (taken from the template on 20 Dec; D1, D2 and H1
  re-count).
- The coverage pass had no second, independent researcher; the four seats were mine alone.
- Transitive dependency counts are from dry runs on Linux on 20 Dec 2026, not audited trees.

## Open questions

1. **Bearer access to REST.** A chat assistant's "action" integration needs OpenAPI plus a bearer
   token on REST routes. Offering that is a second agent door (grants, audit, role cap, rate
   limit) beside MCP. Not in this spec; recommended later only if such an integration is wanted
   for a package app.
2. **Should the served document exist in every app**, or only where someone reads it? This spec
   mounts it in the template (it costs one route); D1, D2 and H1 may leave it off.
3. **Visual unions.** If `AgentVisual` cannot be said with `anyOf` of objects, the visual actions
   keep no `output` and stay on the ratchet with that reason (T2b decides).

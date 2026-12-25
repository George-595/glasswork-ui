# @glassyard/server

The server core every app built on the base app shares: HTTP, databases, logging, mail, file
storage, ids and input schemas. One copy, released with the kit, so a fix made for one app reaches
every app on its next bump. The design and the plan for what comes next are in
[`docs/SERVER-PACKAGE.md`](../../docs/SERVER-PACKAGE.md).

## Entries

| Import | What |
|---|---|
| `@glassyard/server/http` | `node:http` server, router (`:param`, `*splat`), JSON envelope, cookies, Origin check, auth policy, security headers and CSP, shield (robots, sitemap, scanner paths), static files, SSR glue, SSE, internal requests, safe log paths, `readRawBody`, `fileResult` and `sendFile` (safe download headers, ETag/304) |
| `@glassyard/server/actions` | `defineAction` (the one contract: REST binding (`body: 'raw'` for a file), effect, role, `sensitive`, `agent`, `grant: 'always'`, `redact`), the registry, `actionRoutes`, `assertAgentComplete` (every route an action or exempt with a reason), `dispatch` and `gateRequestFor` (gate, check, execute for an action a door found; the MCP door and the assistant both run on it) |
| `@glassyard/server/assistant` | `createAssistant`: the in-app assistant's loop (run, saved chats, approvals for `confirm` actions, history trimming, `toDisplay`) behind an `AssistantStore` the app implements over its tables (`memoryAssistantStore` for tests). The app passes the registry the model may use (used as given), `instructions`, `visuals`, `messageOf`, `gate`; every tool call goes through `dispatch` (`docs/ASSISTANT-AND-FILES.md`) |
| `@glassyard/server/contract` | server-only: `buildOpenApi` (one OpenAPI 3.1.1 document from the actions: `x-maxBytes`, security schemes, the `ApiError` envelope, a content-hash `info.version`), `openApiRoute` (rebuilt per caller, so a viewer never sees admin operations), `assertContractAgrees` (actions, document, real MCP `tools/list`, assistant tools and the client's route table say the same), `assertResponseMatches`, `contractChanges` (breaking and additive lines for a PR), `contractTypes` and `contractRoutes` (the generated `shared/contract.gen.ts` and `routes.gen.ts`) (`docs/CONTRACT.md`) |
| `@glassyard/server/client` | browser-safe, imports nothing: the `ActionRoute` types and `createActionClient`, which builds the call (method, encoded path, query, body) for a generated route table and hands it to the app's own `send` |
| `@glassyard/server/mcp` | the MCP door: every action an agent may see, as its person, read-only until a write is granted, audited; opt in with `approvals` + `approvalUrl` and a `confirm` action becomes a tool that answers with an approval link the person decides on, then runs once (`docs/AGENT-ACCESS.md`) |
| `@glassyard/server/agents` | the package's own agent tables (`SERVER_MIGRATIONS`, namespace `server`) and `createAgentStore`: the door's grants, audit and database-backed limit, `authenticate`, connections, write grants, `approvals` (the door's approval links) with `listApprovals` and `decideApproval`, audit list, `sweep`, `forgetUser` |
| `@glassyard/server/oauth` | `createAgentOAuth`: the OAuth 2.1 sign-in for agents (PKCE S256, Client ID Metadata Documents, RFC 9728/8414 documents, rotating refresh families, RFC 7009 revoke) and the consent calls `readRequest`, `approveRequest`, `denyRequest`; `devClient` pre-registers `DEV_PROOF_CLIENT_ID` for a local run (refused when `NODE_ENV` is `production`) |
| `glassyard-mcp-proof` (bin) | `scripts/mcp-oauth-proof.mjs`: signs in as a test user, approves as the dev client and runs the MCP flow against a running app (read, refused write, grant, write, audit, revoke); an app's acceptance runs it. Not an import |
| `@glassyard/server/platform` | the platform tables every app shares (`PLATFORM_MIGRATIONS`, namespace `platform`, `BASELINE_PROVIDED_BY`, adopted without touching an existing database), their repositories (`createPlatformRepositories(db)`: users, sessions, auth tokens, audit, jobs with `claimNext`, notifications, outbound emails, app settings), `checkPlatformSchema`, the wire types and the collaborator interfaces with their no-ops (`src/platform/README.md`) |
| `@glassyard/server/jobs` | the job queue: `createJobsService` (enqueue in the caller's transaction, polling runner, retries with backoff, schedules, the admin `list` and `retry`), `defineJob`, `PermanentJobError`, `registerHousekeeping` (`retention`, `sweeps`). Options: `prefix:*` handlers, `start(kinds)` for a process that runs only some kinds, `idleAfterMs` with `activity()`, `createError` |
| `@glassyard/server/realtime` | `createRealtimeHub`, `EventBus`, `createEventsService`: audiences for one session, roles or admins, a per-stream `filterFor` (a filter that throws sends that stream nothing) |
| `@glassyard/server/outbox` | the mail outbox (development mail masked before it is stored, dev links, an idempotent send job) and the mail templates (the app passes its palette in) |
| `@glassyard/server/notifications` | `createNotificationsService`: a kinds registry, locked kinds that cannot be switched off, `onNotify(tx)` inside the caller's transaction (nothing after a rollback), preferences upsert with `ON CONFLICT` |
| `@glassyard/server/settings` | `createSettingsService`, `CORE_SETTINGS`: visibility levels ranked by role, `writeBy`, `guard`, `validate`, `parseStored`, writes in the caller's transaction; registries stay in each app |
| `@glassyard/server/limits` | `RateStore` with `memoryRateStore` and `databaseRateStore` (insert-first counting across instances, hashed keys, a hit survives the caller's rollback, closed when the database is down unless `failOpen`), `sweep`; `visitorKey(address)`, the key for any limit per address (a home's IPv6 /64 counts as one); table `rate_limit_hits` (`platform:003_rate_limits`). On SQLite never call the database store's `hit` inside a transaction: its own write waits on that transaction's lock and hangs |
| `@glassyard/server/auth` | `createAuthService` (`login` and `loginWithVerifiedEmail` share one counted, gated, noticed, padded path; `proven` skips only the email-wide limit; `viewAs`, `sessions.pinnedColumn`), `createTokenService`, `createCredentialsService`, `createAccountService`, `hashPassword`, `verifyPassword`, `checkPasswordPolicy` (`extraBlocked`), `toSessionUser`, `effectiveRole`; refusals via `createError` |
| `@glassyard/server/llm` | Anthropic and Gemini adapters and `createLlmClient`: `effort`, `jsonSchema`, `cacheSystem`, `cache`, images, `forceTool`, cache token counts, `onUsage`; a stream that fails part-way keeps its billed usage; a non-loopback base is refused under `NODE_ENV=test` without an injected fetch; `LlmClient<P>` |
| `@glassyard/server/trace` | the package's own tracer, shaped on `@opentelemetry/api` (no SDK, no dependency): `createTracer`, `noopTracer`, sinks (`memorySink`, `logSink`, `recentTraces`), `parseTraceparent`, the attribute allowlist and span-name pattern that keep every request value off a span, `fromOtelApi` to swap in the official API. Nothing is exported; off until an app passes a tracer (`src/trace/README.md`) |
| `@glassyard/server/errors` | error groups in the app's own database: `createErrorStore` (`capture` never throws or blocks), the versioned fingerprint, `ERROR_MIGRATIONS` (namespace `errors`), alert rules (new, regressed, rising), the delivery outbox `errorDelivery` and `watchProcess` (`src/errors/README.md`) |
| `@glassyard/server/db` | one `DbClient` over SQLite (`node:sqlite`), Postgres (`pg`) and MySQL (`mysql2`); transactions, after-commit hooks, the migrator with namespaced sets, `verifySchema`, introspection |
| `@glassyard/server/db/testing` | `openTestDb(target, { migrations })` for tests on all three databases |
| `@glassyard/server/log` | JSON-lines logger |
| `@glassyard/server/mail` | mail transports: `log` (nothing leaves the machine) and `resend` |
| `@glassyard/server/storage` | file storage behind one interface |
| `@glassyard/server/schema` | JSON-Schema inputs that also type the handler; `fileInput` (base64, sniffed, `FileValue`) |
| `@glassyard/server/ids` | `newId()`, UUIDv7 |
| `@glassyard/server/register` | the types an app registers (its role union, its auth levels) |

## Using it in an app

Pin the release beside `@glassyard/ui` and `@glassyard/colors`, always the same version
([`docs/USING-THE-KIT.md`](../../docs/USING-THE-KIT.md)). Then tell the package your types once, in a
file the server compiles:

```ts
// server/register.ts
import type { Role } from '../shared/api.ts';

declare module '@glassyard/server/register' {
  interface Register {
    role: Role;
  }
}
```

Routes name an auth level (`public`, `user`, `admin` by default). An app with other levels
registers `authLevel` and passes its own `authorize` policy to the server; an unknown level is
refused (403), never let through. Migrations stay in the app and are passed in:
`migrate(db, MIGRATIONS)`.

## Wiring agent access (docs/AGENT-ACCESS.md)

```ts
migrate(db, [
  { namespace: 'app', migrations: APP },
  { namespace: 'platform', migrations: PLATFORM_MIGRATIONS, providedBy: BASELINE_PROVIDED_BY },  // after app
  { namespace: 'server', migrations: SERVER_MIGRATIONS },
]);
const store = createAgentStore({ db, loadUser, resource: `${origin}/api/mcp` });
const oauth = createAgentOAuth({ db, store, origin, consentPath: '/connect/agent', redirectHosts: [...],
  ip: (ctx) => clientAddress(ctx) });  // required: the app's proxy-aware address
createApiServer({ routes: [...appRoutes, ...oauth.routes, ...createMcpRoutes({ ..., authenticate: store.authenticate,
  grants: store.grants, audit: store.audit, limit: store.limit, resourceMetadataUrl: oauth.urls.protectedResourceMetadata })],
  routedPrefixes: oauth.routedPrefixes });
```

`/.well-known/` and `/oauth/` are not under `/api`: without `routedPrefixes` (`isRouted`, `http/server.ts`) the static files and the app shell answer them. The `users` table is the app's, so the agent tables have no foreign key to it: the app calls `store.forgetUser(id)` when it deletes a person, `store.revokeAllForUser(id, reason)` on a password change or "sign out everywhere", and `store.sweep()` daily. `resource` (the MCP URL, the audience every token is compared to) and `ip` (the caller's address, which `/oauth/authorize`, `/oauth/token` and `/oauth/revoke` are limited by) are required: behind a proxy the socket address is the proxy's, so pass the app's own. `allowHttpClientIds` is for tests and throws when `NODE_ENV` is `production`; so does `devClient`, a pre-registered client (`glassyard-mcp-proof`, any loopback callback) that lets a local run complete the sign-in, which no real client document can (the fetch refuses `http:` and loopback addresses). `npx glassyard-mcp-proof --base <url> --email … --password … --read <action> --write <action>` (`scripts/mcp-oauth-proof.mjs`, plain Node) runs the whole flow against a running app with that client and exits 0 only if every step matched: 401 challenge, both metadata documents, PKCE sign-in, consent, tools, a read, a refused write, the grant, the write, the audit rows, a revoke. A wrong `code_verifier` burns the code on purpose (a thief with the code must not get to keep guessing); the honest client starts again. `clientHosts` entries match exactly like `redirectHosts`; write `*.example` to allow subdomains. Redirect hosts are deny-by-default (loopback callbacks excepted); the app's consent page calls `readRequest` / `approveRequest` / `denyRequest` through actions marked `agent: false`.

## Wiring tracing and error alerts

Both are opt-in; an app that passes neither behaves exactly as on 1.0.62 (no span, no new log field, no capture). Make one tracer and one error store, then give the HTTP server an `observe`:

```ts
const recent = recentTraces();
const tracer = createTracer({ service: { name: 'my-app', version: RELEASE }, sinks: [logSink(log), recent] });
const errors = createErrorStore({ db, log, release: RELEASE, enqueue });  // migrate(db, [..., { namespace: 'errors', migrations: ERROR_MIGRATIONS }])
createApiServer({ ..., observe: { tracer, errors, recent } });
```

Every request then makes one `server` span named by the route template (`GET /api/things/:id`, never the path), and every log line of the request carries `traceId` and `spanId`. An unexpected error (never an `HttpError`) marks the span, and after the span has ended the server hands the error and the request's spans to `errors.capture`. An incoming `traceparent` is ignored unless `incomingTraceparent: 'link'`, and then it is a link, never the parent: an outside caller does not choose our trace id or sampling. `/api/health` makes no span (`untraced`). Nothing leaves the process; there is no exporter.

## Adopting the platform tables (`docs/SERVER-PLATFORM.md`)

Every app made the platform tables in its own baseline. The `platform` set declares the same tables and says which of the app's migrations already made them (`BASELINE_PROVIDED_BY`), so an existing database gains two ledger rows and no other change. `npm run db:platform-check` (the template's `server/cli/platform-check.ts`, `checkPlatformSchema`) reads a database's catalogue, never a row, and lists what is missing, different or added by the app. Copy the template's `server/platform-adoption.test.ts` against your own `MIGRATIONS`; the package's own proof is `tests/platform-adopt.integration.test.ts`.

## Rules

- **No app code.** Nothing here imports from an app, `shared/`, React or the kit; an oxlint
  override on `packages/server/src/**` fails the check if it does. Types the app owns come in
  through `register.ts`; behaviour comes in as options.
- **No dependencies.** `pg`, `mysql2` and `vite` come from the app, which installs the ones it uses; the package loads each lazily, only when that driver or dev server is chosen. They are not declared as peers here: exact pins would clash with every app's own pin, and ranges break the 7-day quarantine check. The npm package does declare them, as optional peers with ranges (`scripts/public-build.mjs`).
- **Plain Node can load it.** Source is erasable TypeScript; the release also carries a `node/`
  JavaScript copy (Node will not strip types under `node_modules`), and `kit-release --check`
  imports every entry under plain Node before a release goes out.
- **The error envelope** (`ApiErrorBody`) is declared here and in the app's `shared/api.ts`; a type
  test in the app fails the build if they drift.
- **Public.** glassyard is public: nothing about any one app, house, employer or person goes in.

## Checks

```bash
npm run typecheck   # tsc
npm test            # vitest; Postgres and MySQL suites need TEST_POSTGRES_URL / TEST_MYSQL_URL
```

`npm run test:db` in `base-app` starts both databases and runs this package's database suites,
then the app's.

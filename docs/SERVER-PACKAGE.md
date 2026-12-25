# `@glassyard/server`: the shared server core

Status: spec, 16 Dec 2026. Milestone 1 is built from this page; milestone 2 (agent-drivable apps, section 6) is the next design.

## Why

Every app built on the base app carries its own copy of `base-app/server/infra`: the HTTP layer
(router, cookies, JSON envelope, security headers, shield, SSE, static files, SSR), the database
layer (three drivers, the migration runner, after-commit hooks) and the log, mail and storage
adapters. The copies have drifted in both directions. Measured across four downstream apps on
16 Dec 2026: the template is ahead on some fixes (mail bodies masked in development, the
`/llms.txt` summary, the first-visit theme cookie) and every app is ahead on others (splat routes,
query redaction in logs, SQLite durability pragmas, `includeSubDomains` HSTS, JSON-LD in the CSP,
a sitemap, Vercel socket guards). A security fix made in one copy reaches none of the others.

The UI already solved this: `@glassyard/ui` and `@glassyard/colors` ship as pinned, versioned releases.
The server core moves to the same model.

## What the best do, and what we take from it

| Practice | Where it comes from | What we do |
|---|---|---|
| One versioned package, consumed by pinning; never copied | the kit's own release flow (`scripts/kit-release.mjs`); "paved road" platform teams | `@glassyard/server` ships in the kit release, same tarball flow, same sha512 lock |
| The paved road must be easier to stay on than to fork | platform-engineering practice | every app difference found in the drift becomes an **option** (table below), so no app needs to edit the core |
| Composition stays in the app | Fastify/Hono style: the framework gives factories, the app wires them | the package exports factories and types; `main.ts` in each app still reads config and wires layers |
| Contract-first: one definition says what each operation takes and returns, and every surface is generated from it | ts-rest, oRPC, Builder.io's agent-native actions (the template's `defineAction` already follows it) | the action is the contract: REST route, typed client call, assistant tool and MCP tool all come from it (section 6) |
| Node refuses to strip types under `node_modules` | Node's TypeScript docs | the release carries a plain-JS `node/` copy next to `src/`, exactly as `@glassyard/colors` does |

Rejected: moving to tRPC or oRPC (a rewrite of every route for a property a type map and one
test give us); a runtime schema library for responses (a dependency for checks the type system
already makes at build time; request bodies keep `lib/schema.ts`).

## 1. Where it lives and how it ships

- `packages/server` in this repo, published as `@glassyard/server`, released by
  `scripts/kit-release.mjs` into `releases/glassyard-server-<version>.tgz`.
- **One kit version** for `ui`, `colors` and `server`: they move together, so an app has one
  number to bump and `scripts/check-kit-versions.mjs` checks one set of lines. A release that
  changes only one package still raises all three.
- The release manifest exports **every subpath entry** three ways, as colors does for `.`:
  `{ types: ./src/x.ts, node: ./node/x.js, default: ./src/x.ts }`. Vitest, Vite and `tsc` read
  `src/`; Node at run time reads `node/`. `kit-release --check` unpacks the server tarball into a
  scratch `node_modules` and imports every entry with plain Node (no type stripping): a release
  whose `node/` build is missing or broken fails the check.
- `vite`, `pg` and `mysql2` are bare dynamic imports inside the package, and resolve from the app,
  which installs the ones it uses. They are not declared as peers: the 7-day check refuses a
  range, and an exact peer pin would clash with each app's own pin.
- The base app in this repo depends on the workspace copy; an exported app or a downstream app
  pins the release URL.
- Licence: the kit's (MIT). This repo is public: nothing app-specific, nothing about
  any one deployment, no third-party code that is not ours to relicense.

## 2. What is in it (milestone 1)

Subpath entries only, no root barrel, so an import says which layer it reaches:

| Entry | Holds | From |
|---|---|---|
| `@glassyard/server/http` | `createApiServer`, `dispatch`, `HttpError`, `sendJson`/`sendError`/`readJsonBody`, cookies, encoding, security headers, `createShield`, SSE writer, static handler, SSR handler and sources, internal GET, `loggablePath`, the route types | `server/infra/http/*` |
| `@glassyard/server/db` | `DbClient` types, `createDbClient`, the sqlite/postgres/mysql clients, URL parsing, placeholders, errors, `withAfterCommit`/`afterCommit`, the migration runner (migrations are a **required argument**, section 2a), dialect helpers, schema introspection, test-database helpers | `server/infra/db/*` minus the app's own migrations |
| `@glassyard/server/log` | the JSON-lines logger | `server/infra/log` |
| `@glassyard/server/mail` | transports (log, Resend) and their types | `server/infra/mail` |
| `@glassyard/server/storage` | file storage (local) and its types | `server/infra/storage` |
| `@glassyard/server/schema` | the small JSON Schema validator and `Infer` | `server/lib/schema.ts` |
| `@glassyard/server/ids` | `newId()` (UUIDv7) | `server/lib/ids.ts` |
| `@glassyard/server/register` | the `Register` interface an app augments with its role union and auth levels (type-only) | new |

### 2a. Migrations: namespaced from M1

Today `migrate.ts` imports the app's `MIGRATIONS` as its default and refuses (a) an applied id it
does not know and (b) a pending id that sorts before the last applied one. Both checks are right
for one list and wrong for two: when M2 adds the package's own migrations, every live database
would be refused. So M1 changes the runner, before anything depends on it:

- `migrate(db, sets)` where `sets` is `{ namespace: string; migrations: Migration[] }[]`, required.
  The app's set has namespace `app`.
- The ledger (`schema_migrations`) keeps its columns; an id is stored as `<namespace>:<id>`
  except in the `app` namespace, whose ids stay bare, so **no existing database changes**.
- Unknown-id and order checks run **per namespace**. Sets apply in the order given (the package's
  first, from M2), each set in id order.
- `verifySchema(db, sets)` the same. A test applies `app` only, then `server` + `app`, on all
  three databases.

Not in milestone 1, by design: the platform services (auth, sessions, tokens, credentials,
outbox, jobs, realtime, notifications, settings) and the LLM adapters. They own tables, so they
need the package to own migrations first (milestone 2). The app's migrations, repositories,
routes and services stay in the app.

## 3. Boundary rules (each one checked)

1. The package never imports app code: no `shared/`, `src/`, `server/`, `lib/` of an app. Types
   it needs from the app are generic parameters (`Principal<Role extends string>`,
   `Route<Level extends string>`). **Who may call a route is the app's policy**, not the
   package's: `dispatch` takes `authorize(route, principal) => void` (the level is `route.auth`) (throw `HttpError`
   401/403 to refuse). The package exports `standardPolicy` for `public | user | admin`; an app
   with a `manager` level or a must-change-password gate passes its own. Checked by oxlint
   `no-restricted-imports` on `packages/server`.
2. No runtime dependencies. `pg` and `mysql2` come from the app, loaded with a
   dynamic `import()` only when that driver is chosen (as today).
3. Erasable TypeScript only (no enums, namespaces, parameter properties), relative imports end
   in `.ts`: the `node/` build is a pure strip.
4. The wire envelope (`ApiErrorBody`) is declared in the package; `shared/api.ts` keeps its own
   copy (it imports nothing), and a type test proves the two are the same shape.
5. A change in behaviour is a minor version and a CHANGELOG line; a change an app must act on
   (renamed export, new required option) is marked **Breaking** with the one-line fix.

## 4. Reconciliation: every drift becomes an option

Default = today's template behaviour unless the change is a plain fix, which every app gets.

| Area | Difference found | In the package |
|---|---|---|
| router | `*name` splat segment capturing the rest of the path | fix: supported |
| router | per-route `anyOrigin` for a public form that changes nothing a forger wants | option on `Route` |
| router, server | request log line keeps only allow-listed query keys | fix: `loggablePath(target, { query })` redacts every query value unless the app allow-lists keys for a path pattern; the invitation token redaction stays |
| server | what counts as "routed, not the SPA" is hard-coded to `/api` | option `routedPrefixes` (default `['/api/']`); `/.well-known/` never falls to the SPA shell |
| security headers | `includeSubDomains` on HSTS | option `hsts.includeSubDomains` (default off: it is a promise about every subdomain) |
| security headers | JSON data blocks (`application/ld+json`) need no script hash | fix |
| security headers, static | extra `connect-src` sources (a websocket relay) | option `connect` |
| ssr | public pages that may sit in a shared cache | option `publicPages` + `PUBLIC_PAGE_CACHE` |
| ssr | first-visit theme cookie | already in the template, kept |
| internal GET | forward the caller's cookie to in-process API calls | fix |
| sse, internal GET | `req.socket` may be absent under a serverless adapter | fix: guarded |
| security headers | `worker-src 'self'` for a service worker | option `workerSrc` |
| server | a host split (one process answering two hostnames with different route sets) | stays in the app: it wraps the `shield` hook, which already runs first on every request |
| router | role levels beyond public/user/admin; a must-change-password gate | `authorize` policy (rule 1) |
| server | an app that runs behind a CDN shield turns the in-process shield off | already optional (`shield` absent) |
| shield | `/llms.txt` summary line | template, kept |
| shield | `origin` → `/sitemap.xml` and a `Sitemap:` line | option |
| after-commit | `isAfterCommitTx`, `snapshotTo` passed through | fix |
| sqlite | durability pragmas (WAL, NORMAL sync, busy timeout, cache) | fix for file databases; `:memory:` unchanged |
| sqlite | `snapshotTo(file)` online backup | added to `DbClient` as optional |
| sqlite | refuse a database path that leaves a verified storage volume | option `volume` |
| dialect | `seq` and `caseSensitive` column helpers | fix |
| introspect | composite and inline (`ALTER TABLE … CONSTRAINT … REFERENCES`) foreign keys | fix |

Every row lands with a test in `packages/server`. Development mail bodies being masked is an
outbox change (a service), so it moves in M2, not here.

## 5. Testing

- The infra tests move with their code into `packages/server` and run under its own
  `vitest` and `tsc`. `npm run test:db` (sqlite, Postgres, MySQL) runs the driver tests there.
- The base app's end-to-end suite (`app.test.ts`, `hardening.test.ts`, the SSR tests) runs
  unchanged against the package: that is the proof the move changed no behaviour.
- `npm run verify` at the root covers both.

## 6. Agent-drivable apps: one action contract (milestone 2)

George, 16 Dec 2026: "an MCP access can do everything a user could do on the app ... every read,
write ... I can restrict those as of and when I want to ... all to be read-only by default", and
"linked, obviously, to the logged in user's authentication account". This replaces the type-only
route table first drafted here: MCP needs a runtime input schema for every tool, so the contract
must exist at run time, and the template already has one in `defineAction`.

The full design, prior art and build order are in [`AGENT-ACCESS.md`](AGENT-ACCESS.md); this is
the summary.

- **The action is the contract.** Every operation a person can do (each read, write, form field,
  choice and upload) is one `defineAction` with an input schema (`@glassyard/server/schema`, plain
  JSON Schema, which MCP takes as is), a response type, an effect (`read`, `visual`, `write`) and
  the least role. From it come: the REST route (`/api/...`, method and path declared on the
  action), the typed client call, the in-app assistant's tool and the MCP tool.
- **The agent is the signed-in user.** MCP clients (Claude Code, Codex CLI, any agent) connect
  with MCP OAuth 2.1 against the app's own sign-in; a tool call runs with that person's
  principal through the same `authorize` policy and role checks, so an agent can never do more
  than its user.
- **Read-only by default, writes granted per action.** Each connection starts with read and
  visual actions only; the owner grants a write action (or a group of them) to a connection and
  can revoke it at any time. Grants are rows, checked on every call, audited.
- **Audited.** Every agent call is logged with the connection, the user, the action, the input
  digest and the outcome.
- **Complete by check.** A test builds the route table with every option on and fails on any
  route that is neither action-backed nor on a short exemption list with a reason (sign-in,
  OAuth itself, the event stream, health). A file upload is an action whose input names a file
  (MCP sends bytes base64-encoded, or a resource link).
- **Typed both ways.** The client's calls are generated from the actions, and a check refuses raw
  `apiGet`/`apiPost` outside `src/core/api/`, so a changed response breaks the page that reads it
  at compile time.
- **Prior art to lift, not rebuild:** another app's MCP protocol core (dual protocol era) and its
  OAuth 2.1 door, compared against the official MCP TypeScript SDK before choosing; the
  template's `defineAction`, approvals and visual results.

## 6a. Route input is declared beside the auth level (17 Dec 2026)

George said yes to the architecture audit's practices on 17 Dec. This one belongs to the
package. Actions already check auth and input in one place. A plain route checks auth in the
router, but checks its input by hand in the handler (`body.ts`, `readJsonBody` plus `typeof`
tests), so a new route can forget.

Prior art: Fastify validates `schema.body` before the handler runs, Hono uses validator
middleware, and tRPC and oRPC use `.input()`. Ours is the JSON Schema subset in `schema.ts`
that actions already use. The choice is to **enhance**: no new library.

- `Route.input` is required on every POST, PUT, PATCH and DELETE route. It takes one of
  three forms:
  - `{ json: ObjectSchema, maxBytes? }`: the router reads the body (default limit 16 KiB),
    validates it, and passes the value as `ctx.body`. A failure is 400 `invalid_body` naming
    the field. This runs after authorize and the gate, and before the handler.
  - `{ none: true }`: any body is ignored and never read.
  - `{ custom: '<reason, 12 or more characters>' }`: the handler reads the body itself. This
    covers raw files, streams, the generic action door and MCP, each with its reason.
- `defineRoute({ ..., input: { json: S } , handler })` types `ctx.body` as `Infer<S>`.
- `assertRouteInputs(routes)` throws for a mutating route without `input`, or for a custom
  reason under 12 characters. `actionRoutes` and the MCP and OAuth routes declare theirs. The
  template's route test calls it, so a new route cannot skip it.
- Template: login, view-as, accept-invite, forgot and reset password, agent run and LLM
  complete move to `json` schemas, which retires `body.ts`. Where a schema cannot say it (a
  role that may be null), the route keeps `custom` with that reason, or the schema subset
  gains the missing piece, with tests.

## 7. Milestones

| # | Scope | Done when |
|---|---|---|
| M1 | `packages/server` with section 2 and every row of section 4; namespaced migrations; the base app consumes it; release `1.0.39` | root `npm run verify` green, `test:db` green on three databases, the base app's e2e unchanged, release tarball checks |
| M2 | Agent-drivable apps (section 6): actions as the one contract, REST + client + assistant + MCP from it, MCP OAuth as the user, per-action write grants (read-only default), agent audit log, the completeness check; template converted. Its tables are the first package-owned migrations (namespace `server`) | every template route action-backed or exempt with a reason; Claude Code connects, reads, is refused a write, is granted it, writes, and the audit shows all four |
| M3 (**done**, 16 Dec 2026, kit 1.0.50; the build is in [`SERVER-PLATFORM.md`](SERVER-PLATFORM.md)) | Platform services move in with package-owned migrations. Measure `services/` drift first (auth differs in all four apps): auth and sessions, tokens, credentials, passwords, rate limit, outbox, jobs, realtime hub, notifications, settings core; LLM adapters | the same, plus a downstream app's existing database migrates forward with no change in its tables |
| M4+ | Downstream apps move one at a time, each in its own PR: delete the copied infra, import the package, keep its options in `main.ts`, adopt actions with a ratchet | that app's full verify green on the PR head; the running app checked through its own entry point |

## 8. Later, noted

- An OpenTelemetry hook on the request (a span and the trace id in the log line; MCP carries
  `traceparent`).
- An OpenAPI file generated from the actions, beside the MCP tool list: specified in [`CONTRACT.md`](CONTRACT.md) (20 Dec 2026).
- Whether the template keeps MySQL: no app runs it in production. George's call.

## 9. Risks

- **An app relied on a drifted behaviour that becomes an option with a different default.**
  Each app's migration PR sets its options to what it has today; the table in section 4 is the
  checklist.
- **Third eye, 16 Dec:** five points on the first draft (migration runner, generic auth levels,
  missing drift rows, the `node/` build, contract holes); all five are folded in above.
- **Two copies of the envelope type.** The type test in rule 4 catches a difference.
- **A release that forgets the `node/` build.** `kit-release --check` unpacks the tarball and
  imports every `node/` entry with plain Node before it passes.
- **Another app moves last, after its in-flight work.** Its startup wiring, action guard and policy,
  action catalogue and SQLite open are being changed by other jobs now. When it moves, the
  package must keep what another app has there: a guarded open that never creates a missing
  database file, and the delivery-snapshot lock. Auth, sessions, HTTP, shield and jobs are
  clear to share earlier.

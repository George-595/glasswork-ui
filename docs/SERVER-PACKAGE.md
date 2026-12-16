# `@apps/server`: the shared server core

Status: spec, 16 Dec 2026. Milestone 1 is being built from this page.

## Why

Every app built on the base app carries its own copy of `base-app/server/infra`: the HTTP layer
(router, cookies, JSON envelope, security headers, shield, SSE, static files, SSR), the database
layer (three drivers, the migration runner, after-commit hooks) and the log, mail and storage
adapters. The copies have drifted in both directions. Measured across four downstream apps on
16 Dec 2026: the template is ahead on some fixes (mail bodies masked in development, the
`/llms.txt` summary, the first-visit theme cookie) and every app is ahead on others (splat routes,
query redaction in logs, SQLite durability pragmas, `includeSubDomains` HSTS, JSON-LD in the CSP,
a sitemap, Vercel socket guards). A security fix made in one copy reaches none of the others.

The UI already solved this: `@apps/ui` and `@apps/colors` ship as pinned, versioned releases.
The server core moves to the same model.

## What the best do, and what we take from it

| Practice | Where it comes from | What we do |
|---|---|---|
| One versioned package, consumed by pinning; never copied | the kit's own release flow (`scripts/kit-release.mjs`); "paved road" platform teams | `@apps/server` ships in the kit release, same tarball flow, same sha512 lock |
| The paved road must be easier to stay on than to fork | platform-engineering practice | every app difference found in the drift becomes an **option** (table below), so no app needs to edit the core |
| Composition stays in the app | Fastify/Hono style: the framework gives factories, the app wires them | the package exports factories and types; `main.ts` in each app still reads config and wires layers |
| Contract-first routes: one table says what each route returns | ts-rest, oRPC | a type-only `ApiContract` in `shared/api.ts`; the server's route table and the client's calls are both checked against it (section 6) |
| Node refuses to strip types under `node_modules` | Node's TypeScript docs | the release carries a plain-JS `node/` copy next to `src/`, exactly as `@apps/colors` does |

Rejected: moving to tRPC or oRPC (a rewrite of every route for a property a type map and one
test give us); a runtime schema library for responses (a dependency for checks the type system
already makes at build time; request bodies keep `lib/schema.ts`).

## 1. Where it lives and how it ships

- `packages/server` in this repo, published as `@apps/server`, released by
  `scripts/kit-release.mjs` into `releases/apps-server-<version>.tgz`.
- **One kit version** for `ui`, `colors` and `server`: they move together, so an app has one
  number to bump and `scripts/check-kit-versions.mjs` checks one set of lines. A release that
  changes only one package still raises all three.
- The release manifest exports **every subpath entry** three ways, as colors does for `.`:
  `{ types: ./src/x.ts, node: ./node/x.js, default: ./src/x.ts }`. Vitest, Vite and `tsc` read
  `src/`; Node at run time reads `node/`. `kit-release --check` unpacks the server tarball into a
  scratch `node_modules` and imports every entry with plain Node (no type stripping): a release
  whose `node/` build is missing or broken fails the check.
- `vite`, `pg` and `mysql2` are bare dynamic imports inside the package, so they are declared as
  optional `peerDependencies` (`peerDependenciesMeta.optional`) and resolve from the app.
- The base app in this repo depends on the workspace copy; an exported app or a downstream app
  pins the release URL.
- Licence: the kit's (PolyForm Shield). This repo is public: nothing app-specific, nothing about
  any one deployment, no third-party code that is not ours to relicense.

## 2. What is in it (milestone 1)

Subpath entries only, no root barrel, so an import says which layer it reaches:

| Entry | Holds | From |
|---|---|---|
| `@apps/server/http` | `createApiServer`, `dispatch`, `HttpError`, `sendJson`/`sendError`/`readJsonBody`, cookies, encoding, security headers, `createShield`, SSE writer, static handler, SSR handler and sources, internal GET, `loggablePath`, the route types | `server/infra/http/*` |
| `@apps/server/db` | `DbClient` types, `createDbClient`, the sqlite/postgres/mysql clients, URL parsing, placeholders, errors, `withAfterCommit`/`afterCommit`, the migration runner (migrations are a **required argument**, section 2a), dialect helpers, schema introspection, test-database helpers | `server/infra/db/*` minus the app's own migrations |
| `@apps/server/log` | the JSON-lines logger | `server/infra/log` |
| `@apps/server/mail` | transports (log, Resend) and their types | `server/infra/mail` |
| `@apps/server/storage` | file storage (local) and its types | `server/infra/storage` |
| `@apps/server/schema` | the small JSON Schema validator and `Infer` | `server/lib/schema.ts` |
| `@apps/server/ids` | `newId()` (UUIDv7) | `server/lib/ids.ts` |
| `@apps/server/sse` | the SSE parser (client and server share it) | `lib/sse.ts` |
| `@apps/server/contract` | `ApiContract` helpers: typed route builder, `checkContract` | new (section 6) |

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
   package's: `dispatch` takes `authorize(level, principal, route) => void` (throw `HttpError`
   401/403 to refuse). The package exports `standardPolicy` for `public | user | admin`; an app
   with a `manager` level or a must-change-password gate passes its own. Checked by oxlint
   `no-restricted-imports` on `packages/server`.
2. No runtime dependencies. `pg` and `mysql2` are optional peer dependencies, loaded with a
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
| server | a host split (one process answering two hostnames with different route sets) | option `hostRoutes(host) => routes` hook; the app keeps its own host rules |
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

## 6. The route contract (closes "nothing checks that server and client agree")

`shared/api.ts` gains one type-only table:

```ts
export interface ApiContract {
  'GET /api/health': { auth: 'public'; response: HealthResponse };
  'POST /api/auth/login': { auth: 'public'; body: LoginBody; response: LoginResponse };
  // one line per route
}
```

- **Server:** routes are declared with `route<ApiContract>()('POST /api/auth/login', handler)`.
  The handler keeps today's shape but answers with `ctx.reply(status, body)`, whose `body` must
  be the contract's `response` (a mechanical change from `sendJson(ctx.res, status, body)`; the
  status code stays the handler's). `ctx.params` is typed from the path (`:id` → `{ id: string }`,
  template-literal types) and `ctx.query` from the contract's `query`. The route's auth level
  comes from the contract, so the table and the contract cannot disagree. Handlers that stream
  (SSE) or send bytes declare `response: Stream` or `response: Bytes` and write to `res` themselves.
- **Completeness, both ways, at compile time:** the app keeps
  `const CONTRACT: Record<keyof ApiContract, true> = { … }`. A missing key and an extra key are
  both type errors (an object literal), so no parsing of `shared/api.ts`. A test then builds the
  route table **with every option on** (demo, dev sign-in) and fails on any route without a key in
  `CONTRACT` and any key with no route. One line covers a parameterised family such as
  `/api/actions/:name` (actions carry their own input schemas).
- **Client:** `apiCall('GET /api/auth/invite/:token', { params, query, body })` returns
  `Promise<Response>` for that key, with params, query and body typed from the contract.
  `src/core/api/endpoints.ts` is built on it, and a check (`scripts/check-rules.mjs`) refuses
  raw `apiGet`/`apiSend` outside `src/core/api/`, so nothing bypasses the contract.
- **Adoption:** the template converts every route in milestone 1. A downstream app can adopt
  route by route: the completeness test takes an allow-list of uncontracted routes and fails if
  that list grows (a ratchet).

## 7. Milestones

| # | Scope | Done when |
|---|---|---|
| M1 | `packages/server` with section 2, every row of section 4, the contract (section 6); the base app consumes it; release `1.0.39` | root `npm run verify` green, `test:db` green on three databases, the base app's e2e unchanged, release tarball checks |
| M2 | Platform services move in with package-owned migrations (namespace `server`, section 2a). Measure `services/` drift first (auth differs in all four apps): auth and sessions, tokens, credentials, passwords, rate limit, outbox, jobs, realtime hub, notifications, settings core; LLM adapters | the same, plus a downstream app's existing database migrates forward with no change in its tables |
| M3+ | Downstream apps move one at a time, each in its own PR: delete the copied infra, import the package, keep its options in `main.ts`, adopt the contract with a ratchet | that app's full verify green on the PR head; the running app checked through its own entry point |

## 8. Risks

- **An app relied on a drifted behaviour that becomes an option with a different default.**
  Each app's migration PR sets its options to what it has today; the table in section 4 is the
  checklist.
- **Third eye, 16 Dec:** five points on the first draft (migration runner, generic auth levels,
  missing drift rows, the `node/` build, contract holes); all five are folded in above.
- **Two copies of the envelope type.** The type test in rule 4 catches a difference.
- **A release that forgets the `node/` build.** `kit-release --check` unpacks the tarball and
  imports every `node/` entry with plain Node before it passes.

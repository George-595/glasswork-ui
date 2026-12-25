# M3: the platform services move into `@glassyard/server`

Status: spec, 16 Dec 2026 (revised after review the same day). Milestone 3 of
[`SERVER-PACKAGE.md`](SERVER-PACKAGE.md) (section 7). M1 and M2 are merged (kit 1.0.44). Builders work
from this page and the template; nothing is pasted from a private app. Where a private app is ahead,
the behaviour is described here and written fresh.

Apps measured (16 Dec 2026, by `diff`): **T** the template (`base-app`) and three private apps, **A**,
**B** and **C** (C moves last, SERVER-PACKAGE.md section 9). This repo is public: private apps are
named by letter only, and their own migration ids and tables are not written here.

## 1. Drift, measured

"Same" means the only differences are import paths (`@glassyard/server/*` in T, `../infra/*` elsewhere).

| Area (files) | Result | Better version, and what it becomes |
|---|---|---|
| sessions, user record (`session-user.ts`, repos `users`, `sessions`, `auth-tokens`) | same in all four; C adds one clause to `setActingRole` | C's clause: a session pinned to a shared device can never clear its role cap. **Option** (`sessions.pinnedColumn`) |
| tokens, passwords, password policy | same; the common-passwords list differs by one line (the app's own name) | **Option** `extraBlocked` words. The `.txt` list becomes a `.ts` module (the `node/` build only copies `.ts`) |
| rate limit (`rate-limit.ts`) | same (in-memory) in all four; C also has a database limiter used for sign-in only | C: counted in the database, so a scaled-out host shares one budget. **Fix**: one `RateStore` interface, memory and database stores (section 4, J7) |
| auth (`auth.ts`) | behaviour differs in all four | C: one sign-in path whatever proves the person (`loginWithVerifiedEmail`), a sign-in gate, database limits. One app's external sign-in path moves onto this shared path in M4. A: cosmetic |
| credentials, account | A = B = C (C's date formatter is cached: cosmetic); T ahead | T: a password reset, change or "sign out others" also revokes agent connections (M2). **Fix** everywhere |
| outbox, mail templates | A = B = C; T ahead | T: development mail bodies masked before insert, token links kept in memory only (`devMailLinks`). **Fix** everywhere. Templates import `@glassyard/colors`, which the package may not: the palette becomes an **option** |
| jobs (`jobs.ts`, repo `jobs`) | B and C each ahead in different ways | C: a stop() while a poll is in flight lets that poll re-arm after the next start(), giving two poll loops: **bug, fixed by a generation counter**. C: `prefix:*` handlers, `start(kinds)` (a process that runs only some kinds). B: `idleAfterMs` + `activity()` (stop polling while idle so a sleeping host can sleep). All **options**. B's parallel schedule enqueue: cosmetic, not taken |
| housekeeping | C adds its own prune jobs | stays the app's: it registers its own jobs. **Options** `retention` overrides, `sweeps` |
| realtime hub (`events.ts`) | T = A = B; C ahead | C: audience "one session", audience "editors", a per-stream `filter`. **Options**, generalised to `publishToRoles(roles)` |
| notifications | C adds a locked kind; B adds a push hook | **Options**: a kinds registry (`inAppLocked`, defaults), `onNotify(tx, …)` inside the transaction |
| settings core | T = A (registry content differs); B cosmetic; C far ahead | C: visibility levels ranked by role (a middle level between public and admin), `parseStored`, keys written only by their action, keys changed only from some origins, cross-key validation, writing inside the caller's transaction. **Options**. Registries stay in each app |
| settings repo | B adds `claim` by **catching a duplicate-key error** | breaks the rule "ON CONFLICT behind `db.driver`, never a caught duplicate". Not taken; if needed, the package adds `claim` with `ON CONFLICT` |
| LLM adapters (`infra/llm`, `services/llm.ts`) | gemini, http same; anthropic and types differ | T: `available()`. B: `effort`, `jsonSchema` (structured output), `cacheSystem`. C: images, `forceTool`, top-level `cache`, cache token counts, **usage kept on a stream that fails part-way (it was billed): fix**, `onUsage` hook, a guard that refuses a non-loopback base under `NODE_ENV=test` with no injected fetch: **fix**. C's local model stays in C; `LlmClient<P extends string>` lets it type itself |

### App migrations that touch platform tables (every one, checked by `grep` of each app's migrations)

| App | Made the platform tables | Later app migrations that reference a platform table |
|---|---|---|
| T | `001_baseline` (users, files, sessions, auth_tokens, audit_events, notifications, notification_preferences, jobs, outbound_emails, app_settings, plus demo tables), `003_view_as` (`sessions.acting_role`, the audit action list) | `002_agent`: two FKs to `users` |
| A | same two, statements identical (`diff`: imports only) | `002_agent` (identical to T's); 1 more app migration adds an FK to `users` |
| B | same two, identical | `002_agent`; 2 app migrations add FKs to `users`; its other 11 touch app tables only |
| C | same two (its baseline has no demo tables; platform statements identical) | `002_agent`; 17 app migrations add FKs to `users`; 1 of them also adds nullable columns and indexes to `users` and `sessions` (one column an FK from `sessions` to an app table); 1 adds an index on `users`; 1 creates a rate-hit table of exactly J7's shape. None references `sessions(id)` or any other platform table |

**What is proven, and why the rest is unaffected.** The identity claim ("the package's `platform`
statements are the statements the app ran") is proven for the baseline and view-as statements only,
by the statement check (section 3, rule 2) and the adoption test (section 5). Every later app
migration above only points at `users(id)` (the primary key the baseline made, unchanged by the
platform) or adds its own nullable columns and indexes. Adoption writes ledger rows and runs no DDL on
those tables (section 5, step 4), so those FKs, columns and indexes are untouched. What could break
them later is a future platform migration, which the rules at the end of section 3 forbid.

Every app's ledger and checksum (`sha256(JSON.stringify(statements))`) and dialect type strings
match the package's (the package dialect only adds `seq` and `caseSensitive`).

## 2. What moves, and the option surface

New subpath entries (no root barrel). Routes, actions, seed, data, views, the assistant loop, files
service, push, each app's settings registry and notification kinds stay in the app.

| Entry | Holds | Options beyond today's template |
|---|---|---|
| `@glassyard/server/platform` | `PLATFORM_MIGRATIONS` (namespace `platform`), `BASELINE_PROVIDED_BY`, `createPlatformRepositories(db)` (users, sessions, auth tokens, audit, jobs, notifications, outbound emails, app settings), `checkPlatformSchema`, the wire types, the collaborator interfaces (`Outbox`, `Notifier`, `StreamDisconnector`, `AgentRevoker`, `Publish`, `RateStore`, `RateHit`) and their no-ops | repositories name every column; never `SELECT *`. The jobs repository's `claimNext({ kinds?, prefixes? })` is here (J1) |
| `@glassyard/server/jobs` | `createJobsService`, `defineJob`, `PermanentJobError`, `registerHousekeeping` | `idleAfterMs`; `start(kinds?)`; `prefix:*` kinds; `retention`; `sweeps` |
| `@glassyard/server/realtime` | `createRealtimeHub`, `EventBus`, `createEventsService` | `publishToSession`, `publishToRoles`; `filterFor(sessionId)` |
| `@glassyard/server/outbox` | `createOutbox`, `renderEmail`, `maskTokenLinks` | `palette` (required: the app builds it from `@glassyard/colors`), `devMailLinks` |
| `@glassyard/server/notifications` | `createNotificationsService` | `kinds` (label, description, defaults, `inAppLocked`), `onNotify` |
| `@glassyard/server/settings` | `createSettingsService`, `CORE_SETTINGS` (workspace name, maintenance), `SettingError` | below |
| `@glassyard/server/limits` | `memoryRateStore`, `databaseRateStore` (with its own `rate_limit_hits` repository), `createRateLimiter` (kept name: the synchronous in-memory counter T's uploads use) | `store`, `failOpen` |
| `@glassyard/server/auth` | auth, tokens, passwords, password policy, credentials, account, `toSessionUser`, `effectiveRole` | below |
| `@glassyard/server/llm` | the adapters (anthropic, gemini, http), `createLlmClient`, `createLlmService` | the request fields and `onUsage` from section 1 |

```ts
// @glassyard/server/platform (interfaces; stores in @glassyard/server/limits)
export interface RateHit { undo(): Promise<void> }          // a good sign-in takes its count back
export interface RateStore {
  /** Counts an attempt; null when over `max` in the last `windowMs` (the attempt is not kept). */
  hit(name: string, key: string, max: number, windowMs: number): Promise<RateHit | null>;
  clear(name: string, key: string): Promise<void>;
  sweep(now: Date): Promise<number>;                       // rows older than the longest window (24 h)
}
// databaseRateStore(db: DbClient, { failOpen?: readonly string[]; log; now? })

// @glassyard/server/settings
export interface SettingDef<T> {
  default: T;
  visibility: string;                 // a level name from `levels`; 'public' | 'admin' by default
  parse(raw: unknown): T;             // throws SettingError with a message fit to show
  parseStored?(raw: unknown): T;      // a stored value read more leniently than a new one
  writeBy?: 'action';                 // refused from PUT /api/settings (code 'use_action')
  guard?: string;                     // a name the app's `guard` option understands
}
export interface SettingsOptions<V> {
  registry: { [K in keyof V]: SettingDef<V[K]> };      // app keys spread over CORE_SETTINGS
  levels?: { order: readonly string[]; rankOf(role: string): number; audience(level: string): string | null };
  guard?(name: string, ctx: unknown): { code: string; message: string } | null;
  validate?(merged: V): { key: keyof V & string; message: string } | null;
  publish?: Publish; now?: () => Date; cacheMs?: number;
}
// update(body, actor, ip, { internal?: true, tx?: DbExecutor, ctx?: unknown })
// `audience(level)`: where a change at that level is published ('*', a role group, or null = never).

// @glassyard/server/auth
export interface AuthOptions {
  sessionTtlHours: number;
  limits: RateStore;                  // section 6, decision 1
  maxFailures?: number; windowMs?: number;
  verifiedMinMs?: number;             // default 300, like forgot-password's forgotMinMs
  notifier?: Notifier; agents?: AgentRevoker;
  onViewAs?(sessionId: string, role: string, acting: string | null): void;
  signInGate?(user: SessionUser, tx?: DbExecutor): Promise<boolean>;
  sessions?: { pinnedColumn?: string };   // a non-null value blocks clearing the acting role
  sleep?(ms: number): Promise<void>;
}
// login(email, password, ip, ua) and loginWithVerifiedEmail(email, ip, ua) share one path: three
// counted limits (taken before the transaction opens), the gate (checked again inside it), the
// new-device notice, the audit lines. Refusals: login answers 'invalid_credentials' ("Email or
// password is incorrect.") for unknown, refused or wrong. loginWithVerifiedEmail answers
// 'sign_in_refused' ("This account can't sign in here. Ask an admin for an invitation.") for unknown,
// gated or limited alike, and every outcome, success included, is padded to at least verifiedMinMs.
// checkPasswordPolicy(pw, { extraBlocked?: readonly string[] })
```

**The database store** (J7). `hit` inserts the attempt's row first, then counts the bucket in the
window including that row; over `max`, it deletes the row and refuses. Insert-first is race-free
across instances on all three databases: each insert commits before its count, so of two parallel
attempts the later count always sees the earlier row and the limit is never exceeded; under a burst
both may be refused, the safe side, and a refused row is never kept, so hammering cannot hold a
bucket shut. Hits go through the root `DbClient` in their own autocommit statements, never a
caller's `tx`, so a rolled-back sign-in keeps its count; the auth flow therefore counts **before** it
opens its transaction (on SQLite a write through the root client inside a transaction would hang).
When the database errors: a limit named in `failOpen` lets the attempt through and logs
`rate_limit.unavailable` at warn; every other limit refuses. Default `failOpen: []`; T passes the
upload limits only. Sign-in, token and forgot-password limits are always closed. Buckets are
`<name>.<sha-256 of key, 40 hex>`, so no email or address sits in a row in clear.

Roles: every app's `users.role` CHECK is `admin | editor | viewer`, so the platform owns that
vocabulary; an app's registered `role` must equal it (a type test). The audit action list is the
platform's too: a new action is a platform migration; an app's private audit uses its own table.

## 3. Adopting an existing database without touching its tables

The platform tables were made by each app's own `001_baseline` and `003_view_as`. An applied
migration may never change, so those stay in every app forever. The package's `platform` set
declares the same tables; an app tells the runner which of its own migrations already made them.

```ts
export interface MigrationSet {
  namespace: string;
  migrations: readonly Migration[];
  /** Migrations of this set that an app migration already made: this set's id -> the app id. */
  providedBy?: Readonly<Record<string, string>>;
}
// platform set: 001_platform (identity + platform tables of T's baseline, demo tables left out),
// 002_view_as (T's 003 statements), 003_rate_limits (job J7).
export const BASELINE_PROVIDED_BY = { '001_platform': '001_baseline', '002_view_as': '003_view_as' };
// the app: [{ namespace: 'app', … }, { namespace: 'platform', migrations: PLATFORM_MIGRATIONS,
//            providedBy: BASELINE_PROVIDED_BY }, { namespace: 'server', … }]
// An app whose own migration already made a later platform migration's exact objects may map that
// one to its own id too (e.g. `'003_rate_limits': '<its id>'`); the statement check decides.
```

Runner rules (job J0, `packages/server/src/db/migrate.ts`):

1. **Code checks first, before any lock or statement.** `indexSets(sets, driver)` refuses with
   `MigrationError`: `providedBy` on the `app` set or on a set listed before `app`; a value that names
   no migration in the `app` set; provided ids that are not a prefix of the set's ordered ids; a
   provided migration whose statements (whitespace runs collapsed, trimmed), for the running driver,
   do not appear in order within the provider's (the message names the first missing statement).
   These are pure functions of the code and `db.driver`, so `migrate` and `verifySchema` both refuse
   before `CREATE TABLE IF NOT EXISTS schema_migrations`, the lock or any set: nothing is applied on
   any driver, MySQL included.
2. **A provided migration never runs.**
3. Its ledger row (`platform:<id>`, its own checksum, the existing columns) is written in the same
   transaction as the provider's row (SQLite, Postgres), or straight after it (MySQL, where DDL
   commits anyway). A run that finds the provider applied and the row missing writes the row
   first: that is how an existing database adopts, and how a MySQL run cut off between the two
   recovers.
4. Then the set's other migrations run as usual. History and checksum checks treat provided rows
   like any other. `verifySchema` treats a missing provided row as pending (`SchemaBehindError`), so
   a deploy's migrate step writes it.
5. **Rollback.** `migrate` today calls `checkHistory(…, false)`, so an older build that migrates at
   boot (T's `app.ts`) would throw on `platform:001_platform`. J0 makes `migrate` tolerate exactly
   what `verifySchema` tolerates: rows of a namespace the code has no set for, and ids that sort
   after a known set's last migration. They are logged through a new optional fourth argument,
   `{ warn? }`, with the same message and `{ newer }` fields as `verifySchema`; the return stays
   today's `string[]`, so callers do not change. A deleted or renamed id that sorts before the set's
   last one, and a changed checksum, still throw.
6. `schema_migrations` keeps its columns. Nothing marks a row as provided.

Rules for apps and platform migrations from here on: an app may add nullable columns and indexes
to a platform table in its own migrations (C already does), never alter or drop what the platform
made. A platform migration never rebuilds a table on SQLite (copy, drop, rename), because that
would drop an app's added columns, FKs and indexes; it adds columns, or it is not written. A future
app migration must not depend on a platform migration that is not provided (on a fresh database
the app set runs first): every app's test suite builds fresh databases, so this fails at once.

## 4. Build jobs (one PR each, in this order)

Every job keeps the template's file names and exported signatures (the app file becomes a thin
re-export or wrapper), so `base-app/server/services/index.ts` is untouched until J10 and the
template's e2e suite (`app.test.ts`, `account-flows.test.ts`, `platform.test.ts`,
`notifications.test.ts`, `hardening.test.ts`, `transactions.test.ts`) runs unchanged as the proof.
**After J1, J2 to J7 and J9 run in parallel; J8 waits for J7; no file appears in two rows.**

| Job | Files (only these) | Depends | Done when |
|---|---|---|---|
| J0 runner | `packages/server/src/db/{migration,migrate,index}.ts`, `migrate.test.ts`, new `migrate-provided.integration.test.ts`, `db/README.md` | – | each section 3 rule has a test on SQLite, Postgres, MySQL, including: a refusal on MySQL leaves `schema_migrations` absent or row-for-row unchanged; an older code's `migrate` over a ledger with `platform:*` rows and with a newer `platform` id applies nothing, warns, and does not throw |
| J1 platform schema | new `packages/server/src/platform/**` (migrations, repositories including jobs `claimNext({ kinds?, prefixes? })` with exact-kind and `prefix:%` matching and its tests, `schema-check.ts`; the adoption test is `tests/platform-adopt.integration.test.ts`, since `src/` may not import `tests/fixtures`); `package.json` exports for **every** M3 entry (empty `index.ts` stubs for J2–J9); `README.md` rows for all of them; new `CHANGELOG.md`; `tests/fixtures/template-v1.ts`; base-app `infra/db/migrations/index.ts`, `repositories/{users,sessions,auth-tokens,jobs,notifications,outbound-emails,app-settings,records}.ts` (re-exports; `records.ts` keeps its demo repos), new `server/cli/platform-check.ts`, new `server/platform-adoption.test.ts` | J0 | section 5 tests green; `platform-check` passes on a fresh and an adopted database of each driver; release R1 |
| J2 jobs | `src/jobs/**`; base-app `services/{jobs,housekeeping}.ts` | J1 | generation fix, `prefix:*`, `start(kinds)`, `idleAfterMs` each tested; `sweeps` (`{ name, run(now) }[]`) run daily, one failing does not stop the others. J2 never imports `limits` |
| J3 realtime | `src/realtime/**`; base-app `services/events.ts` | J1 | session and role audiences, a failing filter sends nothing |
| J4 outbox | `src/outbox/**`; base-app `services/{outbox,mail-templates}.ts` | J1 | masking and dev links as today; palette passed in |
| J5 notifications | `src/notifications/**`, `src/platform/notifications.ts`; base-app `services/notifications.ts` | J1 | the preferences upsert uses `ON CONFLICT` behind `db.driver` (today it catches a duplicate, which aborts a Postgres transaction); a locked kind cannot be switched off; `onNotify` runs in the transaction, nothing after a rollback |
| J6 settings | `src/settings/**`, `src/platform/app-settings.ts`; base-app `services/settings.ts` | J1 | the settings upsert uses `ON CONFLICT` behind `db.driver`, not a caught duplicate; levels, `writeBy`, `guard`, `validate`, `parseStored`, write in a caller's transaction |
| J7 limits | `src/limits/**` (stores, the `rate_limit_hits` repository, `sweep`); in `src/platform/` only `migrations.ts` (adds `003_rate_limits`), and `tests/platform-adopt.integration.test.ts` (steps 4 and 7); base-app `services/rate-limit.ts` | J1 | parallel burst never admits more than `max` on all three; refused attempt keeps nothing; a hit survives the caller's rollback; database down: closed by default, open and logged for a `failOpen` name; keys stored hashed |
| J8 auth | `src/auth/**` (with `common-passwords.ts`); base-app `services/{auth,tokens,passwords,password-policy,credentials,account,session-user,platform-deps}.ts`, delete `common-passwords.txt` | J7 | verified-email path counted, gated, notified, padded (known and unknown accounts take at least `verifiedMinMs`, by an injected `sleep`), one `sign_in_refused` refusal; agent revocation kept; a `proven` sign-in (email verified by the external provider) skips the email-wide limit, so wrong passwords from strangers cannot lock the owner out of external sign-in (pair and address limits still apply) |
| J9 llm | `src/llm/**`; base-app `infra/llm/**`, `services/llm.ts` | J1 (its `package.json` export) | every section 1 field tested against a recorded fetch |
| J10 wiring | base-app `services/index.ts` (passes the limits store's `sweep` into housekeeping `sweeps`), `services/README.md`, delete wrappers that only re-export, `docs/SERVER-PACKAGE.md` M3 row; version lines and release R2 | all | root `npm run verify` and `test:db` green; `kit-release --check` imports every new `node/` entry |

`rate_limit_hits` (J7) has `id` (`d.id`), `bucket VARCHAR(100)`, `created_at` (`d.timestamp`), all NOT
NULL, `pk_rate_limit_hits`, `ix_rate_limit_hits_bucket_created_at (bucket, created_at)`,
`ix_rate_limit_hits_created_at (created_at)`, no foreign key.

**`checkPlatformSchema(db)`** (J1, `src/platform/schema-check.ts`) and `server/cli/platform-check.ts`:
read-only. It runs only catalogue reads (`introspect()`: `sqlite_master` and PRAGMAs,
`pg_catalog`/`information_schema`, `information_schema`), never `migrate`, never a write, and reads
no rows of any table. It compares the live platform tables (columns, types, nullability, PK, FKs,
indexes, checks) with the expected shape per driver, `src/platform/expected-shape.ts`, which a
`test:db` case regenerates from a fresh database and fails on drift. Output: `missing` (an error, exit
1), `different` (an error), `extra` (an app's added nullable column or index: listed, allowed).
Object names only, no data.

## 5. Proving "an existing database migrates forward with no change in its tables"

`packages/server/tests/platform-adopt.integration.test.ts`, run by `npm run test:db` on all three:

1. **Before.** Migrate an empty database with `tests/fixtures/template-v1.ts` (frozen copies of T's
   public `001_baseline`, `002_agent`, `003_view_as`) plus `SERVER_MIGRATIONS`, exactly the sets M2
   writes. Insert a row into every platform table.
2. **Snapshot.** `introspect()` of every table; every table's rows ordered by key; the ledger.
3. **Forward.** Migrate with `[app, platform + BASELINE_PROVIDED_BY, server]` through a client
   wrapper that records every statement.
4. **Assert.** No `CREATE`, `ALTER`, `DROP` or `INSERT` other than into `schema_migrations` ran
   (until J7; after J7 the only DDL is J7's table and indexes); introspection and rows equal the
   snapshot; the ledger gained exactly the provided rows (and, after J7, `platform:003_rate_limits`).
5. Again: nothing applied; `verifySchema` passes; `checkPlatformSchema` reports no `missing` or
   `different`.
6. **Fresh equals adopted.** A fresh database migrated with the same sets introspects the same.
7. **Rate table already made** (J7). A fixture app whose own migration made `rate_limit_hits` in
   J7's exact shape, with `'003_rate_limits'` provided: zero DDL in step 4.
8. **Refusals.** A provider missing one platform statement, a provider id not in code, and a
   `providedBy` set listed before `app` each throw `MigrationError` from the code check, before the
   lock: on MySQL the test asserts `schema_migrations` is absent (empty database) or unchanged
   row-for-row (adopted database), and no other table changed.
9. **Rollback.** After step 3, `migrate` and `verifySchema` with the step 1 sets apply nothing,
   warn with the `platform:*` ids and do not throw.

`base-app/server/platform-adoption.test.ts` repeats 1–5 with the template's real `MIGRATIONS` and
`MIGRATION_SETS`. A runs the same statements (section 1), so this test is its proof too; in M4 each
app copies it against its own `MIGRATIONS`.

## 6. Decisions for the owner (recommended answer first)

1. **Rate-limit store default: database for every limit (recommended)**, or memory. The template
   deploys to serverless functions where each instance holds its own in-memory budget, so today's
   forgot-password and token limits are per instance. Cost: one row per attempt, swept daily.
2. **Run `platform-check` against each app's live database before that app's M4 PR merges
   (recommended).** It reads the catalogue only and prints object names, no rows, so no personal
   data leaves production. Needs his say-so to use each app's production connection string on his
   Mac. Without it, M4 relies on the fixture tests alone. Note that the M4 deploy's own migrate step
   does write: the provided ledger rows (and the rate table where an app has none).
3. One app's external sign-in path moves onto the shared verified-email path in M4, which changes
   its refusal message to the shared one. Treated as a fix unless he objects.

## 7. Risks

- **Whitespace or dialect drift makes a provider fail the statement check.** Safe failure (refused
  before anything runs); the fix is a corrected `providedBy`, never an edited migration.
- **A later package migration adds a name an app already added** (an index on `users`). Each
  platform migration PR lists its new object names and greps the four apps' migrations;
  `platform-check` on the live databases shows the app's extras.
- **A default that differs from what an app does today.** Each app's M4 PR sets its options to its
  current behaviour; section 1 is the checklist.
- **Duplicated wire types** (`SessionUser`, email and job summaries) in the package and each
  `shared/api.ts`: one type test per pair, as for `ApiErrorBody`.
- **C has the most drift and moves last.** Its larger settings registry, extra session columns and
  local model stay in it; the package must keep its guarded open and snapshot lock (M1).
- **Unverified:** no private app's real database has been migrated with this runner; only fixtures.
  The insert-first counting argument assumes autocommit inserts (read committed or stronger); J7's
  parallel test is the proof on each driver.

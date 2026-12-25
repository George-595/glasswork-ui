# @glassyard/server/platform

The tables every app built on the base app shares (users, files, sessions, auth tokens, the audit
log, notifications and their preferences, jobs, the mail outbox, settings), their repositories and
the interfaces the services built on them take. The plan is `docs/SERVER-PLATFORM.md`.

- `migrations.ts`: `PLATFORM_MIGRATIONS` (`001_platform`, `002_view_as`): the statements every app's
  own baseline already ran, kept character for character. `BASELINE_PROVIDED_BY` names which app
  migration made each, so an existing database adopts them with two ledger rows and no change
  to a table. Never edit a shipped migration; never write one that rebuilds a table on SQLite
  (it would drop an app's added columns, keys and indexes): add a column or an index, or don't.
- `users.ts`, `sessions.ts`, `auth-tokens.ts`, `audit.ts`, `jobs.ts`, `notifications.ts`,
  `outbound-emails.ts`, `app-settings.ts`: one factory per table group over a `DbExecutor` (the client or a transaction's
  `tx`), mapping rows to wire records. Every column is named, never `SELECT *`. No business rules.
  `createPlatformRepositories(db)` builds them all. `jobs.claimNext({ workerId, now, kinds?, prefixes? })`
  takes the next due job by exact kind or `prefix:` match, atomically.
- `types.ts`: the wire types (`User`, `AuditEvent`, `PlatformRole`) and the collaborator interfaces
  (`Outbox`, `Notifier`, `StreamDisconnector`, `AgentRevoker`, `Publish`, `RateStore`, `RateHit`)
  with their no-ops. An app's `shared/api.ts` keeps its own copy of the wire types; a type test in
  the app proves they are the same.
- `schema-check.ts`, `expected-shape.ts`: `checkPlatformSchema(db)` compares a live database's
  platform tables with the declared shape, per driver, from catalogue reads alone. The shape is
  generated: `UPDATE_EXPECTED_SHAPE=1 npm run test:db` rewrites it, and the same test fails when
  it has drifted from the migrations.
- **May import:** `../db` and Node built-ins. **Never:** app code, another service entry.
- **Tests:** `jobs.integration.test.ts` here. The proofs that read the frozen template database sit in
  `tests/` (the lint rule that keeps `src/` free of app code forbids `src/` importing `tests/`):
  `platform-adopt.integration.test.ts` shows an existing database migrates forward with no change in
  its tables (SERVER-PLATFORM.md section 5), `platform-schema-check.integration.test.ts` holds
  `expected-shape.ts` to the migrations. `tests/fixtures/template-v1.ts` is the frozen template
  database they adopt. All run on SQLite always and on Postgres and MySQL under `npm run test:db`.

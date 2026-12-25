# server/infra/db (this app's migrations and schema rules)

The database drivers, the migrator and the test helpers are in `@glassyard/server/db` (its README says how they
behave). What stays here is this app's own:

- `migrations/`: the app's migrations, in order (see its README). `server/app.ts` and `server/cli/migrate.ts`
  pass the list to `migrate(db, MIGRATIONS)` and `verifySchema(db, MIGRATIONS)`.
- [`SCHEMA.md`](SCHEMA.md): ER overview, every table, the conventions.
- `schema-conventions.test.ts`: checks the live schema against those conventions on SQLite, Postgres and MySQL.

## Tests

- Postgres and MySQL suites are skipped unless `TEST_POSTGRES_URL` / `TEST_MYSQL_URL` are set. `npm run test:db`
  starts the containers (`../../../compose.yaml`), sets them, and runs the package's database suites and then
  this app's. The cross-database repository suite is `server/repositories.contract.test.ts`.

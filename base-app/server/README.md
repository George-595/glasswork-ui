# server/

The Node API (`node:http`, TypeScript run directly by Node's type stripping). `main.ts` is the
only file that reads config and wires the layers:

```
routes/ → services/ → repositories/ → infra/db (DbClient: sqlite | postgres | mysql)
            └→ infra/llm (Anthropic, Gemini)
@glassyard/server/http (server, router, cookies, static, sse)   @glassyard/server/log (JSON lines)   config/ (env, once)
                                       └→ @glassyard/server/mail (log, resend)
```

Each arrow is one-way and linted (`base-app/.oxlintrc.json`). Start-up: env → migrate → seed
(empty tables; development demo data and the dev admin) → services → routes → listen.

- **Background work** runs inside the server process: `main.ts` starts the job runner
  (`services/jobs.ts`) after `listen` and, on SIGTERM, stops it (a grace period for running jobs) before the
  database closes. Scheduled housekeeping, the mail outbox and the maintenance gate
  (`routes/maintenance.ts`, passed to the HTTP server as its `gate`) hang off it. See `services/README.md`.
- **Realtime and notifications:** `GET /api/events` (a server-sent stream) is served by `services/events.ts`'s
  `RealtimeHub` (`createServices(...).realtime`: `publish`, `publishToAdmins`, `broadcast`, `disconnectSession`,
  `disconnectUser`); `services/notifications.ts` is the `Notifier` and the inbox. A notification is published
  only after its transaction commits (`@glassyard/server/db` (`after-commit.ts`)).
- Sign-in flows and the account (accept an invitation, forgot and reset password, change password,
  sessions, profile, avatar upload) are `services/{tokens,credentials,account,files,password-policy}.ts`
  over `routes/{auth-flows,account,files}.ts` and `@glassyard/server/storage`. They use the mail outbox, the
  notifier and the realtime hub only through the structural types in `services/platform-deps.ts`.
- **Agent access** (`docs/AGENT-ACCESS.md` in the repo root): `services/agent-access.ts` builds the package's agent store
  and OAuth sign-in (connections, write grants, approval links for `confirm` actions, audit, the database-backed limit; `createServices(...).agentAccess`),
  `services/actions/agent-access.ts` is what the consent page and the Agent access page call (all `agent: false`, so no
  agent and not the in-app assistant ever sees them) and `routes/agent-access.ts` mounts `POST /api/mcp`, `/oauth/*` and
  `/.well-known/*`, all answering 404 until the admin setting `agents.enabled` is on. A password change, "sign out other
  sessions", a password reset and a suspension end the person's connections (`AgentRevoker` in `services/platform-deps.ts`,
  called after the commit). The migrations are `MIGRATION_SETS` (`infra/db/migrations`): the app's set, the package's
  `platform` set (adopted from the baseline, `providedBy`) and `server` set; every database that is migrated or verified takes the sets, not `MIGRATIONS` alone.
- `@glassyard/server/ids` is `newId()`, the UUIDv7 every server-created row gets as its primary key.
- `testing.ts` boots the whole stack on sqlite `:memory:` for `*.test.ts`; `app.test.ts` is
  the end-to-end suite, `hardening.test.ts` the network defences.
- Relative imports end in `.ts`. No enums, namespaces or parameter properties.
- **Pages** (`@glassyard/server/http` (`ssr.ts`)): a GET that is neither `/api` nor a file is server-rendered. `ssr.ts` reads the session, asks the API's own router in process
  (`internal.ts`: `/auth/me`, `/settings`, the route's `prefetch` paths), picks the status and sends the built `index.html` with the theme from the `ui-theme`
  cookie, the answers embedded as escaped JSON, and the app's markup streamed. The app's code comes from `ssr-source.ts`: `dist/server/entry-server.js` in
  production (`SSR_MODE=dist`), Vite running inside this process in development (`SSR_MODE=dev`, the default; listens on `WEB_PORT`), nothing with `SSR_MODE=off` (API only;
  Vercel). The server never imports `src/`: it loads `entry-server` by path.
- **Tracing and error alerts** (`services/error-alerts.ts`, `services/actions/errors.ts`, `routes/dev-throw.ts`; the package side is `@glassyard/server/trace` and `/errors`): `createApp` passes `observe` to `createServices`, which builds the tracer, wraps the database as `withAfterCommit(tracedDb(raw))` (that order: see the package's `db/README.md`) and gives the same tracer and error store to the HTTP server (`observe`, `incomingTraceparent: 'ignore'`), the jobs service, the action routes, the MCP door, the assistant and the LLM client. The error store and its `errors` migration set always exist (the three admin actions `list_errors`, `get_error`, `set_error_status` read them); what feeds it exists only with `observe`, so a test that does not pass it sees no span, no capture and no extra work. A new, back or rising error raises one admin `system` notification in the transaction that records it (link `/admin/errors#<32-hex fingerprint>`) and queues `errors.deliver`; the template has no outward sink, so that job marks the alert `in_app`. The daily `errors.sweep` is scheduled with `jobs.schedule` (housekeeping's `Sweep` is a different shape). Environment: `TRACING` (`off` default, `log`; `otlp` is refused by name), `TRACE_SAMPLE_RATIO`, the release (`APP_RELEASE`, else `RAILWAY_GIT_COMMIT_SHA`, else `VERCEL_GIT_COMMIT_SHA`) and `ERRORS_DEV_THROW` (development only: `POST /api/dev/throw`, and a one-millisecond repeat window so a local proof sees every kind of alert; production refuses the flag). Two admin settings, `errors.quiet_hours` and `errors.quiet_zone`, are read only by an app that adds a sink. `main.ts` starts `watchProcess` first and, on shutdown, stops the jobs, then `flushObservability(2000)` (queued captures, buffered spans; bounded, never throws), then closes the database. The Vercel entry waits for the same flush under `waitUntil` after a 500 or above. An action that crashes is captured once, as `action`, not again as `http` (`markCaptured`). A provider's own refusal (`LlmError`) is not captured; any other `stream failed` is, as `stream`.
- **Never imports:** `src/`, React, `@glassyard/ui`.

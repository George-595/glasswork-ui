# Changelog

A change in behaviour is a minor version and a line here; a change an app must act on is marked
**Breaking** with the one-line fix. `@glassyard/ui`, `@glassyard/server`
and `@glassyard/colors` share one version.

## 1.2.0

- Every limit per address now counts an IPv6 /64 block as one visitor: the site shield, sign-in, password
  reset and invitation links, and the agent sign-in. A home holds at least one such block, and changing
  address inside it used to start a new count. People who share a block, such as an office, share its
  limits, as they already do on one IPv4 address. The audit log and the session list still keep the address itself.
- New in `@glassyard/server/limits`: `visitorKey(address)`, the same key for an app's own limits.

## 1.1.0

Glasswork UI is now Glassyard, open source under the MIT licence.

- **Breaking**: `@apps/ui`, `@apps/server` and `@apps/colors` are now `@glassyard/ui`, `@glassyard/server` and
  `@glassyard/colors`. Every `glasswork-*` command is `glassyard-*`, and `glasswork-checks.json` is
  `glassyard-checks.json`. Nothing else in the code changed. An app that installs from
  `releases/` also changes the address: `glasswork-ui` to `glassyard`, and `apps-ui-` to `glassyard-ui-`.
- The packages can be published to npm as compiled JavaScript with types and finished CSS, for plain CSS,
  Tailwind CSS 4, Vite and Next.js.

## 1.0.77

Nothing here changed. In `@glassyard/ui`, tabs wider than a phone keep room for their names and scroll,
instead of squeezing until the names run over each other.

## 1.0.76

Bug fixes, and code no app used is gone. Most of it is in `@glassyard/ui`.

- The site shield keeps only as many request times per address as its limit needs: a busy address used
  to grow the list without end.
- If an assistant run fails, the approval that was waiting comes back, unless something newer is waiting
  or was said. An app with its own assistant store adds `restorePending` (without it, a small race stays).
- A sign-in app is known only by an entry of its own: `constructor` is no longer "already registered".
- Accepting an invite and resetting a password answer with the same role fields as signing in.
- Impossible dates (31 February) are refused by the action input checks.
- Gemini's thinking tokens are counted in its use.
- **Breaking**, though no app of ours used them: `ErrorRules.writesPerSecond`, `RequestContext.span` and the
  `Audience` value `{ to: 'admins' }` (call `publishToAdmins`) are removed. All-zero span ids are refused.
- **Breaking** in `@glassyard/ui`: `initialTheme`, the date pickers' `portal` (they always draw in place where it
  matters) and the old material-map glass (`clearMaterialMaps` and its helpers) are removed; the glass the
  kit draws is unchanged.
- `glassyard-check-colours` always refuses the old colour names (`--no-legacy` is accepted and does nothing).

## 1.0.75

For apps that sleep when idle, and for any app's database:

- **The job runner asks the database far less.** `activity()` reads nothing while polling runs (it used
  to start a pass on every request), and the default `pollMs` is 10 seconds, not 1. A job enqueued in this
  process still starts at once, or within a second or so when its transaction is slow to commit. A retry,
  a `runAt` job, a job another process enqueued or a schedule (one with `every` under 10 seconds runs every
  10) starts up to 10 seconds late: set `pollMs` lower if that matters. An app that passes its own default (`JOBS_POLL_MS`
  in `config/env.ts`) changes it there.
- A far-off `runAt` job no longer holds back the ones enqueued after an idle spell: they used to wait for the
  next poll, and one enqueued at the moment polling paused could wait for the far-off job.
- `preloadAfterFirstReply(server, source)` loads the server render after the first reply, so the page after
  the request that woke the app does not wait for it.
- The `request` line of a built file that was sent (`/assets/…`, under 400) is logged at debug, not info.
- `@glassyard/ui` ships `glassyard-warm-compile-cache`: run once in an app's Dockerfile, it leaves Node's
  compile cache in the image, and a start takes about a third less (`docs/USING-THE-KIT.md`).

## 1.0.74

No server change. In `@glassyard/ui`, a page with a KPI tile no longer loads the chart library with it, and a
floor plan never does.

## 1.0.73

No server change. `@glassyard/ui/chunk-recovery` (a new entry): the one reload after a deploy, which every app
had its own copy of. It no longer reloads over a tap on a link out: Safari cancels the page files still
downloading on that tap, which looked like a deploy, and the reload cancelled the tap. An app takes it
in `app/chunk-errors.ts` (`docs/USING-THE-KIT.md`).

## 1.0.72

No server change. `@glassyard/ui` ships `glassyard-check-imports`: no file may import, directly or through
others, something that imports it, and an app may name its layers in `import-layers.json` so a lower
folder never imports a higher one. The kit and the base app pass it. Every name the kit exports is still there.

## 1.0.71

No server change. In `@glassyard/ui`, the phone's top bar never shrinks: in a home-screen app that scrolls a
column instead of the page, the breadcrumbs slid under it by most of the status bar's height. A jump to
a heading, and a focused control, now also stop clear of the status bar.

## 1.0.70

`createApiServer` takes `securityDefaults: { hsts }`: the security headers on every response (API JSON,
errors, redirects, static files), not only the page, with a minimal policy where there is nothing to
load. A header a response sets itself wins. Off unless given, so nothing changes until an app opts in.
The base app gives it in production.

In `@glassyard/ui`, floor plans show things as they are now: a lit lamp glows in its own area (`glow` on a
marker), a door that says `locked` wears a padlock and one with no state says so, an area that just
changed is washed (`highlight`), and `callouts` tie a card to a marker. No button is ever mostly under
another; what has no room joins a count. `PlanScene` takes a `scan` (Gaussian splats in the packed form `PlanScan` describes)
drawn on WebGL 2 in place of the walls, and says why through `onScanFallback` when a device cannot.
Faster glass: a card over 240,000 px² is not given a painted rim, a change of theme starts no
transitions, and a `FrostReveal` cover is opaque on touch. A mouse press on its "Show" button works.

## 1.0.69

No server change. In `@glassyard/ui`, floor plans for any building: `PlanView` (read, pick, zoom and
pan), `PlanEditor` (walls, doors, windows and areas, with undo), `PlanScene` (the same plan in 3D
on bare WebGL, loaded when shown, with the flat plan as its fallback), `PlanMarkers`, `PlanIcon`
and the plan geometry helpers. A crowd of markers is clustered inside its own area (`areaId` on a
marker names it): a few are nudged apart, more share a count that opens a list. New icons
`arrow-left` and `arrow-right`.

## 1.0.68

No server change. In `@glassyard/ui`, a Sheet closed while it is still opening turns round from where it is;
it used to jump fully open first. The command palette's backdrop fades the same way.

## 1.0.67

- **Changed** the assistant: a step that stops at `maxTokensPerStep` (`max_tokens`, or Gemini's
  `MAX_TOKENS`) is no longer saved as a finished answer. Its text is kept with a note saying it was cut
  off and the person can ask to carry on; any tool call in that step is dropped, not run. Thinking counts
  toward the limit on the 5.5 and 5.6 models, so higher effort reaches it sooner.
- **Changed** `complete()` on Anthropic throws `bad_response` ("cut off at the token limit") when a reply
  with `jsonSchema` or a tool call stops at `max_tokens`. A plain text reply still returns, with its
  `stopReason`. `isCutOff(stopReason)` is exported for callers that check.

## 1.0.66

Ready for Claude Opus 5.6 and Claude Sonnet 5.6 (released 21 Dec 2026, same prices as the 5.5 models).

- **Changed** `createAnthropicClient`: `fallbacks: 'default'` now also goes to `claude-opus-5-6`,
  `claude-sonnet-5-6` and `claude-fable-5-2`, and to dated and `[1m]` forms of every listed id.
- **Changed** `forceTool` on a model that returns a 400 for a forced `tool_choice` (Opus and Sonnet 5.5
  and later, Fable and Mythos 5.1 and later): the request sends `tool_choice: auto` plus a
  mid-conversation system message naming the tool (one call at most), and `complete()` and `stream()`
  throw `bad_response` unless the reply calls that tool and no other. Older models still get the forced `tool_choice`. Before this, `forceTool`
  on `claude-opus-5-5` or `claude-sonnet-5-5` was a 400. `acceptsForcedTool(model)` is exported.
- **Changed** a reply that stops with `schema_enforcement_failed` (the 5.6 models, with `jsonSchema` or a
  strict tool) throws `bad_response` on `complete()` and `stream()` instead of returning cut-off JSON.
  The usage is still reported.
- **Changed** the template's default `ANTHROPIC_MODEL` is `claude-opus-5-6`. **Breaking** only if your
  organization runs under zero data retention: Opus 5.6 needs 30-day retention, so set
  `ANTHROPIC_MODEL=claude-opus-5-5`. Its default effort is `medium`, as on Opus 5.5.

## 1.0.65

Non-breaking. The changes are in `@glassyard/ui`'s checks (the three packages share the version).

- **Added** `glassyard-check-modules` (`@glassyard/ui/checks/check-modules`): fenced modules for a repo. A
  `module.json` per module and one config; rules R1 to R28 (deep imports, declared default-deny acyclic
  dependencies with run-time `lateDependsOn`, owned infra, table ownership read from the migrations,
  declared dynamic table names, the hosted app never reaching hub-only entries, the AI boundary lists,
  rule reach on every glob, coverage), each message saying how to fix it. A baseline for today's breaks
  that only shrinks (`--shrink`, `--init-baseline`), a generated map (`--write-map`), `--touched`,
  `--json`, `--ai-lists` and `--entry-names`. Zero dependencies. See `packages/ui/scripts/checks/README.md`.
- **Added** `@glassyard/ui/checks/import-graph`: the static import walker (`scanSource`, `resolveImport`,
  `buildGraph`) with type-only, dynamic and re-export flags and the imported names.
- **Added** `@glassyard/ui/checks/types` (`ModuleManifest`, `ModulesConfig`) and
  `@glassyard/ui/checks/module-manifest.schema.json`, as explicit export entries.
- **Changed** `@glassyard/ui/checks/rule-guard`: the baseline path is a parameter (default unchanged), and
  `grownSinceHead` follows renamed files (`git diff -M50%`) so a moved file keeps its baseline count.
  `kit-release --check` now also imports the checker's entries under plain Node.

## 1.0.64

Non-breaking and opt-in for the package: an app that passes no `tracer` and no `errors` behaves
exactly as in 1.0.63. The template, which passes both, has the parts listed under "Template".

- **Added** `@glassyard/server/trace`: a zero-dependency tracer (W3C `traceparent`, head sampling, an
  allowlist of span attribute keys, span names from route templates only), log and in-memory
  sinks, and `fromOtelApi`, an adapter over `@opentelemetry/api` with a conformance test.
  `Tracer.withSpan(span, fn)` makes an already started span active for `fn` without ending it
  (`AsyncLocalStorage`; `context.with` in the adapter): the HTTP server runs each request inside it,
  so the queries, actions, model calls and MCP tool calls a request makes are children of its
  server span in one trace. `logSink` writes only spans the sampler kept. A custom `Tracer` must
  now provide `withSpan`.
- **Added** `@glassyard/server/errors`: error groups by fingerprint (migration namespace `errors`: two
  migrations, `001_error_groups` and `002_error_alerts`), `capture` from requests, actions, MCP
  calls, jobs and streams, alert rules (new, back, rising) with an outbox (`sending` lease,
  bucketed dedupe keys, a daily cap counted over every claimed batch, quiet hours) and
  `watchProcess` for uncaught errors. `maxOpenGroups` (200) counts the errors past it into one
  `other` group with one alert. Nothing personal is stored: messages are reduced to their type and
  location, and an `err.code` goes outward only when it is code-shaped (`/^[A-Z0-9_]{2,40}$/`).
  `ErrorStore.list` pages by `before` and `beforeFingerprint`; `setStatus` is false when `from`
  equals `to`.
- **Added** spans around requests, actions, MCP calls, jobs, database queries (`tracedDb`; wrap it
  as `withAfterCommit(tracedDb(raw))`) and model calls (`createLlmClient` takes `tracer`).
  `actionRoutes` takes `recent` so a failed action is stored with its trace's spans.
- **Added** bin `glassyard-trace-proof` (loopback `--base` only unless `--allow-remote-base`, which
  then needs https:; give the password as `PROOF_PASSWORD`, not as an argument).
- **ui:** `Badge` takes an `icon`.
- **Template.** On by default, with no setting: the tracer (its spans feed only an in-memory ring
  of 2,000, nothing is written or sent), spans and error capture on requests, actions, jobs, the
  MCP door, the assistant and database queries, the error store and its tables, one in-app
  `system` notification to the admins for a new, back or rising error, the `errors.deliver` job
  (no outward sink, so it only marks the alert `in_app`) and the daily `errors.sweep`; admin
  actions `list_errors`, `get_error`, `set_error_status` (page-only: `agent: false`, never offered
  to the in-app assistant or over MCP) and the Errors page at `/admin/errors`. `TRACING=log` adds
  one debug log line per span, for the spans kept by `TRACE_SAMPLE_RATIO` (default 1); `TRACING=otlp`
  is refused by name. `ERRORS_DEV_THROW=true` adds `POST /api/dev/throw` and a 1 ms alert repeat
  window for a local proof, and is refused in production, on Railway (any `RAILWAY_*` variable),
  with `ALLOW_NON_LOOPBACK` and with a public host.
- **Limits, stated:** a process that dies between claiming an alert and sending it leaves that
  alert `failed` (it counts toward the sink pause); an all-caps `err.code` such as `ADA_SMITH`
  passes the code shape check, so codes must not carry data; resolved and muted groups are kept
  until the 30-day sweep. A dev database built from a pre-release copy of this branch must be
  recreated (the `errors` migration was split into `001` and `002` before release).

## 1.0.63

- **Fixed** `memoryApprovals` (the in-memory approval store for tests) takes every expiry from
  its own clock, so a test that moves that clock expires approvals on any day; a door test failed
  on 21 Dec 2026 only.

## 1.0.62

Non-breaking and opt-in: a door given no `approvals` behaves exactly as in 1.0.61 (`confirm`
actions are refused over MCP).

- **Added** (G4) approval links for `confirm` actions. Migration `server:003_agent_approvals` adds
  `agent_approvals` (connection, action, SHA-256 of the canonical input, the redacted input as
  `input_summary`, status `pending | approved | denied | used | expired`, 24 h expiry). The store
  gains `approvals` (`consume`: `UPDATE ... SET status = 'used' WHERE id = ? AND status = 'approved'`
  acting on `rowsAffected`, so an approval runs one call; `request`: reuses an unexpired pending row
  for the same connection, action and input), `listApprovals` and `decideApproval` (the connection's
  own person only, `UPDATE ... WHERE id AND status = 'pending'`). `sweep` deletes rows 7 days after
  they leave `pending` and reports `approvals`. `createMcpRoutes` takes `approvals` and `approvalUrl`
  (both, or neither): a `confirm` action is then listed like a write (grant first), a call with no
  approved row answers a tool error "Needs your OK in the app: `<approvalUrl>#approval-<id>`. Call
  again after approving." and an approved one runs once. `input_summary` is the audit row's own
  redaction (`redact` fields replaced, long strings as their length), never a secret. `sensitive`
  and `agent: false` never change. `agentVisible` takes a fourth argument (`withApprovals`),
  `assertContractAgrees` an `approvals` flag, and `inputDigest`, `redactedText` and
  `memoryApprovals` are exported. The template adds `list_agent_approvals` and
  `decide_agent_approval` (both `agent: false`) and a "Waiting for you" list on `/account/agents`.
- An input whose redacted summary is over 4,000 characters is refused (`too_large_to_approve`)
  instead of being shown cut short. Redaction stays top-level (`redact` names fields): keep
  secrets out of nested input on `confirm` actions.

## 1.0.61

Non-breaking: `kind` on an exemption is optional and the new completeness findings warn; pass
`strict: true` to fail on them. The template now runs strict.

- **Added** (G1) a per-connection role cap. Migration `server:002_agent_role_cap` adds
  `agent_connections.role_cap` (`NULL`: the door's default). `authenticate` returns it, the store
  gains `setRoleCap` (the connection's own person only, live connections only, expiry only ever
  shortened), and the MCP door runs an agent as the lower of the person's role and the connection's
  cap (else the door's `roleCap`). The template adds `set_agent_role_cap` and an "Acts as" select on
  the Agent access page; a cap above the editor default ends the connection within 14 days.
- **Added** (G2) exemption kinds. `AgentExemption` takes `kind` (`mechanism`, `covered` with
  `coveredBy`, `human-only` with `decision`); `assertAgentComplete` takes `{ strict, offered, warn }`
  and `agentCompleteness` reports four new lists (`unkinded`, `badCover`, `undecided`,
  `hiddenBound`). Without `strict` they warn and nothing that passed before fails.
  **Changed** `doubled` now counts only an exemption on a route whose action an agent is offered
  (a never-offered action's route may be exempt).
- **Added** (G3) `createAgentOAuth({ devClient: true })` pre-registers `glassyard-mcp-proof` for any
  loopback callback so a local run can sign in (throws when `NODE_ENV` is `production`); the
  `glassyard-mcp-proof` script (`scripts/mcp-oauth-proof.mjs`, plain Node, in the server tarball)
  runs the whole sign-in, a read, a refused and a granted write, the audit and a revoke against a
  running app on this machine (any other `--base` needs `--allow-remote-base`; it follows only its
  own loopback callback); and a conformance test drives the door with `@modelcontextprotocol/sdk` 1.32.2 and
  `@modelcontextprotocol/client` 2.5.0 (exact devDependencies, never shipped).
- **Added** (W1) the template wires `AGENT_DEV_CLIENT` (the dev client; the env refuses it in
  production) and `AGENT_CLIENT_HOSTS` (hosts a client metadata document may come from; empty keeps
  any `https` host) through `createAgentOAuth`.
- **Changed** (G5) the door wraps the text of every successful tool result once in
  `<untrusted source="app">…</untrusted>`, escaping a closing tag inside it first, and its
  instructions name the tags. `structuredContent`, refusals and errors are unchanged, so a test that
  matches a refusal text (`/Not allowed yet/`) still passes; one that matches a success text
  exactly now sees the wrapper.

## 1.0.60

- **Added** one contract from the actions (docs/CONTRACT.md). `defineAction` takes an optional
  `output` (a schema or `fileOutput()`) that types `run`; the web reply and MCP `structuredContent`
  follow its form (object form `{ ...result, ok: true }`, value form `{ ok: true, result }`), MCP
  lists `outputSchema` and sends the checked copy. The registry's `outputCheck` (`off`, `log`,
  `throw`) checks web results. `@glassyard/server/contract` adds `buildOpenApi` (OpenAPI 3.1, `x-maxBytes`,
  hashed `info.version`), `openApiRoute` (rebuilt per caller, so a viewer never sees an action
  above its role), `assertContractAgrees` (document vs real MCP `tools/list`, assistant tools and
  the client route table), `assertResponseMatches`, `contractChanges` and the TypeScript emitter.
  `@glassyard/server/client` adds `createActionClient`, typed from the emitted contract, and `fillPath`,
  the one path fill the client and the gate share (a `.`, `..` or empty part is refused). The schema gains
  `null`, `anyOf`, boolean `const`, object `oneOf` and `dateTime()` (Z only).
- **Changed** without a declared output, a web result that has its own `ok` now gets `ok: true` last,
  and an MCP call whose action returns nothing sends `{}`.
- **Breaking** `defineAction` throws at start-up for a GET or DELETE query field that is an object,
  `anyOf` or `null` (or a list of those), a `date-time` string without the `dateTime()` pattern, a
  mixed `anyOf` output, or an object output with an `ok` property. **Fix:** move such input to a POST
  body, and build date-time fields with `dateTime()`.

## 1.0.59

- **Fixed** a timed-out job no longer runs beside its own retry. On timeout the handler's signal is
  aborted, but the row stays `running` under its lease until the handler settles (or the rest of the
  lease passes, `leaseMs - timeoutMs` at most); only then is the outcome recorded and the retry made
  claimable. Before, a handler that ignored its signal kept running while the requeued job was
  claimed and started a second time in the same worker set. A handler that finishes cleanly after
  the abort now counts as done. `stop(graceMs)` still waits at most `graceMs`.
- **Breaking** `createJobsService`, `register` and `schedule` throw when a timeout (the service's
  `timeoutMs`, default 60 s, or a definition's own) is not above 0 and strictly below `leaseMs`
  (default 5 min), naming the kind: a handler still running when its lease ends is handed to
  another run. **Fix:** lower the definition's `timeoutMs`, or raise `leaseMs`, so timeout < lease
  (for example `leaseMs: 2 * timeoutMs`). A test that sets `timeoutMs` above the default lease must
  set `leaseMs` higher too.

## 1.0.54

- **Added** `Route.input`, declared beside the auth level: `{ json: ObjectSchema, maxBytes? }` (the
  router reads the body, 16 KiB by default, checks it with the `schema.ts` subset after authorize
  and the gate, answers 400 `invalid_body` with the validation message and passes `ctx.body`),
  `{ none: true }` (the body is never read) or `{ custom: reason }` (the handler reads it; the reason
  is 12 characters or more). `defineRoute` types `ctx.body` from the schema, and
  `assertRouteInputs(routes)` throws for a POST, PUT, PATCH or DELETE route without `input`, or with
  a short reason. `actionRoutes`, the MCP door and the OAuth routes declare theirs.
  **Breaking for a test that lists routes:** call `assertRouteInputs` on the app's route list, and add
  `input` to each mutating route (a route without it still runs; the check is the test's).

## 1.0.53

- **Fixed** synchronous callback cancellation rolls back instead of stranding a transaction.
  Cancellable transactions close their executor before dispatching COMMIT. Cancellation before
  dispatch rolls back; after dispatch, the database determines the outcome.
- **Fixed** realtime hubs unsubscribe on close and skip already-aborted sinks; the in-memory
  rate limiter caps keys recorded through either method.
- **Fixed** outbox retries use a stable Resend idempotency key, JSON LLM requests distinguish
  cancellation from timeout, and OAuth reports the access token's actual capped lifetime.

## 1.0.52

- **Added** `dispatch({ registry, action, ctx, raw, gate })` and `gateRequestFor(action, raw)` in
  `@glassyard/server/actions`: gate, check, execute for an action a door has already found. The gate is
  asked with the action's method and its route path filled from the input (`/api/files/f_123`, not
  the pattern). It never looks an action up, so each door keeps its own refusals. The MCP door
  runs on it (its audit row and its sensitive, confirm and grant refusals still come first, with
  the same codes); a gate on an action with a `:param` route now sees the filled path.
- **Added** `@glassyard/server/assistant`: `createAssistant({ registry, llm, store, instructions, gate?,
  visuals?, messageOf?, createError?, limits?, now?, log? })`, the in-app assistant's loop that each
  app used to copy (`run`, `conversations`, `show`, `rename`, `remove`), behind an `AssistantStore`
  (`memoryAssistantStore` for tests). Every tool call goes through the registry it is given (an
  app's own filter still decides what a model may call) and the gate, so a gate that starts
  refusing mid-run turns the next call into a failed result. Stored message shapes and streamed
  events are unchanged. `toLlmHistory`, `toDisplay` and `titleFrom` move with it.
- **Changed** (template) `services/agent.ts` is a thin adapter over the assistant; the request gate
  reaches it through `agentRoutes(services, { gate })`.
- **Added** file actions (docs/ASSISTANT-AND-FILES.md, B). `fileInput({ maxBytes, types })` (a base64
  string checked for size, strict encoding and a sniffed type: png, jpeg, webp, gif, pdf; at most 8 MiB)
  gives `run` a `FileValue`; file fields are redacted from audit and logs. An `http` binding with
  `body: 'raw'` takes the page's request body as the one file field (`readRawBody`: early
  Content-Length refusal, a counting cap, drain up to 4x then close on 400, 413 and 415; codes
  `file_too_large`, `empty_body`, `unsupported_media_type`). Body limits are per action
  (`actionBodyLimit`): only an action with a file field takes more than the ordinary limit, on its own
  route, the generic door and the MCP route.
- **Added** `fileResult(...)` and `sendFile` in `@glassyard/server/http` (nosniff, sandbox CSP, `vary: Cookie`,
  ETag with 304, inline only for png, jpeg, webp and gif). Over MCP a file result is `image` content up to
  1 MiB, an embedded resource blob up to 256 KiB, or a text refusal above that (`McpToolOutcome.content`).
- **Added** the action field `grant: 'always'`: a read an agent runs only once the person grants it;
  `needsGrant(action)`.
- **Changed** (template) `set_avatar` (`PUT /api/account/avatar`) and `get_file` (`GET /api/files/:id`,
  `grant: 'always'`) are actions; the two routes and `routes/exempt.ts` entries are gone. **Breaking
  for clients reading the code:** an avatar of the wrong type is 415 `unsupported_media_type` (was
  `unsupported_image`).

## 1.0.51

- **Added** `transaction(fn, { signal })` on the SQLite, Postgres and MySQL clients (`TransactionOptions`).
  A signal already aborted throws its reason before BEGIN and runs nothing. An abort while `fn` runs
  rolls back and rejects with the reason at once, without waiting for `fn`; every later statement on
  `tx` throws the same reason, and a transaction never commits after an abort. With a signal, `tx`
  also refuses statements once the transaction is over, and an abort during BEGIN never starts `fn`.
  `withAfterCommit` passes the options through; a transaction that resolved has committed, so its
  hooks run even if the signal aborts afterwards.

## 1.0.50

- **Changed** (template) the base app counts every sign-in, token and password limit in the
  database store (`databaseRateStore`), so every instance of a serverless host shares one budget;
  sign-in stays closed when the database cannot count. `createServices` takes an optional
  `rateStore` (tests pass `memoryRateStore`) and hands the store's `sweep` to housekeeping.
  Template files that only re-exported the package are gone (`rate-limit.ts`, `passwords.ts`,
  `session-user.ts`, `llm.ts`, `housekeeping.ts`): import from `@glassyard/server/limits`, `auth`,
  `llm` and `jobs`.
- **Fixed** `checkPlatformSchema` now knows `rate_limit_hits` (`platform:003_rate_limits`): a
  database that lacks the table reports it `missing`, and one whose table differs reports
  `different`.
- **Fixed** `introspect()` lists a Postgres or MySQL table's indexes and constraints in name order, so
  two databases with the same shape compare equal whatever order the catalogue returned them in.
- **Fixed** Gemini `complete()` keeps what a safety refusal, a blocked prompt or a body with no
  candidates was billed, like Anthropic: it calls `onUsage` (`ok: false`) and sets `err.usage`.

## 1.0.49

- **Added** `@glassyard/server/auth`: one sign-in path whatever proves the person.
  `loginWithVerifiedEmail(email, ip, ua, { proven })` is counted (a `RateStore`), gated, noticed
  and audited like a password sign-in, refuses with `sign_in_refused`, and takes at least
  `verifiedMinMs` for known and unknown accounts alike. `proven` (the provider verified the email)
  skips only the email-wide limit, so strangers' wrong passwords cannot lock the owner out of
  external sign-in. Also tokens, credentials, account, password hashing and policy (`extraBlocked`),
  `sessions.pinnedColumn`. Agent revocation is kept on password change, reset and sign-out of others.

## 1.0.48

- **Added** `@glassyard/server/notifications`: `createNotificationsService` with a `kinds` registry, an
  `onNotify(tx, ctx)` hook inside the caller's transaction, locked kinds. **Fixed** the preferences
  upsert caught a duplicate key (which aborts a Postgres transaction); it is `ON CONFLICT` now.
- **Added** `@glassyard/server/settings`: `createSettingsService` and `CORE_SETTINGS` with ranked visibility
  levels, `writeBy`, `guard`, `validate`, `parseStored` and writes in a caller's transaction.
  **Fixed** the same caught-duplicate upsert, now `ON CONFLICT` / `ON DUPLICATE KEY UPDATE`.
- **Added** `@glassyard/server/limits`: `RateStore`, `memoryRateStore`, `databaseRateStore` (insert-first
  counting, hashed keys, closed unless `failOpen`), `sweep`. New platform migration
  `003_rate_limits` adds only the `rate_limit_hits` table and its indexes.
- **Added** `@glassyard/server/llm`: the Anthropic and Gemini adapters and the client, with `effort`,
  `jsonSchema`, `cacheSystem`, `cache`, images, `forceTool`, cache token counts and `onUsage`; a
  stream that fails part-way keeps its billed usage; a non-loopback base is refused under
  `NODE_ENV=test` without an injected fetch; `LlmClient<P>` types an app's own providers.
- **Fixed** `withAfterCommit` left a finished transaction's executor marked, so on a driver that
  reuses it a later bare transaction queued hooks that never ran. Settings `update({ tx })` and
  `notify` (with a publisher) now refuse a transaction that is not from `withAfterCommit`, so
  nothing is published before a commit. A guarded setting with no `guard` option, or a guard that
  throws, is refused (fails closed).

## 1.0.47

- **Added** `@glassyard/server/jobs`: `createJobsService`, `defineJob`, `PermanentJobError`,
  `registerHousekeeping`. Options: `prefix:*` handlers, `start(kinds)` (a process that runs only some
  kinds), `idleAfterMs` with `activity()` (stop polling while idle), `createError` (the app's own
  error type for `list` and `retry`), housekeeping `retention` overrides and daily `sweeps`
  (`{ name, run(now) }[]`, one job each, so one failing never stops the others).
- **Fixed** a `stop()` while a poll was in flight let that poll re-arm the timer after the next
  `start()`, leaving two poll loops. Each `start()` now has its own generation. `stop()` waits for
  a pass that is mid-claim, so a job it launches is waited for or counted as abandoned.
- `idleAfterMs` never strands a retry or a `runAt` job: before pausing, polling reads when the next
  queued job is due and wakes itself for it (`jobs.nextQueuedAt()`). Jobs enqueued by another
  process still need `activity()` (documented on the option).
- **Added** `@glassyard/server/realtime`: the hub, event bus and events service; audiences for one
  session or a list of roles; a per-stream `filterFor` (a throwing filter sends that stream nothing); a sink that throws is
  dropped alone, never the rest of the fan-out.
- **Added** `@glassyard/server/outbox`: the outbox and mail templates; development mail masked before it
  is stored and dev links as before; the app passes its palette in.

## 1.0.46

- **Added** `@glassyard/server/platform`: the platform tables (`PLATFORM_MIGRATIONS`, namespace
  `platform`), `BASELINE_PROVIDED_BY`, `createPlatformRepositories(db)` (users, sessions, auth
  tokens, audit, jobs, notifications, outbound emails, app settings), `checkPlatformSchema`, the
  wire types and the collaborator interfaces with their no-ops. An app lists the set after its own
  with `providedBy: BASELINE_PROVIDED_BY`: an existing database gains two `platform:` ledger rows and
  no other change (`docs/SERVER-PLATFORM.md`). An older build that migrates at boot tolerates them.
- **Added** `jobs.claimNext({ workerId, now, kinds?, prefixes? })`: the next due job by exact kind or
  `prefix:` match, claimed atomically.
- **Added** empty entries `jobs`, `realtime`, `outbox`, `notifications`, `settings`, `limits`, `auth`
  and `llm`, so each next job adds its code without touching the manifest.
- **Tests** two concurrent `migrate` runners over one database; `verifySchema` reports a missing
  provided row as `SchemaBehindError`.

## 1.0.45

- **Added** `MigrationSet.providedBy`: a set's migration an app migration already made never runs, its
  ledger row is written with the provider's. `migrate` tolerates rows a newer build wrote and
  reports them through `{ warn }`.

## 1.0.44 and earlier

See the milestone notes in `docs/SERVER-PACKAGE.md`.

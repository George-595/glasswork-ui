# The assistant door and file actions (M5)

Two gaps left after M2 (`docs/AGENT-ACCESS.md`):

1. **The in-app assistant's tool loop is copied into each app.** The same 764 lines appear in
   `base-app/server/services/agent.ts` here, in glassyard-templates and in the author's site, so a fix
   has to land three times. The loop also runs actions by hand (`find`, `check`, `execute`)
   instead of `registry.run`, and does not call the app's `gate` per tool call as the MCP door
   does. The page request that starts a run is gated, so today this only misses a gate change
   that happens during a run, but nothing would make the next door consistent either.
2. **Files are not actions.** The avatar upload (`POST /api/account/avatar`) and the download
   (`GET /api/files/:id`) are exempt routes, so an agent can neither set an avatar nor read an
   attachment, and every app writes its own binary handling.

## Prior art

| | What we have | What the best do | Choice |
|---|---|---|---|
| Assistant loop | `base-app/server/services/agent.ts` (identical in 3 apps), the MCP door's per-call checks (`packages/server/src/mcp/door.ts`) | Vercel AI SDK and the OpenAI Agents SDK keep the loop in the library and take tools, model and storage as inputs; MCP servers run each tool through one dispatcher | **Enhance:** move our loop into the package behind a store interface; one dispatch path shared with MCP |
| File input | `fileInput` sketched in AGENT-ACCESS.md (base64 string, `contentEncoding`, `contentMediaType`) | JSON Schema 2020-12 `contentEncoding`/`contentMediaType`; MCP clients send bytes base64-encoded; oRPC and tRPC accept `File`/`Blob` over multipart on HTTP | **Build:** the JSON Schema form for MCP and the assistant, the raw body for the page (no 33% base64 cost), both decoded to one value before `run` |
| File output | the template's `routes/files.ts` (nosniff, sandbox CSP, attachment for non-images, ETag) | MCP tool results carry `image` content or an embedded `resource` with a base64 `blob` | **Enhance:** move the safe download headers into the package; MCP returns small files inline and refuses large ones with a reason |

No core library is picked here, so no options table (factory v10).

## A. `@glassyard/server/assistant`

`createAssistant({ registry, llm, store, gate?, instructions, visuals?, messageOf?, limits?, now?, log? })`
returns the service the template's routes already call (`run`, `conversations`, `rename`,
`remove`, `show`). What moves and what stays:

- **Moves:** the run loop (save the message, call the model with the person's tools, run each
  tool call, approvals for `confirm` actions, `MAX_STEPS`), history trimming, stored block
  types, `toDisplay`, titles, the stop marker.
- **Stays in the app:** storage, through `AssistantStore` (the ten calls the loop makes today:
  `insertConversation`, `findConversation`, `listConversations`, `renameConversation`,
  `touchConversation`, `deleteConversation`, `insertMessage`, `listMessages`,
  `deleteMessage`, `claimPending`); the system prompt (`instructions`); the visual tools
  (`visuals`); the provider (already `@glassyard/server/llm`).
- **One dispatch path, lookup stays with each door.** A new `dispatch({ registry, action, ctx,
  raw, gate })` in `@glassyard/server/actions` does: gate (with `gateRequestFor(action, raw)`: the
  method, and the binding's path with its parameters filled from the input, so a gate sees
  `/api/files/f_123`, not the pattern), check, execute. It never looks an action up. Each door
  finds the action its own way first and keeps its own refusals: the MCP door keeps its audit
  row, then sensitive, confirm and grant refusals, all before `dispatch`, in today's order and
  codes (its tests assert both); the assistant keeps using the `registry.find` it is given,
  so an app's own filter (the author's site's `assistantRegistry`, which overrides `list`, `find`
  and `run` only) still decides what the model may call. A test calls the assistant with a
  name the app's filter hides and expects a refused tool result. The page door keeps
  `registry.run` because the router already gated its request.
- **Errors keep their words.** The loop shows the model a failure's own message only for the
  app's errors today (`ServiceError`). The package cannot know that class, so `messageOf(err)`
  is an option (as the MCP door has); `ActionError` and a gate's `HttpError` are known to the
  package and keep their message.
- **`instructions` is a function** of the person, the time and the page they are on (the
  template's prompt uses all three). The assistant's actor stays `{ kind: 'person' }`: agent
  grants never apply to it.
- **Same answers.** Tool names offered to the model, stored message shapes and the page's
  events stay byte-for-byte the same; the author's site's `ASSISTANT_TOOLS` pin keeps working
  because offering is still the app's `offered` filter.

Tests: the template's agent tests move with the loop (run against an in-memory store);
new: a gate that starts refusing mid-run turns the next tool call into a failed result and
nothing runs; MCP door tests unchanged and green on `dispatch`.

## B. File actions

**Input.** `fileInput({ maxBytes, types })` returns a schema
`{ type: 'string', contentEncoding: 'base64', contentMediaType, maxBytes }`. `validate`:

1. refuses a string longer than `ceil(maxBytes / 3) * 4` before decoding (no large
   allocation from a hostile body). `maxBytes` is capped at 8 MiB: bigger files need a
   streaming design this milestone does not build;
2. decodes strictly (no whitespace, no data-URL prefix);
3. sniffs the type from the bytes and refuses one not in `types`, whatever the caller
   claimed. The package ships sniffers for png, jpeg, webp, gif and pdf (the template's three
   move with it); `fileInput` with a type it cannot sniff throws when the action is defined,
   so a claim is never trusted;
4. gives `run` a `FileValue = { bytes: Uint8Array; type: string; size: number }`
   (`Infer` knows it).

An action whose `http` binding has `body: 'raw'` and exactly one file field takes the page's
request body as that field (Content-Type as the claim, then the same sniff), so the page keeps
sending raw bytes. The binding keeps every protection the template's avatar route has today,
moved into the package as `readRawBody`: refuse early on a Content-Length over the cap, count
bytes as they arrive and stop at the cap, and on 400, 413 or 415 drain up to four times the
cap, then close the connection. Body limits are **per action**: the action's own route and the
generic `/api/actions/:name` door allow the larger size only for an action that has a file
field (4/3 of `maxBytes` plus 64 KiB for base64); every other action keeps today's limit. The
MCP route's request limit becomes the largest file action's base64 size, plus 64 KiB.

**Output.** `fileResult({ open, name, type, size, sha256 })` is a result an action may return.

- HTTP binding: streams it with the headers the template uses today (moved to
  `@glassyard/server/http` as `sendFile`): `nosniff`, `default-src 'none'; sandbox`,
  `same-origin`, `private, max-age=3600`, `vary: Cookie`, ETag = SHA-256 with 304, inline
  only for the image allowlist, otherwise `attachment` with a safe name and
  `content-type: application/octet-stream`.
- MCP: an allowlisted image up to 1 MiB is `image` content; any other file up to 256 KiB is
  an embedded `resource` with `blob` (a bigger blob costs a model too much context); larger is
  a text result saying the file is too large for this connection, with its name, type and
  size. `McpToolOutcome` grows a `content` list for these; the protocol core sends it.
- Assistant: the model is told name, type and size, never the bytes.
- `redact` covers file fields by default, so bytes never reach the audit digest or logs.

**Reads that need a grant.** A new action field `grant: 'always'` makes a read need the
person's grant over MCP, like a write (default stays: reads need none). The agent-access page
lists such reads with the writes.

**Template.** `set_avatar` (write, any signed-in person for themselves, `http: PUT
/api/account/avatar` as the page calls it today, `body: 'raw'`; the per-person upload limit
stays in the service) and `get_file` (read, `grant: 'always'`, so an agent reads the person's
attachments only once they allow it; `http: GET /api/files/:id`; the service's owner check is
unchanged, everyone else gets the same 404). Both leave `routes/exempt.ts`;
`assertAgentComplete` proves it. An agent writing an avatar needs the person's grant like any
write.

Tests: the body-limit bound (and an ordinary action still refused above today's limit), the
early Content-Length refusal and drain-and-close, an ungranted agent refused `get_file`, a
type lie refused, base64 with junk refused, the 1 MiB MCP
cut-off on each side, a non-image never inline, 304 on a matching ETag, the old avatar route's
tests green through the action.

## Jobs and order

| Job | What | Gate |
|---|---|---|
| A1 | `dispatch` + `gateRequestFor` in actions; MCP door on it | package tests |
| A2 | `@glassyard/server/assistant` from the template's loop; template on it | template agent tests, e2e |
| B1 | `fileInput`, `FileValue`, raw-body bindings, limits | package tests |
| B2 | `fileResult`, `sendFile`, MCP file content | package tests |
| B3 | template: `set_avatar`, `get_file`, exempt list shrinks | `npm run verify`, `test:db` |
| R | one kit release; glassyard-templates and the author's site move onto it | each app's `verify` |

A1 before A2; B1 and B2 before B3; A and B run in parallel. Another app is not in this milestone:
its J8 and J9 (its `docs/specs/SERVER-PACKAGE.md`) adopt the result after the open work
there lands.

Third eye, 17 Dec: 8 points on the first draft, all folded in above (the lookup stays with
each door so the author's site's assistant filter cannot be bypassed; MCP refusals and audit stay
ahead of `dispatch`; `messageOf`; PUT not POST; the avatar route's streaming protections
kept and body limits per action; reads of attachments need a grant; a smaller inline cap for
non-images; `instructions` is a function and gates see the real path).

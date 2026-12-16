# server/routes

The route table (`index.ts`) and its handlers. Each entry: method, path, auth level
(`public` | `user` | `admin`, enforced by the router), handler.

- A handler parses the request, calls a service, writes the response. No SQL, no business rules.
- `errors.ts` maps a service's `ServiceError` to an HTTP status; anything else becomes a 500
  with an `errorId`.
- `auth.ts`: sign-in, sign-out and `me`, and the session cookie (httpOnly, SameSite=Strict,
  Secure in production). `llm.ts`: the LLM endpoints' body rules and per-user quota (`/api/llm/complete`, and `/api/llm/stream`, the
  same call answered as server-sent events: `delta`, then `done` or `error`; the quota slot is held until the stream ends).
- **Every route a person uses is an action with an `http` binding** (`services/actions/*.ts`,
  docs/AGENT-ACCESS.md in glasswork-ui); `index.ts` mounts them with `actionRoutes`, so a page's REST URL
  and the tool an agent sees are one definition. The action's `role` is the route's access rule (an admin
  action's route is `admin` level: 403 from the router; the generic door answers 404). Input is the
  action's schema (query string for GET and DELETE, JSON body otherwise); the reply is `{ ok: true, ...result }`.
  The areas: `notifications.ts` (inbox, preferences, admin test and broadcast), `platform.ts` (settings, the
  Mail page, the Jobs page), `account.ts` (profile, password, sessions, avatar removal), `data.ts`
  (transactions, metrics, saved views), `users.ts` and `catalog.ts` (users, audit log, KPIs, activity),
  `conversations.ts` (saved assistant chats). A new person-facing route is an action, not a handler here.
- **What stays a route** is listed, with a reason each, in `exempt.ts` (`AGENT_EXEMPT_ROUTES`): health, sign-in
  and the sign-in link flow (`auth.ts`, `auth-flows.ts`), the event stream (`events.ts`), the model and assistant
  streams (`llm.ts`, `agent.ts`), the generic action door (`actions.ts`: `GET /api/actions`, `POST
  /api/actions/:name { input }`), the binary file download (`files.ts`: `GET /api/files/:id`, `nosniff`,
  ETag/304), the avatar upload (`account.ts`: `PUT /api/account/avatar`), the local test-link redirect
  (`platform.ts`) and `GET /api/db/ping`. `body.ts`: JSON object fields, `rawBody` for an upload (leaving it
  early does not destroy the socket), and `drainBody`, which reads what is left after a refusal so the 413
  reaches the client instead of a reset. `maintenance.ts`: the maintenance gate (503 `maintenance` for
  non-admins; `/api/auth/*`, `/api/settings` and `/api/health` stay reachable, so a new route for a
  signed-out visitor belongs under `/api/auth/`).
- User management rules (no self-demotion or self-suspension, never the last admin) and the audit events live
  in `services/data.ts`; the actions only pass the call on.
- **May import:** `services/`, `@apps/server/http`, `shared/`. **Never:** repositories, `infra/db`,
  `infra/llm`, fixtures (oxlint enforces it).
- Adding a route: an action with an `http` binding (and `sensitive: true` if it returns a credential or could
  take over the account), its types in `shared/api.ts`, a method in `src/core/api`. A plain route needs a
  reason in `exempt.ts`.

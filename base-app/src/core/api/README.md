# core/api

The browser's side of the HTTP contract in `shared/api.ts`. `client.ts` holds `apiGet`,
`apiPost`, `apiPut`, `apiPatch` and `ApiError` (every failure becomes an `ApiError`, with `status 0` and code
`apiPost`, `apiPatch`, `apiPut`, `apiDelete`, `apiPutFile` (a raw file body with the file's own Content-Type, for an upload) and `ApiError` (every failure becomes an `ApiError`, with `status 0` and code
`network` when no response arrives). `endpoints.ts` is the typed `api` object, one function
per route (`transactionsPage(query)` is table mode: filtered, sorted, paged, with facet counts;
`transaction(id)` is the detail drawer's record). `llmStream(body, {signal, onDelta})` is the one streaming call: a POST read with `fetch` and `lib/sse.ts`'s parser (not EventSource, which cannot POST), resolving with the closing `done` event and rejecting with an `ApiError` for an `error` event (the server's `code`), a dropped connection (`network`) or a stream that ends without `done` (`stream_ended`); aborting `signal` rejects with the abort error. `notifications(query)`, `unreadCount()`, `markNotificationRead(id)`, `markAllNotificationsRead()`, `notificationPreferences()` and `saveNotificationPreferences(body)` are the inbox calls (the live part is `core/realtime`). `agentRequest`, `approveAgentRequest`, `denyAgentRequest`, `agentConnections`, `revokeAgentConnection`, `agentGrants`, `grantAgentWrite`, `revokeAgentWrite` and `agentAudit` are agent access's calls (the consent page and `/account/agents`). `actions.ts` is the typed call of every action: `actions.call('mark_notification_read', { id })` and `actions.path(name, input)` (the URL of a GET, for an `<img>` or a download), built by `@glassyard/server/client` from `routes.gen.ts` and typed by `shared/contract.gen.ts`. Both are generated from the actions with the committed `openapi.json` (`npm run contract:update`; never edit them); its `send` hands each call to `apiGet`/`apiPost`/… so `ApiError` and `apiBase` stay as they are. Every action call in `endpoints.ts` goes through it (`call(name, input)`), and `apiPaths` (the GET paths a server render answers, and the pages' cache keys) is built from `actions.path`, so a path is written once, in the action. What is left on `apiGet`/`apiPost` is not an action: sign-in, the health checks, the generic action door (`runAction`, `actions()`) and the streams. A check (`actions-through-the-typed-client`) refuses `apiGet`/`apiPost`/`apiPut`/`apiPatch`/`apiDelete` outside this folder. The route table is in the first load (the settings read at start-up needs its path at once), so the server-only pieces stay out of it: `src/app/server-prefetch.ts` (the paths a server render prefetches) and `stream.ts` (the SSE reading behind `llmStream` and `agentStream`, imported on first use). `useApiAction.ts` runs a call and tracks its loading, success and error state. `apiPaths` (in `endpoints.ts`) holds the path of each GET a server render can
answer ahead of the browser (`/…` relative to the API base, with the `/api` of the route table taken off); `initial.tsx` is the request-scoped cache (`InitialData`, `useInitialData`) a server render fills and the page embeds, and
`useApiQuery(load, key, fromServer(apiPaths.x(…), select))` draws its first render from it with no request.

**May import:** `core/config`, `core/utils` (the SSE parser, in `stream.ts`), `shared/api` and `shared/contract.gen` (type-only) and `@glassyard/server/client` (browser-safe, imports nothing), plus `react` for the hook.

**May be imported by:** pages, `core/ui` and `app/`.

Rules:
- Use global `fetch` only. No API SDKs in the client.
- Add a route here when `server/` adds one; the types come from `shared/`, never redefined.
- Error messages are safe to show. Never put a secret or a request body in one.
- Tests stub `fetch` with `vi.stubGlobal`; nothing reaches the network.

# shared/

The wire contract between the client (`src/`) and the API server (`server/`).

- `api.ts`: request and response DTOs for every `/api/*` route.
- Type-only. It emits nothing and imports nothing but types from `contract.gen.ts` (`server/shared-boundary.test.ts` enforces it).
- The reply of every action is an alias of `ActionOutput<'action_name'>` from `contract.gen.ts`, the generated types of the committed `openapi.json` (`npm run contract:update`), so the type a page reads is the schema the server answers with. A request body stays hand-written here.
- Imported by `src/core/api` and `server/routes`. A change here is a change to both sides.
- Account and sign-in flows (invite info, accept invite, forgot/reset password, `/api/account/*`, avatar upload): their DTOs and error codes are documented on the types in `api.ts`.

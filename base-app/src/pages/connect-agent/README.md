# src/pages/connect-agent

`/connect/agent?req=…`: where a person says yes or no to an agent (Claude Code, any MCP client) that asked to sign in as
them (`docs/AGENT-ACCESS.md`). The agent's `/oauth/authorize` sends the browser here with a one-time request id. A signed-out
visitor meets the sign-in page at this address and comes back to it. It is a signed-in route in the `account` group and in no menu.

- Shows what the person needs to decide: the client's **name and the host of its id and of its callback** (any client can call
  itself "Claude Code"), a "Runs on this computer" badge when the callback is on loopback, who is signed in, and "Read-only. You can
  allow changes per action later in Agent access." An optional name for the connection.
- Approve (the one primary button) and Deny call `POST /api/agent-access/requests/:id/approve` and `/deny`; the answer's
  `redirectTo` is the agent's callback (with its one-time code, or `access_denied`) and the browser goes there with a full load
  (`leaveApp`, `~/core/router`). One `phase` value: ready, working, sent.
- An unknown, used, expired or someone else's request (404 `request_not_found`), no `req`, or agent access being off
  (503 `agents_disabled`) each show a plain message and no buttons. The server binds a request to the first person who opens it.
- **May import:** `~/core/*`. **Imported by:** `src/app/routes.ts` only, lazily.

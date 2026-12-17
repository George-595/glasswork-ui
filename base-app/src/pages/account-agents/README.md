# src/pages/account-agents

`/account/agents`: the agents connected to the signed-in person, and what each may do (`docs/AGENT-ACCESS.md`). Reached from the
Account page. Every call is about the caller; no user id appears here.

- **Connections:** one card per live connection: its name, the client's name and address, when it was connected, last used and
  when it ends (90 days), and **Disconnect** (a `ConfirmDialog`; the agent stops at once).
- **What it may change or open:** a `Switch` per write, or read of their files (`grant: 'always'`), the person could run that an agent may ever run (the server leaves out sensitive
  actions, ones that ask first, page-only ones and anything above an agent's role). Everything starts off. A switch applies at once
  and goes back with a message if the server refuses.
- **Recent activity:** a `DataTable` of the last 50 agent calls: when, action, read or change, result, and why one was refused.
- **For this workspace** (admins only: `agents.enabled` is sent to no one else, so the switch is absent for them): turns agent
  access on or off for everyone. Off, the page says so and still lists what is connected so it can be ended.
- **May import:** `~/core/*`. **Imported by:** `src/app/routes.ts` only, lazily.

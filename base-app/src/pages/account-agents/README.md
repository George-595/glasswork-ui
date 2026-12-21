# src/pages/account-agents

`/account/agents`: the agents connected to the signed-in person, and what each may do (`docs/AGENT-ACCESS.md`). Reached from the
Account page. Every call is about the caller; no user id appears here.

- **Connections:** one card per live connection: its name, the client's name and address, when it was connected, last used and
  when it ends (90 days), and **Disconnect** (a `ConfirmDialog`; the agent stops at once).
- **Acts as:** a native select, per connection: the highest role that agent acts as, Editor unless the person chooses
  (their own role at most; `set_agent_role_cap`). The words beside it say sensitive actions are never available to an agent and
  that raising it above the default ends the connection within 14 days; at Admin a warning says the agent can read people's
  email addresses, the audit log and sent mail. A change reloads the list so the end date and the writes follow it.
- **What it may change or open:** a `Switch` per write, or read of their files (`grant: 'always'`), the person could run that an agent may ever run (the server leaves out sensitive
  actions, page-only ones and anything above an agent's role). Everything starts off. A switch applies at once
  and goes back with a message if the server refuses.
- **Waiting for you:** the changes an agent asked to make that ask first (`confirm` actions, through the approval link): each shows
  the action's title, which connection asked, the input as the audit row keeps it (secret fields hidden) and **Approve** or **Deny**
  (`decide_agent_approval`). A yes lets that exact call run once within 24 hours. The link an agent is given ends in
  `#approval-<id>`, and the page scrolls to it.
- **Recent activity:** a `DataTable` of the last 50 agent calls: when, action, read or change, result, and why one was refused.
- **For this workspace** (admins only: `agents.enabled` is sent to no one else, so the switch is absent for them): turns agent
  access on or off for everyone. Off, the page says so and still lists what is connected so it can be ended.
- **May import:** `~/core/*`. **Imported by:** `src/app/routes.ts` only, lazily.

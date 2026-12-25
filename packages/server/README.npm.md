# @glassyard/server

Define a thing your app can do once. It becomes a REST route, a line in your OpenAPI document and an
MCP tool an AI agent can use, with the same input check and the same permissions each time.

No runtime dependencies. Also inside: sign-in, OAuth for agents, jobs, realtime events, mail, settings,
tracing, error alerts, and one database client over SQLite, Postgres and MySQL. Take only what you need.

```bash
npm install @glassyard/server
# or: pnpm add @glassyard/server
```

Node 24 or later, with `@types/node` if you use TypeScript. For Postgres, install `pg` (and `@types/pg`)
beside it; for MySQL, `mysql2`.

## A server with one action

```ts
import { actionRoutes, createActionRegistry, defineAction } from '@glassyard/server/actions';
import { createApiServer } from '@glassyard/server/http';
import { createLogger } from '@glassyard/server/log';
import { createMcpRoutes, memoryAudit, memoryGrants } from '@glassyard/server/mcp';

const listNotes = defineAction({
  name: 'list_notes',
  title: 'List notes',
  description: 'Lists every note.',
  effect: 'read',
  role: 'user',
  http: { method: 'GET', path: '/api/notes' },
  input: { type: 'object' },
  run: async () => ({ notes: ['Buy milk'] }),
});

const registry = createActionRegistry([listNotes], { roleRank: { user: 0, admin: 1 } });
// Stand-ins: replace both with your own sign-in before anyone else can reach this server.
const ada = { id: '1', name: 'Ada', email: 'ada@example.com', role: 'user' };
const token = process.env.AGENT_TOKEN;

const server = createApiServer({
  settings: { allowedOrigins: [], publicHosts: [] },
  log: createLogger(),
  authenticate: async () => ada,
  routes: [
    ...actionRoutes(registry, { ip: (ctx) => ctx.req.socket.remoteAddress ?? '' }),
    ...createMcpRoutes({
      registry,
      serverInfo: { name: 'notes', version: '1.0.0' },
      authenticate: async (given) =>
        token && given === token
          ? { principal: ada, connection: { id: 'c1', clientName: 'My agent' } }
          : null,
      grants: memoryGrants(),
      audit: memoryAudit(),
      resourceMetadataUrl: 'http://localhost:3000/.well-known/oauth-protected-resource/api/mcp',
    }),
  ],
});
server.listen(3000, '127.0.0.1');
```

Save it as `server.ts` and run `AGENT_TOKEN=choose-one node server.ts`. `GET /api/notes` answers the
page, and `/api/mcp` answers an agent. An agent can only read until the person grants it a write, and
every call is recorded.

[Every entry](https://github.com/George-595/glassyard/blob/main/packages/server/README.md) ·
[Agent access](https://github.com/George-595/glassyard/blob/main/docs/AGENT-ACCESS.md) · MIT

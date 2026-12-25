# @glassyard/server

Define a thing your app can do once. It becomes a REST route, a line in your OpenAPI document and an
MCP tool an AI agent can use, with the same input check and the same permissions each time.

No runtime dependencies. Also inside: sign-in, OAuth for agents, jobs, realtime events, mail, settings,
tracing, error alerts, and one database client over SQLite, Postgres and MySQL. Take only what you need.

```bash
npm install @glassyard/server
# or: pnpm add @glassyard/server
```

Node 24 or later, with `@types/node` if you use TypeScript. SQLite needs nothing more. Postgres and MySQL
each need [one more package](#a-database).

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

## A database

The address picks the database, and the code stays the same:

| Database | Install | `DATABASE_URL` |
|---|---|---|
| SQLite | nothing | `sqlite:./shop.db` |
| Postgres | `npm install pg` | `postgres://user:password@localhost:5432/shop` |
| MySQL 8 | `npm install mysql2` | `mysql://user:password@localhost:3306/shop` |

```js
import { createDbClient, dialectFor, migrate } from '@glassyard/server/db';
import { newId } from '@glassyard/server/ids';

const db = await createDbClient(process.env.DATABASE_URL ?? 'sqlite:./shop.db');

// Your tables. Each migration runs once, so a change is a new entry, never an edit.
await migrate(db, [
  {
    id: '001_orders',
    up: (driver) => {
      const type = dialectFor(driver); // the column types each database spells differently
      return [
        `CREATE TABLE orders (
          id ${type.id} PRIMARY KEY,
          status VARCHAR(20) NOT NULL,
          paid ${type.flag} NOT NULL,
          placed_at ${type.timestamp} NOT NULL
        )`,
      ];
    },
  },
]);

await db.execute('INSERT INTO orders (id, status, paid, placed_at) VALUES (?, ?, ?, ?)', [
  newId(),
  'open',
  true,
  new Date(),
]);
const open = await db.query('SELECT * FROM orders WHERE status = ?', ['open']);
console.log(open); // [{ id: '01…', status: 'open', paid: 1, placed_at: '2026-…Z' }]
await db.close();
```

**The same on all three:** `?` placeholders, transactions, dates (you pass a `Date` and read back ISO text in
UTC), yes/no columns made with `type.flag` (1 or 0), `COUNT(*)` as a number, `isUniqueViolation(err)`, and every
table Glassyard makes for sign-in, jobs, mail and agents.

**What still differs:**

- SQL that only one database knows, such as `RETURNING` or `ON CONFLICT`. Check `db.driver` where you need it.
- `DECIMAL` columns and `AVG` come back as text from Postgres and MySQL, to keep every digit, and so can `SUM`. Wrap
  them in `Number()`, and store money as whole pennies.
- MySQL ignores upper and lower case when it compares text. Add `type.caseSensitive` to a column that must not.
- A migration that fails halfway is undone on SQLite and Postgres. MySQL keeps the tables it already made.
- Changing the address starts an empty database. It does not move your data.

A MySQL server on another machine needs an encrypted connection: add `?ssl={}` to the address. On a private
network you trust, such as Docker Compose, `?allowPublicKeyRetrieval=true` does without. MariaDB is not supported.

**Next.js:** add `serverExternalPackages: ['@glassyard/server']` to `next.config.mjs`, or its build looks for the
database packages you did not install.

[Every entry](https://github.com/George-595/glassyard/blob/main/packages/server/README.md) ·
[Agent access](https://github.com/George-595/glassyard/blob/main/docs/AGENT-ACCESS.md) · MIT

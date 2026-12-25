# glassyard

All of [Glassyard](https://github.com/George-595/glassyard#readme) in one install: accessible React components in
two skins, and a server where one definition is your REST route, your OpenAPI entry and a tool an AI agent can use.

```bash
npm install glassyard react react-dom
# or: pnpm add glassyard react react-dom
```

React 19.2 and Node 24, or later.

## Import the part you need

| Import | What it is |
|---|---|
| `glassyard/ui` | the React components |
| `glassyard/ui/styles.css` | their finished stylesheet (`glassyard/ui/tailwind.css` for an app on Tailwind CSS 4) |
| `glassyard/server/…` | the server, by part: `actions`, `http`, `mcp`, `auth`, `db`, `jobs`, `mail` and more |
| `glassyard/colors` | the colour roles on their own |

The parts stay apart, so a page that imports `glassyard/ui` never carries server code.

## A page

```tsx
import 'glassyard/ui/styles.css';
import { Button, Card, CardContent, CardHeader, CardTitle } from 'glassyard/ui';

export function App() {
  return (
    <div className="ui-app">
      <Card>
        <CardHeader>
          <CardTitle>Orders</CardTitle>
        </CardHeader>
        <CardContent>
          <Button variant="primary">New order</Button>
        </CardContent>
      </Card>
    </div>
  );
}
```

## A database

```js
import { createDbClient } from 'glassyard/server/db';

const db = await createDbClient(process.env.DATABASE_URL ?? 'sqlite:./shop.db');
console.log(await db.query('SELECT 1 AS ok'));
await db.close();
```

SQLite needs nothing more. For Postgres, `npm install pg` and set `DATABASE_URL` to
`postgres://user:password@localhost:5432/shop`. For MySQL 8, `npm install mysql2` and use `mysql://…`. The
[server guide](https://github.com/George-595/glassyard/blob/main/packages/server/README.npm.md#a-database) has tables,
migrations and what differs between the three. In Next.js, also add
`serverExternalPackages: ['@glassyard/server']` to `next.config.mjs`.

## Or install one part

This package holds no code of its own. It brings in these three at the same version, and you can install any of them alone:

- [`@glassyard/ui`](https://www.npmjs.com/package/@glassyard/ui)
- [`@glassyard/server`](https://www.npmjs.com/package/@glassyard/server)
- [`@glassyard/colors`](https://www.npmjs.com/package/@glassyard/colors)

Their guides work here too: read `@glassyard/` as `glassyard/`. MIT.

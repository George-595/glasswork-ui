# Glassyard

**React components in two skins, and a server your AI agents can use too.** Accessible, typed, MIT.

<table>
  <tr>
    <td width="50%"><a href="docs/demo/frost.webp"><img src="docs/demo/frost.webp" alt="A glass dashboard crystallising out of frost as its data arrives." /></a><br /><b>Frost.</b> Data arrives in the glass skin.</td>
    <td width="50%"><a href="docs/demo/plotter.webp"><img src="docs/demo/plotter.webp" alt="A pen plotter drawing the charts in the enterprise skin." /></a><br /><b>Pen plotter.</b> The same arrival in the enterprise skin.</td>
  </tr>
</table>

**[Try it live](https://glasswork.george595.dev)** (the sign-in page shows a demo login) · [Watch the tour](docs/demo/tour.mp4) (93 seconds) ·
[Release notes](CHANGELOG.md)

```bash
npm install glassyard react react-dom
```

Plain JavaScript with its own types and CSS: nothing to compile. React 19.2 and Node 24, or later.

## The components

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

Around 150 parts: an app shell, navigation, tables, forms, sheets, dialogs, charts with a table view and an AI
assistant interface. **Enterprise** stays calm; **glass** bends light through a real liquid-glass material. Each comes
light and dark, and every component is checked against WCAG 2.2 AA in all four.
[Setup, Tailwind and Next.js](packages/ui/README.npm.md) · [Every component](packages/ui/README.md)

## The server

Describe an action once. It becomes a REST route, an entry in your OpenAPI document and a tool an AI agent can call
over MCP, with the same input check and the same permissions each time.

```ts
import { defineAction } from 'glassyard/server/actions';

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
```

An agent reads as the person who connected it, and writes only what that person allowed. Also inside: sign-in, OAuth
for agents, jobs, mail, realtime events, settings, tracing and error alerts, with no runtime dependencies.
[A whole server in one file](packages/server/README.npm.md) · [Every entry](packages/server/README.md)

**Your database:** SQLite works as it is. For Postgres add `npm install pg`; for MySQL 8, `npm install mysql2`. The
address in `DATABASE_URL` picks which one, and your code stays the same.
[A first table, and what differs](packages/server/README.npm.md#a-database)

## The packages

| Install | Import | What |
|---|---|---|
| [`glassyard`](https://www.npmjs.com/package/glassyard) | `glassyard/ui`, `glassyard/server/…` | everything below |
| [`@glassyard/ui`](https://www.npmjs.com/package/@glassyard/ui) | `@glassyard/ui` | the components |
| [`@glassyard/server`](https://www.npmjs.com/package/@glassyard/server) | `@glassyard/server/…` | the server |
| [`@glassyard/colors`](https://www.npmjs.com/package/@glassyard/colors) | `@glassyard/colors` | the colour roles on their own |

## The starter app

[`base-app`](base-app/README.md) is a working app built on both: pages drawn on the server, sign-in, roles, an audit log,
jobs, mail, and an assistant that acts through the same actions as the pages.

```bash
git clone https://github.com/George-595/glassyard.git && cd glassyard
npm install
npm run dev                                       # http://127.0.0.1:5173, nothing to set up
cd base-app && npm run export -- ~/code/my-app    # a copy of your own
```

Sign in with the login shown on the page, then open **Kit** in the sidebar for every component in its states.

## More of it moving

<table>
  <tr>
    <td><a href="docs/demo/draft.webp"><img src="docs/demo/draft.webp" alt="A chart drawn on a drafting table, then developed into the real card." /></a><br /><b>Drafting table.</b> A card is drawn, then developed.</td>
    <td><a href="docs/demo/agent-notes.webp"><img src="docs/demo/agent-notes.webp" alt="The drafting reveal with a spec sheet of the agent's notes beside it." /></a><br /><b>The agent's notes.</b> Its spec sheet, written as it draws.</td>
  </tr>
  <tr>
    <td><a href="docs/demo/assistant.webp"><img src="docs/demo/assistant.webp" alt="The assistant answering and drafting an action card for approval." /></a><br /><b>The assistant.</b> It drafts, and asks before it acts.</td>
    <td><a href="docs/demo/odometer.webp"><img src="docs/demo/odometer.webp" alt="Figures rolling into place, digit by digit, on odometer reels." /></a><br /><b>Odometer.</b> Each digit rolls in on its own reel.</td>
  </tr>
  <tr>
    <td><a href="docs/demo/pointer-light.webp"><img src="docs/demo/pointer-light.webp" alt="A soft light following the pointer across the figure tiles." /></a><br /><b>Pointer light.</b> Tiles catch the light as you pass.</td>
    <td><a href="docs/demo/frost-light.webp"><img src="docs/demo/frost-light.webp" alt="The frost arrival in the light glass theme." /></a><br /><b>Light mode.</b> Every effect works in all four themes.</td>
  </tr>
</table>

Every effect honours reduced motion, draws only when it has to, and backs off on a slow device.

## Working on Glassyard itself

`npm run verify` runs every check: formatting, lint, colours, types, tests, accessibility, bundle size and the npm
packages in a small app of their own. Every dependency is an exact version at least 7 days old.

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [How a version is released](docs/PUBLISHING.md) ·
[Before your app goes live: the legal basics](docs/LAUNCH-CHECKLIST.md)

## Licence

[MIT](LICENSE.md): use it for anything, including things you sell. That covers every earlier version too, from when
this was called Glasswork UI, whatever the licence file inside them says. Parts adapted from other projects keep their
own MIT, ISC and Apache licences, listed in
[`THIRD_PARTY_NOTICES.md`](packages/ui/THIRD_PARTY_NOTICES.md). Made by [George Allan](https://github.com/George-595).

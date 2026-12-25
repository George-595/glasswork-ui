# Glassyard

**React components in two skins, a server your AI agents can use too, and a starter app built on both.**
By [George Allan](https://github.com/George-595).

<table>
  <tr>
    <td width="50%"><a href="docs/demo/frost.webp"><img src="docs/demo/frost.webp" alt="A glass dashboard crystallising out of frost as its data arrives." /></a><br /><b>Frost.</b> Data arrives in the glass skin.</td>
    <td width="50%"><a href="docs/demo/plotter.webp"><img src="docs/demo/plotter.webp" alt="A pen plotter drawing the charts in the enterprise skin." /></a><br /><b>Pen plotter.</b> The same arrival in the enterprise skin.</td>
  </tr>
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

<a href="docs/demo/tour.mp4"><b>Watch the full tour</b></a> (93 seconds, both skins and both modes).

Glassyard is what I build my own apps with. The interface has an enterprise skin that stays calm and a glass skin
that uses a real liquid-glass material over a living backdrop, each in light and dark, every
colour a semantic role, every component checked against WCAG 2.2 AA in all four themes.

## Install

```bash
npm install @glassyard/ui react react-dom     # the components
npm install @glassyard/server                 # the server (Node 24)
```

On npm: [ui](https://www.npmjs.com/package/@glassyard/ui), [server](https://www.npmjs.com/package/@glassyard/server)
and [colors](https://www.npmjs.com/package/@glassyard/colors). Each is plain JavaScript with its own types and CSS, so there is nothing to set up. Start with the
[components](packages/ui/README.npm.md) or the [server](packages/server/README.npm.md), or copy the
whole [starter app](#run-it).

## What's in it

- **Two skins × two modes.** Enterprise (graphite and one azure accent) and glass (refractive
  liquid-glass surfaces over the kit's own `tide` and `honeycomb` WebGL backdrops). Components never ask
  which skin is on: they use roles (`bg-surface`, `text-fg`), and `@glassyard/colors` gives every role
  a value per theme, with a contrast gate.
- **A generation reveal for data and AI.** When data arrives, a card is drawn in by a pen plotter
  (enterprise) or crystallises out of frost (glass). What an AI produced is drafted instead:
  construction lines, a pen walking every box, dimension lines, then the real card develops in.
- **Effects with manners.** An odometer for figures (`RollingNumber`), light that follows the
  pointer (`PointerLight`), frosted sea-glass pebbles: each one honours reduced motion, renders
  on demand and backs off on a device that lags.
- **Everything an app needs.** Shell, navigation, tables with sort and filter, forms, sheets,
  dialogs, toasts, charts with a table view, an assistant interface (messages, tool calls,
  approvals) and an account area.
- **One definition, three uses.** Describe an action once with `defineAction` and it is a REST route, a
  line in your OpenAPI document and an MCP tool an AI agent can call, with the same permissions. An agent
  reads as the person who connected it and writes only what that person granted.
- **A template to start from.** `base-app` is a working app: a React + Vite client rendered on the
  server, a Node API, SQLite / MySQL / Postgres, Anthropic and Gemini, sign-in, roles, an audit
  log, jobs and mail, and an assistant that acts through the same actions as the pages.

## Run it

```bash
npm install
npm run dev       # the base app on http://127.0.0.1:5173 (in-memory SQLite, no setup)
npm run verify    # biome + oxlint + colour/page/craft checks + 7-day dep quarantine
                  # + typecheck + tests + axe + bundle budget
```

Sign in with the public development login shown on the sign-in page. Open **Kit** in the sidebar
for every component in its states. To start an app of your own: `cd base-app && npm run export --
~/code/my-app` (see [`base-app/README.md`](base-app/README.md)).

| Path | What |
|---|---|
| [`packages/ui/`](packages/ui/README.md) | `@glassyard/ui`: the components, the two skins, light and dark |
| [`packages/colors/`](packages/colors/README.md) | `@glassyard/colors`: every colour, as roles per skin and mode, with the contrast gate |
| [`packages/server/`](packages/server/README.md) | `@glassyard/server`: actions, MCP, OpenAPI, sign-in, jobs, realtime, mail and databases |
| [`base-app/`](base-app/README.md) | the app template |
| [`docs/LAUNCH-CHECKLIST.md`](docs/LAUNCH-CHECKLIST.md) | the legal basics before an app built on the kit goes live: privacy notice, terms, consent, erasing accounts, cookies, licences, refunds, honest claims, AI disclosure |
| [`docs/USING-THE-KIT.md`](docs/USING-THE-KIT.md) | the app frame every app uses, and how my own apps pin a release from `releases/` |
| [`docs/PUBLISHING.md`](docs/PUBLISHING.md) | how a version reaches npm |

Some documents were written while this was a folder of another repo: wherever they say `apps/`, read
the repo root. Until December 2026 the project was called Glasswork UI. Every dependency is an exact pin at least 7 days
old (`.npmrc`, `npm run check:deps`).

## Licence

[MIT](LICENSE.md): use it for anything, including things you sell. That covers every earlier version too,
Glasswork UI releases included, whatever the licence file inside them says.

Parts adapted from other projects keep their own MIT, ISC and Apache licences; they are listed with their
notices in [`packages/ui/THIRD_PARTY_NOTICES.md`](packages/ui/THIRD_PARTY_NOTICES.md).
[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

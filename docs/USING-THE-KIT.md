# Using the kit in an app

This page is about the author's own apps, which pin a release from this repo's `releases/`. Anyone else
installs the packages from npm: see the [README](../README.md#install).

Every app built on Glassyard installs `@glassyard/ui` and `@glassyard/colors` as packages, pinned to one
released version, and, once it has moved its server core over, `@glassyard/server` at the same version
(`packages/server/README.md`). Nothing is copied into the app: a kit change reaches an app only when that app
bumps its pin, so one change can never break every app at once.

```text
┌─ glassyard ──────────────────────┐  kit-release  ┌─ releases/ (in this repo) ──┐
│ packages/ui, packages/colors     │ ────────────▶ │ glassyard-ui-1.0.0.tgz      │
│   fix or add here first          │               │ glassyard-colors-1.0.0.tgz  │
└──────────────────────────────────┘               └──────────────┬──────────────┘
                                                                   │ npm install (pinned URL,
                                                                   ▼ sha512 in the lockfile)
                                                   ┌─ an app ────────────────────┐
                                                   │ node_modules/@glassyard/ui  │
                                                   │ node_modules/@glassyard/colors │
                                                   └─────────────────────────────┘
```

## Rules

1. **Change the kit here, never in an app.** A bug found in an app is fixed in glassyard and
   merged, then each app that wants it bumps its pin.
2. **Every change to what an app ships is a new version.** Raise `version` in
   `packages/ui/package.json`, `packages/colors/package.json` and `packages/server/package.json`
   (they move together), run `node scripts/kit-release.mjs`, and commit the new tarballs in `releases/` with the change.
   A released tarball is never overwritten; `npm run check` (`kit-release.mjs --check`) fails if
   the packages differ from their current release.
3. **An app pins an exact release** in its `package.json`:

   ```json
   "@glassyard/colors": "https://raw.githubusercontent.com/George-595/glassyard/main/releases/glassyard-colors-1.0.0.tgz",
   "@glassyard/ui": "https://raw.githubusercontent.com/George-595/glassyard/main/releases/glassyard-ui-1.0.0.tgz"
   ```

   To update, change the version in both lines and run `npm install`. The lockfile records each
   tarball's sha512, so the bytes cannot change under the app. Railway, Vercel and Docker builds
   fetch it like any other dependency: the repo is public, no token is needed.
4. **No cooldown for the kit.** The 7-day release-age rule is for outside packages. Glassyard
   is our own, so its releases are exempt (George, 27 Nov 2026); `check:deps` accepts a
   Glassyard release URL as an exact pin. Its own dependencies (React, motion, …) still follow
   the rule.
5. **Releasing is done from a session** and lands by pull request; no registry account is
   involved.
6. **Every app is bumped on its own.** When a release (a new
   `releases/glassyard-ui-*.tgz`) lands on `main`, `.github/workflows/kit-bump.yml` opens one pull
   request per app listed in `.github/kit-apps.json` (`kit/v<version>`, against that app's base:
   `dev` for Furniture Friends). `scripts/kit-bump.mjs` rewrites the pins and the lockfile from
   the tarballs here, without npm, **and merges it** (George, 27 Nov 2026: "If it works in
   Glasswork, it should work in all the other repos"). So test a release here before merging it.
   If the kit adds or moves a third-party dependency the pull request is left open with a note,
   and needs one `npm install` first. It is also left open when the release newly exports a
   name the app exports itself next to `export * from '@glassyard/ui'` (that typechecks but blanks
   the page at runtime: Vite's "conflicting star exports"). An app can opt out with `"merge": false` in
   `kit-apps.json`. To re-run it, start "Kit bump PRs" by hand from the Actions tab. To run
   the same thing locally: `node scripts/kit-bump.mjs <app-dir>`.

## Security of the bump workflow

The repo is public, so the workflow is built so that no one but George can make it run, and
it never runs anyone else's code:

- It runs only on George's own pushes to `main`, or by his hand. Never on pull requests or
  forks (no `pull_request_target`), and it uses no third-party actions.
- The built-in `GITHUB_TOKEN` gets no permissions. The app token, `KIT_BUMP_TOKEN`, is a
  fine-grained token limited to the repos in `kit-apps.json` with Contents and Pull requests
  write, stored as a secret of the `kit-bump` environment, which only `main` may use.
- `main` is protected by the `protect-main` ruleset (no force-push, no deletion), workflow
  runs from any outside contributor need George's approval, Actions may only use this repo's
  own actions (`local_only`), the default workflow token is read-only, and `CODEOWNERS` makes
  George the owner of everything, `.github/` above all. All set 27 Nov 2026.
- Public repos cost no Actions minutes.

## An app's own extensions

An app that needs a piece the kit does not have, and that is not generic enough to go upstream,
keeps it in its own small workspace package (george595.dev's `packages/site-ui`) and builds it on
the kit's public exports only: `@glassyard/ui`, `@glassyard/ui/chunk-recovery`, `@glassyard/ui/styles.css` and
`@glassyard/ui/tokens.css`.
Since 1.0.56 the package does not export `./src/*`, so a deep import fails to resolve. If an app
needs a kit internal, export it from `packages/ui/src/index.ts` in a kit release.

## Tailwind

The kit's `styles.css` already tells Tailwind to scan the kit's own sources, wherever it is
installed. An app's CSS adds `@source` for its own folders only.

## A deploy while the app is open

An app whose pages are separate files reloads itself once when one is gone after a deploy. Take that
from `@glassyard/ui/chunk-recovery` (`createChunkRecovery`), never a copy: it also knows that Safari cancels
downloads when a link out is tapped, and does not reload over the tap. Wiring:
`base-app/src/app/chunk-errors.ts`, and the `import()` of each page catches as `loadRoute` in
`base-app/src/app/screens.tsx` does (held, it stays on its skeleton; without that the error screen shows
while the person is leaving). Any other automatic reload in an app asks `isLeaving()` first.

## An app that sleeps when idle

The person who wakes it waits for the whole start. Two things from the kit shorten it (1.0.75):

- **A compile cache in the image.** In the Dockerfile's last stage, once the app's files are in place and
  after `USER node`:

  ```dockerfile
  ENV NODE_COMPILE_CACHE=/app/.compile-cache NODE_COMPILE_CACHE_PORTABLE=1
  RUN node node_modules/@glassyard/ui/scripts/checks/warm-compile-cache.mjs /
  ```

  Make `/app/.compile-cache` writable by that user first, and name the pages people open. It never
  fails a build: look for `compile cache: filled` in the build log.
- **`preloadAfterFirstReply(server, source)`** from `@glassyard/server/http`, in production.

## The app frame

Apps do not build their own layout pieces. `AppShell` carries them:

| Need | Prop or component |
|---|---|
| Sidebar, or none for a one-page app | `sidebar` (optional) |
| Way back to the hub | `home={{ href }}`: sidebar foot and first breadcrumb |
| Where you are | `breadcrumbs` |
| Pull to refresh | `onRefresh` |
| A live activity | `live={<LiveIsland … />}` |
| Back to top | on by default (`backToTop`) |
| The page's main action | `<Fab label="Add" />`, anywhere in the page |
| Any other floating button | `<Floating order={n}>` |

Everything that floats lives in one stack in the bottom-right corner: it never overlaps itself,
sits above the phone's tab bar and any save bar, clears the safe area, and toasts stack above it.
An app without `AppShell` renders `<FloatingStack>` once near its root.

# Publishing to npm

`npm run public:build` turns the three packages into what a stranger installs: compiled JavaScript, type
declarations and finished CSS, as three `.tgz` files in `dist/`. It publishes nothing. Only the owner
publishes, by hand, with the steps below.

## Once

1. Make an account on [npmjs.com](https://www.npmjs.com/signup) and turn on two-factor sign-in.
2. [Create the free organisation](https://www.npmjs.com/org/create) called `glassyard`. That is what reserves
   every `@glassyard/…` name.
3. In this folder: `npm login`.

## Each version

```bash
npm run public:check -- --fresh             # installs the files in a new app and uses them
npm run public:check -- --fresh --pm pnpm   # the same with pnpm

npm publish ./dist/glassyard-colors-1.2.0.tgz
npm publish ./dist/glassyard-server-1.2.0.tgz
npm publish ./dist/glassyard-ui-1.2.0.tgz     # last: it installs colors
```

Keep the `./`: without it npm takes `dist/…` for a GitHub repository. Each publish asks for its own two-factor
approval in the browser. Add `--dry-run` to see what one would send.

A published version can never be changed, and can be taken back only in its first 72 hours. To fix one,
raise the version in all three packages, add a line to [`CHANGELOG.md`](../CHANGELOG.md) and publish again.

## Versions

The three packages always share one version. A fix raises the last number, a new feature the middle one, and
a change that can break an app the first one. `@ui-sdk` is still a beta, so it stays pinned to the exact
version tested here.

## Two builds of the same code

| | `releases/` | `dist/` |
|---|---|---|
| Made by | `npm run release` | `npm run public:build` |
| For | the author's own apps, by URL | everyone, from npm |
| Holds | TypeScript source and the house checks | compiled JavaScript, types and CSS |

They come from the same source at the same version. `npm run verify` builds both and proves the `dist/` one in
a small app made from the code in each package's `README.npm.md`.

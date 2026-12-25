# Publishing to npm

`npm run public:build` turns the packages into what a stranger installs: compiled JavaScript, type
declarations and finished CSS, as four `.tgz` files in `dist/`. It publishes nothing. Only the owner
publishes, by hand, with the steps below.

## Once

1. Make an account on [npmjs.com](https://www.npmjs.com/signup) and turn on two-factor sign-in.
2. [Create the free organisation](https://www.npmjs.com/org/create) called `glassyard`. That is what reserves
   every `@glassyard/…` name.
3. In this folder: `npm login`.

## Each version

**Write the notes first.** Add a section for the version at the top of [`CHANGELOG.md`](../CHANGELOG.md), for
someone who installs the package and knows nothing about this repo: what they can now do, what was wrong and
is fixed, and what they must change. No private app names, people, pull request numbers or job codes.
`scripts/release-notes.mjs` refuses a version with no notes and catches the usual slips of that kind. It runs in
`npm run check`, in the pull request's check and before every npm build. It cannot know every private name, so
read them once as a stranger too.

Then:

```bash
npm run public:check -- --fresh             # installs the files in a new app and uses them
npm run public:check -- --fresh --pm pnpm   # the same with pnpm

npm stage publish ./dist/glassyard-colors-1.3.0.tgz --access public
npm stage publish ./dist/glassyard-server-1.3.0.tgz --access public
npm stage publish ./dist/glassyard-ui-1.3.0.tgz --access public
npm stage publish ./dist/glassyard-1.3.0.tgz --access public     

node scripts/release-notes.mjs --print        # the text for the GitHub release, tagged v1.3.0
```

Keep the `./`: without it npm takes `dist/…` for a GitHub repository. `npm stage publish` puts a package
in npm's waiting area and asks for nothing. Add `--dry-run` to see what one would send.

Then the owner opens the staged packages on [npmjs.com](https://docs.npmjs.com/staged-publishing), selects all
four and approves them together, with one two-factor check. Nobody can install a version before that. npm is
still rolling out approving several at once: if the page only takes one at a time, approve `glassyard` last, as
it installs the other three.

A published version can never be changed, and can be taken back only in its first 72 hours. To fix one,
raise the version in the three packages, write its notes and publish again.

## Versions

The packages always share one version; `glassyard` has no source of its own and takes theirs. A fix raises the
last number, a new feature the middle one, and a change that can break an app the first one. `@ui-sdk` is
still a beta, so it stays pinned to the exact version tested here.

## Two builds of the same code

| | `releases/` | `dist/` |
|---|---|---|
| Made by | `npm run release` | `npm run public:build` |
| For | the author's own apps, by URL | everyone, from npm |
| Holds | TypeScript source and the house checks | compiled JavaScript, types and CSS |

They come from the same source at the same version. `npm run verify` builds both and proves the `dist/` one in
a small app made from the code in each package's `README.npm.md`. To include the databases, set
`TEST_POSTGRES_URL` and `TEST_MYSQL_URL` to empty ones and run `npm run public:check -- --fresh`.

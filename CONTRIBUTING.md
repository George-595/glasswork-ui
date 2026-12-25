# Contributing

Bug reports and small fixes are welcome. For a new component or a larger change, open an issue first
so nobody builds something that will not be merged.

```bash
npm install       # Node 24; also sets up the pre-commit checks
npm run dev       # the demo app, with every component under Kit
npm run verify    # everything a pull request must pass
```

- `packages/ui`, `packages/colors` and `packages/server` are the three packages; `base-app` is the starter
  app that uses them all. Each folder's README says how it is laid out.
- A component comes with its tests and passes the accessibility check in both skins, light and dark.
- Colours are roles from `@glassyard/colors`, never values. `npm run check` says where one slipped in.
- A new dependency needs a reason in the pull request. Every version is pinned and at least 7 days old.
- Do not raise the version or commit to `releases/`: that happens when a release is made.

By contributing you agree that your work is under the [MIT License](LICENSE.md).

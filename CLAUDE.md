# CLAUDE.md

Glassyard: a React component kit (`packages/ui`, `packages/colors`) and the app template built
on it (`base-app`). Wherever older docs say `apps/`, read the repo root.

**Checks are the rules.** `npm run check` runs before every commit (a pre-commit hook that
`npm install` sets up) and enforces colours (roles from `@glassyard/colors` only), pages (kit
components only, no `.css`, inline `style` or arbitrary Tailwind), craft, the release and every
kit version line, and the search-provable rules in `scripts/check-rules.mjs` (each says why). `npm
run verify` (adds typecheck, tests, axe, the bundle budget and the 7-day dependency quarantine)
must pass before you call a change done. A pull request to main also runs it on GitHub
(`.github/workflows/verify.yml`, the only PR CI in George's repos: public repo, no minutes) and
cannot merge until that `verify` check is green.

**Rules only tighten** (George, 17 Dec 2026): SQL lives in the data layer only (`sql-in-data-layer`).
Old breaks of a rule sit in `scripts/check-rules.baseline.json`, which may only shrink: fix a new
break, never list it; after a fix run `node scripts/check-rules.mjs --shrink`. A rule or oxlint override
that reaches no file fails the check (`@glassyard/ui/checks/rule-guard`).

**One copy of the shared checks** (George, 20 Dec 2026): the colour, page and craft checks, the
rule guard and the browser installer ship in the kit (`packages/ui/scripts/checks/`, bins
`glassyard-check-*` and `glassyard-browsers`). Apps run them from the kit; never copy one into a repo.
Per-repo additions go in `glassyard-checks.json`.

**Shipping a kit change:** raise `version` in both packages, `npm run release` (tarballs into
`releases/`), bump `base-app`'s pins and `npm install`. Apps take the kit by pinning a release
(`docs/USING-THE-KIT.md`).

## Judgement calls no check catches

- Read the folder's `README.md` before editing it: it says what may import what.
- If the kit lacks a look or a piece, add it to the kit with its test and axe pass; never style around it in a page. Extend an existing component with a prop before making a second one.
- Generic pieces go in the kit; app-specific composition stays in `base-app/src/core/ui`. Never copy upstream code or a restrictive licence into the kit: write effects from the contract.
- A new dependency needs a reason in the commit (why not ~100 lines of our own, licence, maintainers, transitive count).
- Button level by intent, one primary per view. Primary is ink, not a hue; azure marks only links, focus, selection and the secondary level. Pair every colour signal with text, an icon or an arrow.
- Native elements first; custom widgets follow the WAI-ARIA APG. Test accessible names the way a browser computes them, not only `textContent` in jsdom (a collapsed plain space passes jsdom and fails a screen reader).
- Every animation stops under reduced motion; sound only answers a deliberate action. Never put `backdrop-filter` on a card or badge: blur is for chrome with text passing under it.
- UI follows the anti-slop defaults in `docs/TASTE.md`; break one only with a stated reason.
- The server is the authorization guard; client hiding is cosmetic. Anything the assistant can do goes through `defineAction` with the caller's role checks.
- Status changes are `UPDATE … WHERE id AND from-state`, acting on `rowsAffected`; one `phase` value on the client, never several booleans.
- Inside `db.transaction`, read only through `tx` (SQLite has one connection and hangs). Do slow CPU work (scrypt) before the transaction. Use `ON CONFLICT` behind `db.driver`, never a caught duplicate.
- Notify inside the transaction of the action that caused it. Events are hints: clients refetch after any gap.
- Job handlers run at least once, so make them idempotent (`dedupeKey` is only a window). Run-time admin settings go in the settings service, not env.
- A change that touches SQL is done only when `npm run test:db` passes on SQLite, Postgres and MySQL. Keep migrations small: MySQL DDL cannot roll back, so fix forward.
- Server rendering: draw the server's value first and browser-only values after mount (`useHydrated`); server-drawn dates use a fixed zone.
- Pad the known- and unknown-account paths to the same minimum time; mail goes through the outbox.
- Every audit finding or repeated mistake becomes a check (a rule in `scripts/check-rules.mjs`, a lint or a test), not prose.

Lint is oxlint, formatting is biome. Do not add ESLint or Prettier.

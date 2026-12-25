# The kit's checks

Every app runs these from the kit, through bins (`glassyard-check-*`) or imports
(`@glassyard/ui/checks/<name>`). Never copy one into a repo. A repo's own additions go in
`glassyard-checks.json` (`config.mjs`).

| File | What |
|---|---|
| `check-colours.mjs`, `check-pages.mjs`, `check-craft.mjs` | colours, pages and craft habits |
| `rule-guard.mjs` | the shrink-only baseline (rename-aware) and the rule-reach checks |
| `import-graph.mjs` | a static import walker with no dependency |
| `check-imports.mjs` | `glassyard-check-imports`: no circular import, and none up through the layers in `import-layers.json` |
| `check-modules.mjs` | `glassyard-check-modules`: fenced modules (below) |
| `types.d.mts`, `module-manifest.schema.json` | the manifest and config types and schema |
| `browsers.mjs` | the browser installer |
| `warm-compile-cache.mjs` | `glassyard-warm-compile-cache`: run once in an app's Dockerfile, so a sleeping app wakes sooner |

## `glassyard-check-modules`

Fences a repo into modules: who owns each file, table and adapter, what may import what, and a baseline
of today's breaks that only shrinks. It reads TypeScript and JavaScript with a regex walk over a tested
tokenizer (comments, strings, template literals and regex literals never produce edges), so it needs no
compiler and no dependency.

```
glassyard-check-modules --config modules.config.json            # check (the default)
  --shrink            lower the baseline to what is left (never raises, never adds)
  --init-baseline     write the first baseline from today's findings (only when none exists, in the working tree or in
                      the committed copy the branch started from)
  --write-map         write the generated map; the default run fails when it is stale
  --touched <ref>     the modules `git diff --no-renames <ref>` touches (both sides of a rename) and the modules that
                      depend on them
  --json              file classes, the module graph (late edges marked) and the summary
  --ai-lists          the expanded `ai` file lists
  --entry-names <m>   the names files outside module <m> import, per file (`type ` marks type-only)
  --root <dir>        the repository root (default: the current folder)
```

Types: `import type { ModuleManifest, ModulesConfig } from '@glassyard/ui/checks/types'`. Schema for a
manifest's `$schema`: `node_modules/@glassyard/ui/scripts/checks/module-manifest.schema.json`
(`@glassyard/ui/checks/module-manifest.schema.json`).

### How a file is classified

First match wins: `ignore`, `tests`, `testing` (config globs, or a module's `testing.ts`), a module's
`paths`, a module's `infra`, `shared` (the kernel), `open` (composition), `below` (generic), then
`unowned` (R8) when it is under the folder that holds the modules' folder, else `outside` (not fenced).
A module is **moved** when its manifest has no `moves`; before that its files sit where `paths` says and
`moves` maps each to its place in the folder (that is how `ai` globs, written module-relative, keep working).
Paths in a manifest are repo-relative; paths in the config are relative to its `root`, except `baseline` and
`map` (repo-relative).

Test and testing files are exempt from R1, R3, R23 and R25 (they may build the whole app: this is intended) and
are never importable by production code (R7). Every import edge counts for R1 and R3, type-only ones included.
Only R12 (what a hosted root loads at run time) ignores type-only edges, and only `import type` and
`export type`: `import { type A } from './hub.ts'` is not erased by Node's type stripping, so it still loads
the module and counts.

### The rules

"Zero" rules cannot be listed in the baseline. Each message names the file and line and says how to fix it.

| Id | Rule | Baseline |
|---|---|---|
| R0 | `module-manifest-invalid`: a manifest or the config does not match the types | zero |
| R1 | `module-deep-import`: a file outside module M imports a file of M that is not an entry | yes |
| R2 | `module-entry-missing`: a moved module has no `index.ts` | zero |
| R3 | `module-undeclared-dependency`: an import into module N, N not in `dependsOn` (`lateDependsOn` does not count) | yes |
| R4 | `module-unused-dependency`: a `dependsOn` entry no import uses | zero |
| R5 | `module-cycle`: the declared `dependsOn` graph has a cycle | zero |
| R6 | `module-shared-imports-module`: kernel or below imports a module, owned infra or composition | yes |
| R7 | `module-testing-in-production`: production imports a test, rig or `testing.ts` | yes |
| R8 | `module-unowned-file`: a source file under the modules' tree has no class | zero |
| R9 | `module-double-owner`: two manifests claim a file | zero |
| R10 | `module-own-index`: a module's file imports its own `index.ts` or `hub.ts` | yes |
| R11 | `module-star-export`: an entry file has `export *` | zero |
| R12 | `module-hub-entry-in-hosted`: a hosted root reaches a `hub.ts` by value imports | zero |
| R13 | `module-glob-unreached`: a manifest or config glob (brace alternatives one by one) matches no file | zero |
| R14 | `module-coverage`: a `coverage` folder has no owner or two | zero |
| R15 | `module-spec-missing`: a `specs` entry does not exist | zero |
| R16 | `module-legacy-paths`: a moved module's `paths` is not exactly `["<folder>/**"]`, or a module with `moves` already is | zero |
| R17 | `module-table-unowned`: a table of the migrations' final schema is in no manifest | zero |
| R18 | `module-table-double-owned`: a table in two `tables` lists, or listed and never created | zero |
| R19 | `module-foreign-table-write`: data-layer SQL writes a table its module neither owns nor replicates | yes |
| R20 | `module-replicate-invalid`: a `replicates` table is the module's own, missing, or its owner is not in `dependsOn` | zero |
| R21 | `module-foreign-table-read`: data-layer SQL reads a table it neither owns nor lists in `reads` | yes |
| R22 | `module-read-without-dependency`: a `reads` table whose owner is not in `dependsOn` (or does not exist) | zero |
| R23 | `module-imports-composition`: a module imports a composition file | yes |
| R24 | `module-dynamic-table`: SQL names a table through `${…}` in a file not in `dynamicTables`, or a listing names a table the module neither owns, reads nor replicates | zero |
| R25 | `module-foreign-infra`: a module imports infra owned by another module | yes |
| R26 | `module-repository-layer`: a file under `<module>/<repositoryDir>/` imports the module's code outside it | zero |
| R27 | `module-late-invalid`: a `lateDependsOn` key is unknown, in `dependsOn`, or the module itself | zero |
| R28 | `module-ai-conflict`: a file is in both `ai.safe` and `ai.model` | zero |

R0 is not in the design's numbering; it reports manifests the checker cannot read.

### Tables and SQL

The final table set is read from the migrations in file order: `CREATE TABLE`, `ALTER TABLE … RENAME TO`,
`DROP TABLE` with literal names (`CREATE TEMP TABLE` and virtual tables are not counted). SQL is read from
string and template literals in module-owned data-layer files (the config's `dataLayer` regex on the
repo-relative path) that look like a statement; `FROM` and `JOIN` read, `INSERT … INTO`, `UPDATE`,
`DELETE FROM`, `TRUNCATE` and DDL write, and `ON DUPLICATE KEY UPDATE`, `DO UPDATE` and `FOR UPDATE` are not
tables. A name in `${…}` is R24, bare or quoted (`"${t}"`, a backtick or bracket) or schema-qualified (`main.${t}`).
Limits: a table name built by string concatenation outside a literal is not seen; the second table of a comma
join (`FROM a, b`) is not read; a statement split over several literals is read one literal at a time, so a
keyword and its table in different literals are missed.

### Baselines

`{ "<rule slug>": { "<file>": <count> } }` (the keys are the slugs in the table above, not `R1`), like `check-rules.baseline.json`. A new break fails; a fixed break
fails until `--shrink` records it; a count raised against `git merge-base origin/main HEAD` fails. **A renamed
file keeps its count**: for a key the base lacks, the checker follows `git diff -M50% -l0` (no rename limit, so a large move still counts; working tree against the
base, so a staged `git mv` counts) to the old path and compares with that count. A move that also raises the
count still fails. `rule-guard`'s `grownSinceHead` does this for every baseline that uses it, and takes the
baseline's path (`readBaseline`, `writeBaseline`, `guard`, `runCli` too).

### Speed

Measured on a synthetic 1,800-file fixture: about 0.15 s. The rules themselves are a small part of a real run;
most of it is reading files and the git calls. The tokenizer appends runs of
plain characters, keeps a 64-character tail for the regex-or-division decision and reads literal text from the
source, so large files stay linear. Output is sorted by plain code-unit order (`<`), the same on every machine.

### Probe: Biome `noPrivateImports` through an `index.ts` re-export (21 Dec 2026, Biome 2.6.7)

Question: could `/** @package */` tags give an in-editor signal that a module's internals are private, with
the folder's `index.ts` as the one way in? Setup: `lib/mod/private.ts` exports `secret` with `@package`;
`lib/mod/index.ts` re-exports it; the rule at `error`.

| Import | Result |
|---|---|
| (a) `import { secret } from '../lib/mod/private.ts'`, from outside the folder | **fails** (as intended) |
| (b) `import { secret } from '../lib/mod/index.ts'`, the re-export | **fails too**: the tag follows the symbol through the re-export |
| (b2) the same re-export with `/** @public */` on it, or renamed (`export { pk as renamed }`) | **fails** |
| a file in a sub-folder of `lib/mod/` importing `../private.ts` | passes |
| `import('../lib/mod/private.ts')` | not checked (the rule ignores dynamic imports) |

So `@package` cannot say "private except through the index": a re-export is not an exit. Only a wrapper
declaration in `index.ts` (a designed facade, which the design avoids) would pass. Not a usable in-editor
signal for module fences; `glassyard-check-modules` stays the one mechanism (follow-up F8: drop it).

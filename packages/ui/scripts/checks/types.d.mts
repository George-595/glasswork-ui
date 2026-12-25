// Types for glassyard-check-modules: the manifest of one module and the repo-level config.
// Import them with `import type { ModuleManifest, ModulesConfig } from '@glassyard/ui/checks/types'`.
// The JSON schema (`@glassyard/ui/checks/module-manifest.schema.json`) says the same for manifests.

/** One module's manifest, `module.json` in the module's folder. Paths are relative to the repository root
    unless said otherwise. */
export interface ModuleManifest {
  $schema?: string;
  /** kebab-case; equals the folder name. */
  name: string;
  /** One line: what the module does (shown in the generated map). */
  summary: string;
  /** Docs it implements. Each must exist (R15). */
  specs: string[];
  /** Modules whose public entries this module may import. Default deny. Acyclic overall (R5). Each must be
      used by at least one import (R4). */
  dependsOn: string[];
  /** Modules this one reaches only at run time, through a late port a composition layer fills after this
      module is built; each with its reason. Not an import: importing one still fails R3. Excluded from R5 and
      drawn dashed in the map. A key may not be in `dependsOn` or be the module itself (R27). */
  lateDependsOn?: Record<string, string>;
  /** Code it owns. While it still sits elsewhere: those locations; after its move: exactly
      `["<folder>/**"]`, the folder holding `module.json` (R16). Each glob must match a file (R13). */
  paths: string[];
  /** Migration only: where a move tool puts each owned file (`to` is relative to the module folder). Removed by
      the move. */
  moves?: { from: string; to: string }[];
  /** Adapter files outside the module folder that belong to it. Only this module and composition may import
      them (R25). Each glob must match (R13). */
  infra?: string[];
  /** Public entries that exist besides `index.ts`. */
  entries?: { hub?: true; testing?: true };
  /** The AI boundary: which of its files must never reach a model, and which are model code. Globs are
      module-relative (matched against the file's path inside the module folder, through `moves` before the
      move); a glob starting with the config's root folder names the module's owned infra instead. */
  ai: { safe: string[]; model: string[] };
  /** Tables it owns (the migrations' final schema). Every table has exactly one owner (R17, R18). */
  tables: string[];
  /** Tables of other modules its SQL reads, each with the reason. The owner must be in `dependsOn` (R22). */
  reads?: Record<string, string>;
  /** Tables of other modules it writes as a replica (R20). */
  replicates?: string[];
  /** Module-relative data-layer files whose SQL names a table through a variable, each with the closed list of
      tables it may name and why (R24). */
  dynamicTables?: Record<string, { tables: string[]; reason: string }>;
  /** Tables created by a package's own migrations that the repo runs and does not provide itself. Not checked
      against SQL. */
  packageTables?: string[];
  /** Route patterns it owns (read by the repo's own ownership tests). */
  routes: string[];
  /** Settings key prefixes it owns (read by the repo's own ownership tests). */
  settings: string[];
  /** Client code it owns, recorded and checked for coverage, not fenced. */
  ui: string[];
  /** Shared library files it owns, recorded and checked for coverage, not fenced. */
  lib?: string[];
}

/** The repo-level config, read with `glassyard-check-modules --config <file>`. Paths are relative to `root`,
    except `baseline` and `map`, which are relative to the repository root. */
export interface ModulesConfig {
  $schema?: string;
  /** Folder the paths below are relative to, from the repository root. */
  root: string;
  /** Glob of manifests: the folder holding each `module.json` is the module's folder. */
  manifests: string;
  /** Source files the import graph covers. */
  source: string[];
  /** Path aliases for the resolver: `{ "~/": "src/" }`. */
  aliases?: Record<string, string>;
  /** Shared code any module may import; it imports only `below` (R6). */
  shared: { name: string; paths: string[] }[];
  /** Code that may import any module's public entries and owned infra, and nothing behind them. */
  open: { name: string; paths: string[] }[];
  /** Generic code anyone may import; imports no module and no owned infra (R6). */
  below: string[];
  /** Entry file names. */
  entries: { public: string[]; hub?: string; testing?: string };
  /** The hosted roots: they may not reach a `hub` entry (R12). */
  hosted?: { paths: string[] };
  /** Test files: exempt from R1, R3, R23, R25; never importable by production (R7). */
  tests: string[];
  /** Rig and fake files: never importable by production (R7). */
  testing: string[];
  /** Files no rule looks at (generated code). */
  ignore?: string[];
  /** Tables: migrations to read in order, and the data-layer files whose SQL is checked (a RegExp source tested
      on the repo-relative path). */
  tables?: { migrations: string; dataLayer: string };
  /** Module-relative folder that holds a module's SQL; its files import nothing else of the module (R26). */
  repositoryDir?: string;
  /** The AI boundary outside modules. `later` globs may match nothing (not built yet) and are listed as such. */
  ai?: {
    safe: string[];
    model: string[];
    later?: { safe: string[]; model: string[] };
  };
  /** Client and lib coverage: every folder a glob matches is owned by exactly one manifest field. */
  coverage?: { glob: string; field: 'ui' | 'lib' }[];
  /** Shrink-only baseline file (repository-relative). */
  baseline: string;
  /** Generated map (repository-relative). */
  map?: string;
}

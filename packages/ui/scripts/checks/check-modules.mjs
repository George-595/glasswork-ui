#!/usr/bin/env node
// check-modules — fenced modules for a repo: who owns each file, table, and adapter, what may import
// what, and a shrink-only baseline for the breaks that exist today.
//
//   glasswork-check-modules --config <modules.config.json> [flags]
//
//   (no flag)            check; exit 1 on a new break, a stale baseline, a stale map or a zero rule broken
//   --shrink             lower the baseline to what is left (never raises, never adds)
//   --init-baseline      write the first baseline from the current findings (only when none exists)
//   --write-map          write the generated map (the config's `map`)
//   --check              the default, spelled out
//   --touched <ref>      the modules `git diff <ref>` touches, and the modules that depend on them
//   --json               file classes, the module graph (late edges marked) and the summary, as JSON
//   --ai-lists           the expanded `ai` file lists (`safe`, `model`, `notBuilt`), as JSON
//   --entry-names <m>    the names files outside module <m> import from each of its files
//   --root <dir>         the repository root (default: the current folder)
//
// Generic: nothing here knows any repo's module names. The manifest and config types are in
// `@apps/ui/checks/types`, the manifest JSON schema in `@apps/ui/checks/module-manifest.schema.json`,
// the rules and the way to fix each in `scripts/checks/README.md` (shipped with the kit).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  buildGraph,
  expandBraces,
  globMatcher,
  globRegex,
  joinPosix,
  listFiles,
  scanFile,
  tokenize,
} from './import-graph.mjs';
import {
  applyBaseline,
  baselineCommitted,
  baselineRefs,
  grownSinceHead,
  readBaseline,
  shrunk,
  writeBaseline,
} from './rule-guard.mjs';

// ---------------------------------------------------------------------------------------------
// The rules. `baseline`: whether today's breaks may be listed (and then only shrink).

export const RULES = {
  R0: { slug: 'module-manifest-invalid', baseline: false },
  R1: { slug: 'module-deep-import', baseline: true },
  R2: { slug: 'module-entry-missing', baseline: false },
  R3: { slug: 'module-undeclared-dependency', baseline: true },
  R4: { slug: 'module-unused-dependency', baseline: false },
  R5: { slug: 'module-cycle', baseline: false },
  R6: { slug: 'module-shared-imports-module', baseline: true },
  R7: { slug: 'module-testing-in-production', baseline: true },
  R8: { slug: 'module-unowned-file', baseline: false },
  R9: { slug: 'module-double-owner', baseline: false },
  R10: { slug: 'module-own-index', baseline: true },
  R11: { slug: 'module-star-export', baseline: false },
  R12: { slug: 'module-hub-entry-in-hosted', baseline: false },
  R13: { slug: 'module-glob-unreached', baseline: false },
  R14: { slug: 'module-coverage', baseline: false },
  R15: { slug: 'module-spec-missing', baseline: false },
  R16: { slug: 'module-legacy-paths', baseline: false },
  R17: { slug: 'module-table-unowned', baseline: false },
  R18: { slug: 'module-table-double-owned', baseline: false },
  R19: { slug: 'module-foreign-table-write', baseline: true },
  R20: { slug: 'module-replicate-invalid', baseline: false },
  R21: { slug: 'module-foreign-table-read', baseline: true },
  R22: { slug: 'module-read-without-dependency', baseline: false },
  R23: { slug: 'module-imports-composition', baseline: true },
  R24: { slug: 'module-dynamic-table', baseline: false },
  R25: { slug: 'module-foreign-infra', baseline: true },
  R26: { slug: 'module-repository-layer', baseline: false },
  R27: { slug: 'module-late-invalid', baseline: false },
  R28: { slug: 'module-ai-conflict', baseline: false },
};
const SLUG_TO_ID = Object.fromEntries(Object.entries(RULES).map(([id, r]) => [r.slug, id]));

// ---------------------------------------------------------------------------------------------
// Validation of the manifest and the config (the JSON schema says the same; a test keeps them equal)

export const MANIFEST_KEYS = {
  $schema: 'string',
  name: 'string',
  summary: 'string',
  specs: 'strings',
  dependsOn: 'strings',
  lateDependsOn: 'record',
  paths: 'strings',
  moves: 'moves',
  infra: 'strings',
  entries: 'entries',
  ai: 'ai',
  tables: 'strings',
  reads: 'record',
  replicates: 'strings',
  dynamicTables: 'dynamic',
  packageTables: 'strings',
  routes: 'strings',
  settings: 'strings',
  ui: 'strings',
  lib: 'strings',
};
export const MANIFEST_REQUIRED = [
  'name',
  'summary',
  'specs',
  'dependsOn',
  'paths',
  'ai',
  'tables',
  'routes',
  'settings',
  'ui',
];
export const CONFIG_KEYS = [
  '$schema',
  'root',
  'manifests',
  'source',
  'aliases',
  'shared',
  'open',
  'below',
  'entries',
  'hosted',
  'tests',
  'testing',
  'ignore',
  'tables',
  'repositoryDir',
  'ai',
  'coverage',
  'baseline',
  'map',
];
export const CONFIG_REQUIRED = [
  'root',
  'manifests',
  'source',
  'shared',
  'open',
  'below',
  'entries',
  'tests',
  'testing',
  'baseline',
];

const isStrings = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isRecordOfStrings = (v) =>
  v !== null &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.values(v).every((x) => typeof x === 'string');

/** The reasons a manifest is not a `ModuleManifest` (empty when it is). `folderName` is its folder. */
export function validateManifest(m, folderName) {
  const errors = [];
  if (m === null || typeof m !== 'object' || Array.isArray(m))
    return ['the manifest is not an object'];
  for (const k of Object.keys(m)) if (!(k in MANIFEST_KEYS)) errors.push(`unknown field "${k}"`);
  for (const k of MANIFEST_REQUIRED) if (!(k in m)) errors.push(`missing field "${k}"`);
  for (const [k, kind] of Object.entries(MANIFEST_KEYS)) {
    if (!(k in m)) continue;
    const v = m[k];
    let ok = true;
    if (kind === 'string') ok = typeof v === 'string';
    else if (kind === 'strings') ok = isStrings(v);
    else if (kind === 'record') ok = isRecordOfStrings(v);
    else if (kind === 'moves')
      ok =
        Array.isArray(v) &&
        v.every((x) => x && typeof x.from === 'string' && typeof x.to === 'string');
    else if (kind === 'entries')
      ok =
        v !== null &&
        typeof v === 'object' &&
        Object.entries(v).every(([a, b]) => (a === 'hub' || a === 'testing') && b === true);
    else if (kind === 'ai')
      ok = v !== null && typeof v === 'object' && isStrings(v.safe) && isStrings(v.model);
    else if (kind === 'dynamic')
      ok =
        v !== null &&
        typeof v === 'object' &&
        Object.values(v).every((x) => x && isStrings(x.tables) && typeof x.reason === 'string');
    if (!ok) errors.push(`field "${k}" has the wrong shape`);
  }
  if (typeof m.name === 'string') {
    if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(m.name)) errors.push('name must be kebab-case');
    if (m.name !== folderName)
      errors.push(`name "${m.name}" must equal its folder "${folderName}"`);
  }
  return errors;
}

function validateConfig(c) {
  const errors = [];
  if (c === null || typeof c !== 'object' || Array.isArray(c))
    return ['the config is not an object'];
  for (const k of Object.keys(c)) if (!CONFIG_KEYS.includes(k)) errors.push(`unknown field "${k}"`);
  for (const k of CONFIG_REQUIRED) if (!(k in c)) errors.push(`missing field "${k}"`);
  for (const k of ['root', 'manifests', 'baseline'])
    if (k in c && typeof c[k] !== 'string') errors.push(`"${k}" must be a string`);
  for (const k of ['source', 'below', 'tests', 'testing', 'ignore'])
    if (k in c && !isStrings(c[k])) errors.push(`"${k}" must be a list of strings`);
  for (const k of ['shared', 'open'])
    if (
      k in c &&
      !(Array.isArray(c[k]) && c[k].every((x) => typeof x?.name === 'string' && isStrings(x.paths)))
    )
      errors.push(`"${k}" must be a list of { name, paths }`);
  if ('entries' in c && !(isStrings(c.entries?.public) && c.entries.public.length > 0))
    errors.push('"entries.public" must list at least one file name');
  return errors;
}

// ---------------------------------------------------------------------------------------------
// Loading

const norm = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '');
const underRoot = (rootDir, g) => (rootDir === '' ? g : joinPosix(rootDir, g));

/** Compiles a list of globs to one test. */
const anyOf = (globs) => {
  const ms = globs.map(globMatcher);
  return (f) => ms.some((m) => m(f));
};

/**
 * Reads the config, finds and validates every manifest, builds the import graph and classifies every file.
 * Returns the model every rule reads. Manifest problems are in `model.problems` (rule R0).
 */
export function loadConfig(configPath, { repoRoot = process.cwd() } = {}) {
  const repo = resolve(repoRoot);
  const configFile = norm(resolve(repo, configPath).slice(repo.length + 1));
  const cfg = JSON.parse(readFileSync(resolve(repo, configPath), 'utf8'));
  const cfgErrors = validateConfig(cfg);
  if (cfgErrors.length) throw new Error(`${configFile}: ${cfgErrors.join('; ')}`);
  const rootDir = ['', '.'].includes(cfg.root) ? '' : norm(cfg.root);
  const rooted = (g) => underRoot(rootDir, g);
  const files = listFiles(repo, rootDir);
  const model = {
    repo,
    cfg,
    configFile,
    rootDir,
    files,
    problems: [],
    modules: new Map(),
    rooted,
  };

  // manifests
  const manifestFiles = files.filter(globMatcher(rooted(cfg.manifests)));
  for (const mf of manifestFiles) {
    const folder = dirname(mf);
    const folderName = basename(folder);
    let m;
    try {
      m = JSON.parse(readFileSync(join(repo, mf), 'utf8'));
    } catch (err) {
      model.problems.push({ file: mf, line: 1, why: `not valid JSON (${err.message})` });
      continue;
    }
    const errors = validateManifest(m, folderName);
    if (errors.length) {
      for (const e of errors) model.problems.push({ file: mf, line: 1, why: e });
      if (typeof m?.name !== 'string' || !isStrings(m.paths ?? [])) continue;
    }
    const mod = {
      name: m.name ?? folderName,
      m,
      file: mf,
      folder,
      moved: m.moves === undefined,
    };
    const exact = [`${folder}/**`];
    mod.exactFolder =
      Array.isArray(m.paths) && m.paths.length === 1 && norm(m.paths[0]) === exact[0];
    mod.pathsMatch = anyOf(m.paths ?? []);
    mod.infraMatch = anyOf(m.infra ?? []);
    mod.moves = (m.moves ?? []).flatMap(({ from, to }) =>
      expandBraces(from).map((f) => {
        const magic = f.includes('*');
        const cut = magic ? f.slice(0, f.search(/\*/)) : '';
        return {
          re: globRegex(f),
          to,
          magic,
          prefix: magic ? cut.slice(0, cut.lastIndexOf('/') + 1) : '',
        };
      }),
    );
    if (model.modules.has(mod.name))
      model.problems.push({ file: mf, line: 1, why: `module name "${mod.name}" is used twice` });
    else model.modules.set(mod.name, mod);
  }
  const statik = rooted(cfg.manifests).split('*')[0];
  const modulesDir = norm(statik);
  model.modulesDir = modulesDir === '' ? '' : modulesDir;
  model.scope = modulesDir === '' ? rootDir : norm(dirname(modulesDir));

  // config classes
  model.ignore = anyOf((cfg.ignore ?? []).map(rooted));
  model.tests = anyOf(cfg.tests.map(rooted));
  model.testing = anyOf(cfg.testing.map(rooted));
  model.shared = anyOf(cfg.shared.flatMap((s) => s.paths).map(rooted));
  model.open = anyOf(cfg.open.flatMap((s) => s.paths).map(rooted));
  model.below = anyOf(cfg.below.map(rooted));
  model.hostedRoots = cfg.hosted ? anyOf(cfg.hosted.paths.map(rooted)) : () => false;
  const entryNames = cfg.entries;
  model.entryFiles = new Map(); // file -> { module, kind }
  for (const mod of model.modules.values()) {
    for (const n of entryNames.public)
      model.entryFiles.set(`${mod.folder}/${n}`, { mod, kind: 'public' });
    if (entryNames.hub)
      model.entryFiles.set(`${mod.folder}/${entryNames.hub}`, { mod, kind: 'hub' });
    if (entryNames.testing)
      model.entryFiles.set(`${mod.folder}/${entryNames.testing}`, { mod, kind: 'testing' });
  }

  // the graph
  const aliases = Object.fromEntries(
    Object.entries(cfg.aliases ?? {}).map(([k, v]) => [k, rooted(v)]),
  );
  const graph = buildGraph(repo, cfg.source.map(rooted), { aliases, files });
  model.graph = graph;
  model.sourceSet = new Set(graph.files);
  model.cache = new Map();
  for (const f of graph.files) model.cache.set(f, classifyFile(model, f));
  return model;
}

function classifyFile(model, file) {
  if (model.ignore(file)) return { cls: 'ignore' };
  if (model.tests(file)) return { cls: 'tests' };
  const entry = model.entryFiles.get(file);
  if (model.testing(file) || entry?.kind === 'testing')
    return { cls: 'testing', module: entry?.mod.name };
  const owners = [];
  const infraOwners = [];
  for (const mod of model.modules.values()) {
    if (mod.pathsMatch(file)) owners.push(mod.name);
    if (mod.infraMatch(file)) infraOwners.push(mod.name);
  }
  if (owners.length + infraOwners.length > 0) {
    const claimed = [...new Set([...owners, ...infraOwners])];
    if (owners.length) return { cls: 'module', module: owners[0], claimed, entry: entry?.kind };
    return { cls: 'infra', module: infraOwners[0], claimed };
  }
  if (model.shared(file)) return { cls: 'shared' };
  if (model.open(file)) return { cls: 'open' };
  if (model.below(file)) return { cls: 'below' };
  if (model.scope === '' || file.startsWith(`${model.scope}/`)) return { cls: 'unowned' };
  return { cls: 'outside' };
}

/** `{ cls, module?, … }` for a file: ignore, tests, testing, module, infra, shared, open, below, unowned or outside
 *  (§ the precedence: ignore, tests, testing, a module's paths, a module's infra, shared, open, below). */
export function classify(model, file) {
  return model.cache.get(file) ?? classifyFile(model, file);
}

// ---------------------------------------------------------------------------------------------
// Module paths: where a file sits inside its module

/** A file's path inside module `mod`: relative to its folder once moved, through `moves` before. */
export function innerPath(mod, file) {
  if (mod.moved)
    return file.startsWith(`${mod.folder}/`) ? file.slice(mod.folder.length + 1) : null;
  for (const mv of mod.moves) {
    if (!mv.re.test(file)) continue;
    if (mv.magic) return joinPosix(mv.to, file.slice(mv.prefix.length));
    const folderLike = /(^|\/)$|^\.$|^$/.test(mv.to);
    return folderLike ? joinPosix(mv.to, basename(file)) : joinPosix(mv.to);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Tables

const stripQuotes = (s) => s.replace(/^["`[]|["`\]]$/g, '').toLowerCase();

/** The final table set of the migrations, in order: CREATE TABLE, ALTER TABLE … RENAME TO, DROP TABLE. */
export function finalTables(model) {
  const t = model.cfg.tables;
  const set = new Set();
  if (!t?.migrations) return set;
  const names = model.files.filter(globMatcher(model.rooted(t.migrations))).sort();
  const re =
    /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(["`[]?[A-Za-z_]\w*["`\]]?)|\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(["`[]?[A-Za-z_]\w*["`\]]?)\s+RENAME\s+TO\s+(["`[]?[A-Za-z_]\w*["`\]]?)|\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(["`[]?[A-Za-z_]\w*["`\]]?)/gi;
  for (const f of names) {
    const src = readFileSync(join(model.repo, f), 'utf8');
    for (const m of tokenize(src).code.matchAll(re)) {
      if (m[1]) set.add(stripQuotes(m[1]));
      else if (m[2]) {
        const from = stripQuotes(m[2]);
        if (set.has(from)) {
          set.delete(from);
          set.add(stripQuotes(m[3]));
        }
      } else if (m[4]) set.delete(stripQuotes(m[4]));
    }
  }
  return set;
}

const SQL_LIKE =
  /\bselect\b[\s\S]*\bfrom\b|\binsert\s+(?:or\s+\w+\s+|ignore\s+)?into\b|\breplace\s+into\b|\bdelete\s+from\b|\bupdate\s+[\w."`[\]${}]+\s+set\b|\b(?:create|alter|drop)\s+table\b|\btruncate\b|\bjoin\b[\s\S]*\bon\b/i;
const SQL_KW =
  /\b(DELETE\s+FROM|INSERT\s+(?:OR\s+\w+\s+|IGNORE\s+)?INTO|REPLACE\s+INTO|INTO|UPDATE|TRUNCATE(?:\s+TABLE)?|(?:ALTER|DROP|CREATE)\s+TABLE(?:\s+IF\s+(?:NOT\s+)?EXISTS)?|FROM|JOIN)\s+/gi;

/** The tables one source text's SQL names: `{ table, write, line }`, and `{ dynamic: true, line }` for a table
    named through `${…}`. Only string and template literals that look like a statement are read. */
export function sqlTables(source, known) {
  const out = [];
  for (const lit of tokenize(source).literals) {
    if (!SQL_LIKE.test(lit.text)) continue;
    for (const m of lit.text.matchAll(SQL_KW)) {
      const kw = m[1].toUpperCase().replace(/\s+/g, ' ');
      if (
        kw === 'UPDATE' &&
        /\b(?:ON|FOR|DO|KEY)\s+$/i.test(lit.text.slice(Math.max(0, m.index - 8), m.index))
      )
        continue;
      const rest = lit.text.slice(m.index + m[0].length);
      const line = lit.line + (lit.text.slice(0, m.index).match(/\n/g)?.length ?? 0);
      // `${t}`, `"${t}"`, a backtick- or bracket-quoted one (the backtick escaped in a template: `\`${t}\``) and
      // `main.${t}` all name the table at run time
      if (/^\\?["`[]?(?:[A-Za-z_]\w*\\?["`\]]?\.\\?["`[]?)?\$\{/.test(rest)) {
        out.push({ dynamic: true, line });
        continue;
      }
      const nm = /^["`[]?(?:[A-Za-z_]\w*["`\]]?\.["`[]?)?([A-Za-z_]\w*)/.exec(rest);
      if (!nm) continue;
      const table = nm[1].toLowerCase();
      if (!known.has(table)) continue;
      out.push({ table, write: kw !== 'FROM' && kw !== 'JOIN', line });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The AI lists

/** The expanded `ai` lists: `{ safe, model, notBuilt, both }`, sorted repo-relative files. Test and rig files are
    left out (they are never roots). Globs of a module are module-relative (through `moves` before its move);
    one that starts with the config root folder names the module's owned infra instead. */
export function aiLists(model) {
  const safe = new Set();
  const mod = new Set();
  const notBuilt = [];
  const prod = (f) => {
    const c = classify(model, f).cls;
    return c !== 'tests' && c !== 'testing' && c !== 'ignore';
  };
  const lists = (m, where) => {
    const out = { safe: [], model: [] };
    for (const key of ['safe', 'model']) {
      // a manifest without its lists is reported by R0, and has nothing to list here
      const globs = m.m.ai?.[key];
      for (const g of Array.isArray(globs) ? globs : []) {
        const repoRel = model.rootDir !== '' && g.startsWith(`${model.rootDir}/`);
        const test = globMatcher(g);
        for (const f of model.graph.files) {
          if (!prod(f)) continue;
          const c = classify(model, f);
          if (c.module !== m.name) continue;
          if (
            repoRel
              ? c.cls === 'infra' && test(f)
              : c.cls === 'module' && test(innerPath(m, f) ?? '\0')
          )
            out[key].push(f);
        }
      }
    }
    return where === 'safe' ? out.safe : out.model;
  };
  for (const m of model.modules.values()) {
    for (const f of lists(m, 'safe')) safe.add(f);
    for (const f of lists(m, 'model')) mod.add(f);
  }
  const ai = model.cfg.ai;
  if (ai) {
    for (const [key, set] of [
      ['safe', safe],
      ['model', mod],
    ])
      for (const g of ai[key] ?? [])
        for (const f of model.graph.files.filter(globMatcher(model.rooted(g))))
          if (prod(f)) set.add(f);
    for (const key of ['safe', 'model'])
      for (const g of ai.later?.[key] ?? []) {
        for (const alt of expandBraces(model.rooted(g))) {
          const hit = model.graph.files.filter(globMatcher(alt)).filter(prod);
          if (hit.length === 0) notBuilt.push(alt);
          for (const f of hit) (key === 'safe' ? safe : mod).add(f);
        }
      }
  }
  const both = [...safe].filter((f) => mod.has(f)).sort();
  return { safe: [...safe].sort(), model: [...mod].sort(), notBuilt: notBuilt.sort(), both };
}

// ---------------------------------------------------------------------------------------------
// The module graph

/** `{ edges: [{ from, to, late }], ranks: Map, cycles: string[][] }` from the manifests alone. */
export function moduleGraph(model) {
  const edges = [];
  const dep = new Map();
  for (const m of model.modules.values()) {
    dep.set(
      m.name,
      (m.m.dependsOn ?? []).filter((d) => model.modules.has(d)),
    );
    for (const d of m.m.dependsOn ?? []) edges.push({ from: m.name, to: d, late: false });
    for (const d of Object.keys(m.m.lateDependsOn ?? {}))
      edges.push({ from: m.name, to: d, late: true });
  }
  // strongly connected components (Tarjan), for cycles
  let index = 0;
  const stack = [];
  const meta = new Map();
  const sccs = [];
  const visit = (v) => {
    meta.set(v, { i: index, low: index, on: true });
    index++;
    stack.push(v);
    for (const w of dep.get(v) ?? []) {
      if (!meta.has(w)) {
        visit(w);
        meta.get(v).low = Math.min(meta.get(v).low, meta.get(w).low);
      } else if (meta.get(w).on) meta.get(v).low = Math.min(meta.get(v).low, meta.get(w).i);
    }
    if (meta.get(v).low === meta.get(v).i) {
      const comp = [];
      let w;
      do {
        w = stack.pop();
        meta.get(w).on = false;
        comp.push(w);
      } while (w !== v);
      sccs.push(comp);
    }
  };
  for (const v of [...dep.keys()].sort()) if (!meta.has(v)) visit(v);
  const cycles = [];
  for (const comp of sccs) {
    const selfLoop = comp.length === 1 && (dep.get(comp[0]) ?? []).includes(comp[0]);
    if (comp.length < 2 && !selfLoop) continue;
    const inComp = new Set(comp);
    const start = [...comp].sort()[0];
    // a path from start back to start inside the component
    const path = [start];
    const seen = new Set();
    const walk = (v) => {
      for (const w of [...(dep.get(v) ?? [])].sort()) {
        if (!inComp.has(w)) continue;
        if (w === start) return true;
        if (seen.has(w)) continue;
        seen.add(w);
        path.push(w);
        if (walk(w)) return true;
        path.pop();
      }
      return false;
    };
    walk(start);
    cycles.push([...path, start]);
  }
  const ranks = new Map();
  const rank = (v, trail = new Set()) => {
    if (ranks.has(v)) return ranks.get(v);
    if (trail.has(v)) return -1;
    trail.add(v);
    let r = 0;
    for (const w of dep.get(v) ?? []) {
      const rw = rank(w, trail);
      if (rw < 0) {
        trail.delete(v);
        return -1;
      }
      r = Math.max(r, rw + 1);
    }
    trail.delete(v);
    ranks.set(v, r);
    return r;
  };
  for (const v of dep.keys()) rank(v);
  return { edges, ranks, cycles };
}

// ---------------------------------------------------------------------------------------------
// The rules

const q = (s) => `\`${s}\``;

/** Runs every rule; returns `{ findings, stats }`. A finding is `{ id, rule, file, line, why }`. */
export function runRules(model) {
  const findings = [];
  const add = (id, file, line, why) =>
    findings.push({ id, rule: RULES[id].slug, file, line: line ?? 1, why });
  const { cfg, modules, graph } = model;
  for (const p of model.problems) add('R0', p.file, p.line, p.why);
  const mods = [...modules.values()].sort((a, b) => cmp(a.name, b.name));
  const cls = (f) => classify(model, f);
  const entryOf = (name) => `${modules.get(name).folder}/${cfg.entries.public[0]}`;
  const isEntry = (f) => model.entryFiles.has(f);
  const sharedHint = cfg.shared[0]?.name ?? 'kernel';

  // --- ownership: R8, R9
  for (const f of graph.files) {
    const c = cls(f);
    if (c.cls === 'unowned')
      add(
        'R8',
        f,
        1,
        `${q(f)} has no owner: add it to one module's ${q('paths')} (or ${q('infra')}), or to the config's ${q('below')} if it is generic.`,
      );
    if (c.claimed && c.claimed.length > 1) {
      add(
        'R9',
        f,
        1,
        `${q(f)} is claimed by ${q(c.claimed[0])} and ${q(c.claimed[1])}: narrow one of the globs.`,
      );
    }
  }

  // --- the graph and its edges
  const uses = new Map(); // "M>N" -> count of non-test imports
  let crossModule = 0;
  const hostedRoots = graph.files.filter(model.hostedRoots);
  for (const e of graph.edges) {
    const cf = cls(e.from);
    const ct = cls(e.to);
    const production = ['module', 'infra', 'shared', 'open', 'below', 'unowned'].includes(cf.cls);
    if (production && (ct.cls === 'testing' || ct.cls === 'tests'))
      add(
        'R7',
        e.from,
        e.line,
        `Production code never imports test rigs (${q(e.to)}). Move the shared part out of the rig, or inject it.`,
      );
    if (cf.cls === 'tests' || cf.cls === 'testing' || cf.cls === 'ignore' || cf.cls === 'outside')
      continue;
    const M = cf.cls === 'module' || cf.cls === 'infra' ? cf.module : null;
    if (ct.cls === 'module') {
      const N = ct.module;
      if (M === N) {
        if (ct.entry === 'public' || ct.entry === 'hub')
          add(
            'R10',
            e.from,
            e.line,
            `Inside ${q(M)}, import the file directly, never the module's own index (load order).`,
          );
        continue;
      }
      if (M !== null) {
        crossModule++;
        uses.set(`${M}>${N}`, (uses.get(`${M}>${N}`) ?? 0) + 1);
        if (!isEntry(e.to))
          add(
            'R1',
            e.from,
            e.line,
            `${q(e.to)} is private to module ${q(N)}. Import it from ${q(entryOf(N))} (add a named export there if it is missing), or move this code into ${q(N)}.`,
          );
        if (!(modules.get(M).m.dependsOn ?? []).includes(N))
          add(
            'R3',
            e.from,
            e.line,
            `${q(M)} does not declare ${q(N)}. If the dependency is right and keeps the graph acyclic, add it to ${q('dependsOn')}; if ${q(N)} is built after ${q(M)}, take it as a late port: put the port's type in the shared kernel (${q(sharedHint)} in the config) or ${q(`${modules.get(M).folder}/api.ts`)}, have composition fill it, and add ${q(N)} to ${q('lateDependsOn')} with the reason.`,
          );
      } else if (cf.cls === 'open') {
        if (!isEntry(e.to))
          add(
            'R1',
            e.from,
            e.line,
            `${q(e.to)} is private to module ${q(N)}. Import it from ${q(entryOf(N))} (add a named export there if it is missing), or move this code into composition.`,
          );
      } else if (cf.cls === 'shared' || cf.cls === 'below')
        add(
          'R6',
          e.from,
          e.line,
          `The kernel and below import no module. Move ${q(e.to)} into the kernel (or lib), or keep this code in a module.`,
        );
    } else if (ct.cls === 'infra') {
      const N = ct.module;
      if (M === N) continue;
      if (M !== null) {
        if (cf.cls === 'infra' && (modules.get(M).m.dependsOn ?? []).includes(N)) {
          uses.set(`${M}>${N}`, (uses.get(`${M}>${N}`) ?? 0) + 1);
          continue;
        }
        add(
          'R25',
          e.from,
          e.line,
          `${q(e.to)} is ${q(N)}'s adapter: import what you need from ${q(entryOf(N))} (export it there), or have composition pass it in.`,
        );
      } else if (cf.cls === 'shared' || cf.cls === 'below')
        add(
          'R6',
          e.from,
          e.line,
          `The kernel and below import no module. Move ${q(e.to)} into the kernel (or lib), or keep this code in a module.`,
        );
    } else if (ct.cls === 'open') {
      if (M !== null)
        add(
          'R23',
          e.from,
          e.line,
          `Modules never import composition (${q(e.to)}): take the value as an argument of create<Name>Module, or move the type to the kernel.`,
        );
      else if (cf.cls === 'shared' || cf.cls === 'below')
        add(
          'R6',
          e.from,
          e.line,
          `The kernel and below import no module. Move ${q(e.to)} into the kernel (or lib), or keep this code in a module.`,
        );
    }
  }

  // --- R11 star exports, R2 missing entry, R26 repository layer
  for (const [file, { mod }] of model.entryFiles) {
    if (!model.sourceSet.has(file)) continue;
    for (const e of graph.edges)
      if (e.from === file && e.reexport && e.names.includes('*'))
        add(
          'R11',
          file,
          e.line,
          `Public entries re-export by name: list what ${q(mod.name)} exposes.`,
        );
  }
  for (const m of mods) {
    if (!m.moved) continue;
    const idx = cfg.entries.public.map((n) => `${m.folder}/${n}`);
    if (!idx.some((f) => model.sourceSet.has(f)))
      add(
        'R2',
        m.file,
        1,
        `Module ${q(m.name)} has no ${cfg.entries.public[0]}: create it with named exports of what other modules use (${q(`--entry-names ${m.name}`)}).`,
      );
  }
  if (cfg.repositoryDir) {
    for (const e of graph.edges) {
      const cf = cls(e.from);
      const ct = cls(e.to);
      if (cf.cls !== 'module' || ct.cls !== 'module' || cf.module !== ct.module) continue;
      const m = modules.get(cf.module);
      if (!m.moved) continue;
      const repoDir = `${m.folder}/${cfg.repositoryDir}/`;
      if (e.from.startsWith(repoDir) && !e.to.startsWith(repoDir))
        add(
          'R26',
          e.from,
          e.line,
          `Repositories hold SQL only and call nothing above them: move the shared type to lib or ${q(`${m.name}/${cfg.repositoryDir}/`)}.`,
        );
    }
  }

  // --- R12 hosted reach
  if (cfg.hosted && hostedRoots.length) {
    const byFrom = new Map();
    for (const e of graph.edges) {
      if (e.typeOnly) continue;
      if (!byFrom.has(e.from)) byFrom.set(e.from, []);
      byFrom.get(e.from).push(e);
    }
    const seen = new Set(hostedRoots);
    const queue = [...hostedRoots];
    const reported = new Set();
    while (queue.length) {
      const f = queue.shift();
      for (const e of byFrom.get(f) ?? []) {
        if (seen.has(e.to)) continue;
        seen.add(e.to);
        const entry = model.entryFiles.get(e.to);
        if (entry?.kind === 'hub') {
          if (!reported.has(e.to)) {
            reported.add(e.to);
            add(
              'R12',
              e.from,
              e.line,
              `The hosted app never loads hub-only code (${q(e.to)}): import from ${q(entryOf(entry.mod.name))}, or move the need into composition.`,
            );
          }
          continue;
        }
        if (model.sourceSet.has(e.to)) queue.push(e.to);
      }
    }
  }

  // --- module graph: R4, R5, R27, unknown names
  const mg = moduleGraph(model);
  for (const m of mods) {
    for (const n of m.m.dependsOn ?? []) {
      if (!modules.has(n)) {
        add(
          'R4',
          m.file,
          1,
          `${q(m.name)} declares ${q(n)}, which is not a module: remove it from ${q('dependsOn')}.`,
        );
        continue;
      }
      if (!uses.has(`${m.name}>${n}`))
        add(
          'R4',
          m.file,
          1,
          `${q(m.name)} declares ${q(n)} but never imports it: remove it from ${q('dependsOn')}.`,
        );
    }
    for (const n of Object.keys(m.m.lateDependsOn ?? {})) {
      let why = null;
      if (!modules.has(n)) why = 'is not a module';
      else if (n === m.name) why = 'is the module itself';
      else if ((m.m.dependsOn ?? []).includes(n))
        why = `is already in dependsOn: a run-time edge is only for what is not imported (remove one)`;
      if (why) add('R27', m.file, 1, `${q(n)} in ${q(m.name)}'s lateDependsOn ${why}.`);
    }
  }
  for (const c of mg.cycles)
    add(
      'R5',
      modules.get(c[0])?.file ?? model.configFile,
      1,
      `Declared dependencies form a cycle: ${c.join(' → ')}. Move the shared part down or invert one edge with a late port.`,
    );

  // --- R15 specs, R16 legacy paths
  for (const m of mods) {
    for (const s of m.m.specs ?? []) {
      const p = s.replace(/#.*$/, '');
      if (!existsSync(join(model.repo, p))) add('R15', m.file, 1, `${q(s)} does not exist.`);
    }
    const legacy = (m.m.paths ?? []).find((p) => norm(p) !== `${m.folder}/**`);
    if (m.moved && !m.exactFolder)
      add(
        'R16',
        m.file,
        1,
        `Module code lives in its folder: move ${q(legacy ?? m.folder)} into ${q(`${m.folder}/`)} (the repo's move tool, then drop ${q('moves')}).`,
      );
    if (!m.moved && m.exactFolder)
      add(
        'R16',
        m.file,
        1,
        `Module code lives in its folder: ${q(m.name)} has moved, so remove ${q('moves')} from its manifest.`,
      );
  }

  // --- R13 reach
  const reach = (file, where, globs, files, rel = (f) => f) => {
    for (const g of globs)
      for (const alt of expandBraces(g)) {
        const t = globMatcher(alt);
        if (!files.some((f) => t(rel(f)))) {
          add(
            'R13',
            file,
            1,
            `${q(alt)} in ${where} matches nothing: fix or remove it (a rule that reaches nothing guards nothing).`,
          );
        }
      }
  };
  const all = model.files;
  const src = graph.files;
  reach(model.configFile, 'source', cfg.source.map(model.rooted), all);
  for (const key of ['shared', 'open'])
    reach(model.configFile, key, cfg[key].flatMap((s) => s.paths).map(model.rooted), src);
  reach(model.configFile, 'below', cfg.below.map(model.rooted), src);
  reach(model.configFile, 'tests', cfg.tests.map(model.rooted), all);
  reach(model.configFile, 'testing', cfg.testing.map(model.rooted), all);
  reach(model.configFile, 'ignore', (cfg.ignore ?? []).map(model.rooted), all);
  if (cfg.hosted) reach(model.configFile, 'hosted', cfg.hosted.paths.map(model.rooted), src);
  if (cfg.tables?.migrations)
    reach(model.configFile, 'tables.migrations', [model.rooted(cfg.tables.migrations)], all);
  if (cfg.ai) {
    reach(model.configFile, 'ai.safe', (cfg.ai.safe ?? []).map(model.rooted), src);
    reach(model.configFile, 'ai.model', (cfg.ai.model ?? []).map(model.rooted), src);
  }
  for (const c of cfg.coverage ?? [])
    reach(model.configFile, 'coverage', [model.rooted(c.glob.replace(/\/$/, '/**'))], all);
  for (const m of mods) {
    reach(m.file, 'paths', m.m.paths ?? [], all);
    reach(m.file, 'infra', m.m.infra ?? [], all);
    for (const key of ['ui', 'lib'])
      for (const g of m.m[key] ?? []) {
        const both = [g, model.rooted(g)];
        for (const alt of both.flatMap(expandBraces)) void alt;
        const hit = expandBraces(g).every((alt) => {
          const a = globMatcher(alt);
          const b = globMatcher(model.rooted(alt));
          const abs = alt.replace(/\/$/, '');
          return all.some(
            (f) => a(f) || b(f) || f.startsWith(`${abs}/`) || f.startsWith(`${model.rooted(abs)}/`),
          );
        });
        if (!hit)
          add(
            'R13',
            m.file,
            1,
            `${q(g)} in ${key} matches nothing: fix or remove it (a rule that reaches nothing guards nothing).`,
          );
      }
    const own = src.filter((f) => classify(model, f).module === m.name);
    const ownInner = own.filter((f) => classify(model, f).cls === 'module');
    const ownInfra = own.filter((f) => classify(model, f).cls === 'infra');
    for (const key of ['safe', 'model'])
      for (const g of m.m.ai?.[key] ?? [])
        for (const alt of expandBraces(g)) {
          const repoRel = model.rootDir !== '' && alt.startsWith(`${model.rootDir}/`);
          const t = globMatcher(alt);
          const hit = repoRel ? ownInfra.some(t) : ownInner.some((f) => t(innerPath(m, f) ?? '\0'));
          if (!hit)
            add(
              'R13',
              m.file,
              1,
              `${q(alt)} in ai.${key} matches nothing: fix or remove it (a rule that reaches nothing guards nothing).`,
            );
        }
    for (const key of Object.keys(m.m.dynamicTables ?? {}))
      for (const alt of expandBraces(key)) {
        const t = globMatcher(alt);
        if (!ownInner.some((f) => t(innerPath(m, f) ?? '\0')))
          add(
            'R13',
            m.file,
            1,
            `${q(alt)} in dynamicTables matches nothing: fix or remove it (a rule that reaches nothing guards nothing).`,
          );
      }
  }

  // --- R14 coverage
  for (const c of cfg.coverage ?? []) {
    const re = globRegex(model.rooted(c.glob.replace(/\/$/, '')));
    const folders = new Set();
    for (const f of all) {
      const parts = f.split('/');
      for (let i = 1; i < parts.length; i++) {
        const d = parts.slice(0, i).join('/');
        if (re.test(d)) folders.add(d);
      }
    }
    for (const folder of [...folders].sort()) {
      const owners = mods.filter((m) =>
        (m.m[c.field] ?? []).some((g) =>
          expandBraces(g).some((alt) => {
            const a = alt.replace(/\/$/, '');
            return [a, model.rooted(a)].some(
              (x) => globRegex(x).test(folder) || folder.startsWith(`${x}/`),
            );
          }),
        ),
      );
      if (owners.length !== 1)
        add(
          'R14',
          folder,
          1,
          `${q(folder)} has ${owners.length === 0 ? 'no owner' : `two owners (${owners.map((o) => o.name).join(', ')})`}: add it to ${owners.length === 0 ? 'one' : 'only one'} module's ${q(c.field)}.`,
        );
    }
  }

  // --- tables: R17, R18, R20, R22 and the SQL rules
  const final = cfg.tables ? finalTables(model) : new Set();
  const owner = new Map();
  const listed = new Map();
  for (const m of mods)
    for (const t of m.m.tables ?? []) {
      listed.set(t, [...(listed.get(t) ?? []), m.name]);
      if (!owner.has(t)) owner.set(t, m.name);
    }
  for (const m of mods)
    for (const t of m.m.packageTables ?? []) if (!owner.has(t)) owner.set(t, m.name);
  if (cfg.tables) {
    for (const t of [...final].sort())
      if (!listed.has(t))
        add(
          'R17',
          model.configFile,
          1,
          `Table ${q(t)} has no owner: add it to the ${q('tables')} of the module whose repository writes it.`,
        );
    for (const [t, ms] of [...listed].sort())
      if (ms.length > 1)
        add(
          'R18',
          modules.get(ms[1]).file,
          1,
          `Table ${q(t)} is listed by ${q(ms[0])} and ${q(ms[1])} (or does not exist): keep it in one.`,
        );
      else if (!final.has(t))
        add(
          'R18',
          modules.get(ms[0]).file,
          1,
          `Table ${q(t)} is listed by ${q(ms[0])} but no migration creates it (or does not exist): keep it in one that does.`,
        );
  }
  for (const m of mods) {
    for (const t of m.m.replicates ?? []) {
      const o = owner.get(t);
      let why = null;
      if (o === m.name) why = "is the module's own table";
      else if (o === undefined) why = 'does not exist';
      else if (!(m.m.dependsOn ?? []).includes(o)) why = `is ${o}'s, and ${o} is not in dependsOn`;
      if (why) add('R20', m.file, 1, `${q(t)} cannot be replicated by ${q(m.name)}: it ${why}.`);
    }
    for (const t of Object.keys(m.m.reads ?? {})) {
      const o = owner.get(t);
      if (o === undefined)
        add(
          'R22',
          m.file,
          1,
          `${q(m.name)} reads ${q(t)}, which no module owns: remove it from ${q('reads')}.`,
        );
      else if (o === m.name)
        add(
          'R22',
          m.file,
          1,
          `${q(m.name)} lists its own table ${q(t)} in ${q('reads')}: remove it.`,
        );
      else if (!(m.m.dependsOn ?? []).includes(o))
        add(
          'R22',
          m.file,
          1,
          `${q(m.name)} reads ${q(t)} but does not depend on ${q(o)}: add ${q(o)} to ${q('dependsOn')} (if acyclic) or read through a port.`,
        );
    }
  }
  const dataLayer = cfg.tables?.dataLayer ? new RegExp(cfg.tables.dataLayer) : null;
  if (dataLayer) {
    const known = new Set([...owner.keys(), ...final]);
    const migrations = cfg.tables.migrations
      ? globMatcher(model.rooted(cfg.tables.migrations))
      : () => false;
    for (const f of src) {
      const c = cls(f);
      if (c.cls !== 'module' || !dataLayer.test(f) || migrations(f)) continue;
      const m = modules.get(c.module);
      let text;
      try {
        text = readFileSync(join(model.repo, f), 'utf8');
      } catch {
        continue;
      }
      const dyn = m.m.dynamicTables ?? {};
      const inner = innerPath(m, f) ?? '\0';
      const dynKey = Object.keys(dyn).find((k) => globMatcher(k)(inner));
      for (const hit of sqlTables(text, known)) {
        if (hit.dynamic) {
          if (!dynKey)
            add(
              'R24',
              f,
              hit.line,
              `${q(f)} names a table through a variable: list the file in ${q('dynamicTables')} with the tables it may name and why.`,
            );
          continue;
        }
        const o = owner.get(hit.table);
        if (o === undefined || o === m.name) continue;
        if (hit.write) {
          if (!(m.m.replicates ?? []).includes(hit.table))
            add(
              'R19',
              f,
              hit.line,
              `${q(m.name)} writes ${q(hit.table)}, owned by ${q(o)}. Call ${q(o)}'s write API from ${q(entryOf(o))}, passing your ${q('tx')} (a ${q('DbExecutor')}), so the write stays in your transaction.`,
            );
        } else if (
          !Object.hasOwn(m.m.reads ?? {}, hit.table) &&
          !(m.m.replicates ?? []).includes(hit.table)
        )
          add(
            'R21',
            f,
            hit.line,
            `${q(m.name)} reads ${q(hit.table)} (owner ${q(o)}). Prefer ${q(o)}'s API; if a join is right, add ${q(`"${hit.table}": "<why>"`)} to ${q('reads')}.`,
          );
      }
    }
  }
  for (const m of mods)
    for (const [k, v] of Object.entries(m.m.dynamicTables ?? {}))
      for (const t of v.tables) {
        const o = owner.get(t);
        const ok =
          o === m.name || Object.hasOwn(m.m.reads ?? {}, t) || (m.m.replicates ?? []).includes(t);
        if (!ok)
          add(
            'R24',
            m.file,
            1,
            `${q(k)} may name ${q(t)}, which ${q(m.name)} neither owns, reads nor replicates: add it to ${q('reads')} or ${q('replicates')}, or drop it from the list.`,
          );
      }

  // --- R28 ai conflict
  if (cfg.ai || mods.some((m) => (m.m.ai?.safe ?? []).length || (m.m.ai?.model ?? []).length))
    for (const f of aiLists(model).both)
      add('R28', f, 1, `${q(f)} cannot be both safe and model code: narrow one glob.`);

  findings.sort(
    (a, b) =>
      cmp(a.file, b.file) || a.line - b.line || Number(a.id.slice(1)) - Number(b.id.slice(1)),
  );
  const crossLate = mods.reduce((n, m) => n + Object.keys(m.m.lateDependsOn ?? {}).length, 0);
  return {
    findings,
    stats: {
      modules: mods.length,
      files: graph.files.length,
      edges: crossModule,
      late: crossLate,
      tables: { owned: [...final].filter((t) => listed.has(t)).length, total: final.size },
      graph: mg,
      owner,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The generated map

/** The names an entry file exports (for the map). */
export function exportedNames(source) {
  const code = tokenize(source).code;
  const names = new Set();
  for (const m of code.matchAll(
    /\bexport\s+(?:declare\s+)?(?:default\s+)?(?:async\s+)?(?:const|let|var|function\*?|class|interface|type|enum|abstract\s+class|namespace)\s+([\w$]+)/g,
  ))
    names.add(m[1]);
  for (const m of code.matchAll(/\bexport\s+(?:type\s+)?\{([^}]*)\}/g))
    for (const part of m[1].split(',')) {
      const p = part.trim().replace(/^type\s+/, '');
      if (p === '') continue;
      names.add(
        p
          .split(/\s+as\s+/)
          .pop()
          .trim(),
      );
    }
  if (/\bexport\s+default\b/.test(code)) names.add('default');
  if (/\bexport\s*\*/.test(code)) names.add('*');
  return [...names].sort();
}

/** The map as Markdown. Deterministic: sorted, no dates. */
export function renderMap(model, result, baseline) {
  const mods = [...model.modules.values()].sort((a, b) => cmp(a.name, b.name));
  const { graph: mg } = result.stats;
  const out = [];
  const list = (xs) => (xs && xs.length ? xs.map((x) => `\`${x}\``).join(', ') : 'none');
  out.push('# Modules', '');
  out.push(
    '> Generated by `glasswork-check-modules --write-map`. Never edit it by hand: change a `module.json` and regenerate.',
    '',
  );
  const bl = {};
  for (const files of Object.values(baseline))
    for (const [f, n] of Object.entries(files)) bl[f] = (bl[f] ?? 0) + n;
  const owner = (f) => classify(model, f).module;
  const perModule = {};
  for (const [f, n] of Object.entries(bl))
    perModule[owner(f) ?? '(unowned)'] = (perModule[owner(f) ?? '(unowned)'] ?? 0) + n;
  out.push('## Ranked graph', '');
  const rows = mods
    .map((m) => ({ m, r: mg.ranks.get(m.name) ?? -1 }))
    .sort((a, b) => a.r - b.r || cmp(a.m.name, b.m.name));
  out.push('| Rank | Module | dependsOn | lateDependsOn |', '|---|---|---|---|');
  for (const { m, r } of rows)
    out.push(
      `| ${r < 0 ? 'cycle' : r} | ${m.name} | ${(m.m.dependsOn ?? []).join(', ') || 'none'} | ${Object.keys(m.m.lateDependsOn ?? {}).join(', ') || 'none'} |`,
    );
  out.push('');
  const usedBy = (n) => mods.filter((x) => (x.m.dependsOn ?? []).includes(n)).map((x) => x.name);
  for (const m of mods) {
    const files = model.graph.files.filter((f) => classify(model, f).module === m.name);
    out.push(`## ${m.name}`, '', m.m.summary, '');
    out.push(`- Folder: \`${m.folder}\`${m.moved ? '' : ' (not moved yet)'}`);
    out.push(`- Specs: ${list(m.m.specs)}`);
    const entries = [];
    for (const [f, e] of model.entryFiles)
      if (e.mod === m && model.sourceSet.has(f)) {
        const names = exportedNames(readFileSync(join(model.repo, f), 'utf8'));
        entries.push(`\`${basename(f)}\` (${names.length}: ${names.join(', ') || 'nothing'})`);
      }
    out.push(`- Entries: ${entries.length ? entries.join('; ') : 'none yet'}`);
    out.push(`- dependsOn: ${list(m.m.dependsOn)}`);
    out.push(`- Used by: ${list(usedBy(m.name))}`);
    out.push(
      `- lateDependsOn: ${
        Object.entries(m.m.lateDependsOn ?? {})
          .map(([k, v]) => `\`${k}\` (${v})`)
          .join('; ') || 'none'
      }`,
    );
    out.push(`- Owned infra: ${list(m.m.infra)}`);
    out.push(`- AI safe: ${list(m.m.ai?.safe)}`);
    out.push(`- AI model: ${list(m.m.ai?.model)}`);
    out.push(`- Tables: ${list(m.m.tables)}`);
    out.push(
      `- Reads: ${
        Object.entries(m.m.reads ?? {})
          .map(([k, v]) => `\`${k}\` (${v})`)
          .join('; ') || 'none'
      }`,
    );
    out.push(`- Replicates: ${list(m.m.replicates)}`);
    out.push(
      `- Dynamic tables: ${
        Object.entries(m.m.dynamicTables ?? {})
          .map(([k, v]) => `\`${k}\`: ${v.tables.join(', ')} (${v.reason})`)
          .join('; ') || 'none'
      }`,
    );
    if ((m.m.packageTables ?? []).length) out.push(`- Package tables: ${list(m.m.packageTables)}`);
    out.push(`- Routes: ${list(m.m.routes)}`);
    out.push(`- Settings: ${list(m.m.settings)}`);
    out.push(`- UI: ${list(m.m.ui)}`);
    out.push(`- Lib: ${list(m.m.lib)}`);
    out.push(`- Files: ${files.length}`);
    out.push(`- Baseline: ${perModule[m.name] ?? 0}`, '');
  }
  const movedFile = join(model.repo, model.modulesDir, 'MOVED.json');
  out.push('## Moved from', '');
  if (existsSync(movedFile)) {
    let raw = {};
    try {
      raw = JSON.parse(readFileSync(movedFile, 'utf8'));
    } catch {
      raw = {};
    }
    const rows = Array.isArray(raw) ? raw.map((x) => [x.from, x.to]) : Object.entries(raw);
    rows.sort((a, b) => cmp(String(a[0]), String(b[0])));
    if (rows.length) {
      out.push('| Old path | New path |', '|---|---|');
      for (const [a, b] of rows) out.push(`| \`${a}\` | \`${b}\` |`);
    } else out.push('Nothing has moved yet.');
  } else out.push('Nothing has moved yet.');
  out.push('');
  return `${out.join('\n')}`;
}

// ---------------------------------------------------------------------------------------------
// Entry names

/** For module `name`: `{ file, names }[]`, the names files outside it import from each of its files. A name only
    ever imported as a type is prefixed `type `. */
export function entryNames(model, name) {
  const per = new Map();
  for (const e of model.graph.edges) {
    const ct = classify(model, e.to);
    if (ct.cls !== 'module' || ct.module !== name) continue;
    const cf = classify(model, e.from);
    if (cf.module === name && (cf.cls === 'module' || cf.cls === 'infra')) continue;
    if (cf.cls === 'tests' || cf.cls === 'testing' || cf.cls === 'ignore' || cf.cls === 'outside')
      continue;
    const rec = per.get(e.to) ?? new Map();
    per.set(e.to, rec);
    for (const n of e.names.length ? e.names : ['(side effect)']) {
      const was = rec.get(n);
      const asType = e.typeOnly || e.inlineTypeOnly;
      rec.set(n, was === undefined ? asType : was && asType);
    }
  }
  return [...per]
    .sort((a, b) => cmp(a[0], b[0]))
    .map(([file, rec]) => ({
      file,
      names: [...rec].sort((a, b) => cmp(a[0], b[0])).map(([n, t]) => (t ? `type ${n}` : n)),
    }));
}

// ---------------------------------------------------------------------------------------------
// The command line

/** Plain code-unit order: the same on every machine and locale (`localeCompare` is not). */
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const fmt = (n) => n.toLocaleString('en-US');

const flagValue = (argv, flag) => {
  const i = argv.indexOf(flag);
  return i === -1 ? undefined : argv[i + 1];
};

/** Runs the checker. Returns `{ code, out, err }` (lines), so tests can drive it and `main` can print it. */
export function run(argv, { cwd = process.cwd() } = {}) {
  const out = [];
  const err = [];
  const repo = resolve(cwd, flagValue(argv, '--root') ?? '.');
  const configPath = flagValue(argv, '--config');
  if (!configPath)
    return { code: 2, out, err: ['glasswork-check-modules: --config <file> is required'] };
  let model;
  try {
    model = loadConfig(configPath, { repoRoot: repo });
  } catch (e) {
    return { code: 2, out, err: [`glasswork-check-modules: ${e.message}`] };
  }
  const cfg = model.cfg;

  if (argv.includes('--ai-lists')) {
    const { both: _b, ...lists } = aiLists(model);
    out.push(JSON.stringify(lists, null, 2));
    return { code: 0, out, err };
  }
  if (argv.includes('--entry-names')) {
    const name = flagValue(argv, '--entry-names');
    if (!model.modules.has(name ?? ''))
      return { code: 2, out, err: [`glasswork-check-modules: no module "${name}"`] };
    for (const { file, names } of entryNames(model, name)) out.push(`${file}: ${names.join(', ')}`);
    return { code: 0, out, err };
  }
  const result = runRules(model);
  if (argv.includes('--touched')) {
    const ref = flagValue(argv, '--touched');
    let changed = [];
    try {
      changed = execFileSync(
        'git',
        ['diff', '--no-renames', '--name-only', '--end-of-options', ref, '--'],
        {
          cwd: repo,
          encoding: 'utf8',
        },
      )
        .split('\n')
        .filter(Boolean);
    } catch (e) {
      return {
        code: 2,
        out,
        err: [`glasswork-check-modules: git diff ${ref} failed (${e.message})`],
      };
    }
    const touched = new Set();
    for (const f of changed) {
      const c = classify(model, f);
      if (c.module) touched.add(c.module);
      else
        for (const m of model.modules.values())
          if (f.startsWith(`${m.folder}/`)) touched.add(m.name);
    }
    const dependents = new Set();
    const queue = [...touched];
    while (queue.length) {
      const n = queue.shift();
      for (const m of model.modules.values())
        if ((m.m.dependsOn ?? []).includes(n) && !touched.has(m.name) && !dependents.has(m.name)) {
          dependents.add(m.name);
          queue.push(m.name);
        }
    }
    out.push(
      JSON.stringify({ touched: [...touched].sort(), dependents: [...dependents].sort() }, null, 2),
    );
    return { code: 0, out, err };
  }
  const baselineFile = cfg.baseline;
  const baselineExists = existsSync(join(repo, baselineFile));
  const baseline = readBaseline(repo, baselineFile);
  const baselinable = result.findings.filter((f) => RULES[SLUG_TO_ID[f.rule]].baseline);
  const zero = result.findings.filter((f) => !RULES[SLUG_TO_ID[f.rule]].baseline);
  const { stats } = result;

  if (argv.includes('--json')) {
    const classes = {};
    for (const f of model.graph.files) classes[f] = classify(model, f).cls;
    out.push(
      JSON.stringify(
        {
          files: classes,
          modules: Object.fromEntries(
            [...model.modules.values()].map((m) => [
              m.name,
              { rank: stats.graph.ranks.get(m.name) ?? -1, folder: m.folder, moved: m.moved },
            ]),
          ),
          graph: stats.graph.edges.sort(
            (a, b) => cmp(a.from, b.from) || cmp(a.to, b.to) || Number(a.late) - Number(b.late),
          ),
          findings: result.findings.length,
        },
        null,
        2,
      ),
    );
    return { code: 0, out, err };
  }

  if (argv.includes('--init-baseline')) {
    if (baselineExists || baselineCommitted(repo, baselineRefs(repo), baselineFile))
      return {
        code: 1,
        out,
        err: [
          `${baselineFile} exists: it only shrinks (use --shrink). --init-baseline writes the first one.`,
        ],
      };
    const counts = {};
    for (const f of baselinable) {
      counts[f.rule] ??= {};
      counts[f.rule][f.file] = (counts[f.rule][f.file] ?? 0) + 1;
    }
    writeBaseline(repo, counts, baselineFile);
    out.push(
      `${baselineFile} written: ${baselinable.length} finding(s) listed. It only shrinks from here.`,
    );
    if (zero.length) {
      for (const f of zero) err.push(`${f.file}:${f.line} ${f.id} ${f.rule}: ${f.why}`);
      return { code: 1, out, err };
    }
    return { code: 0, out, err };
  }

  if (argv.includes('--shrink')) {
    writeBaseline(repo, shrunk(baselinable, baseline), baselineFile);
    const { fresh } = applyBaseline(baselinable, baseline);
    out.push(`${baselineFile} shrunk to what is left`);
    const bad = [...fresh, ...zero];
    if (bad.length) {
      for (const f of bad) err.push(`${f.file}:${f.line} ${f.id} ${f.rule}: ${f.why}`);
      err.push(
        `modules: ${bad.length} finding(s) are not in the baseline and never will be: fix them`,
      );
      return { code: 1, out, err };
    }
    return { code: 0, out, err };
  }

  // the map
  let mapProblem = null;
  if (cfg.map) {
    const text = renderMap(model, result, baseline);
    const mapPath = join(repo, cfg.map);
    if (argv.includes('--write-map')) {
      writeFileSync(mapPath, text);
      out.push(`${cfg.map} written`);
    } else if (!existsSync(mapPath) || readFileSync(mapPath, 'utf8') !== text)
      mapProblem = `${cfg.map} is stale: run glasswork-check-modules --config ${configPath} --write-map`;
  } else if (argv.includes('--write-map'))
    return { code: 2, out, err: ['glasswork-check-modules: the config has no "map" to write'] };

  const problems = [];
  const { fresh, stale } = applyBaseline(baselinable, baseline);
  const line = (f) => `${f.file}:${f.line} ${f.id} ${f.rule}: ${f.why}`;
  for (const f of fresh) problems.push(line(f));
  for (const f of zero) problems.push(line(f));
  for (const s of stale)
    problems.push(
      `${baselineFile}: ${s.rule} allows ${s.allowed} in ${s.file}, ${s.now} left. Good: run glasswork-check-modules --config ${configPath} --shrink to lock it in.`,
    );
  for (const g of grownSinceHead(repo, baseline, baselineRefs(repo), baselineFile))
    problems.push(
      `${baselineFile}: ${g.rule} in ${g.file} grew from ${g.was} to ${g.allowed}. The baseline only shrinks: fix the new break instead of listing it.`,
    );
  for (const rule of Object.keys(baseline)) {
    const id = SLUG_TO_ID[rule];
    if (id === undefined || !RULES[id].baseline)
      problems.push(
        `${baselineFile}: ${rule} cannot be listed in the baseline (${id ? `${id} must stay at zero` : 'not a rule of this check'}): fix the break.`,
      );
  }
  if (mapProblem) problems.push(mapProblem);

  const listedNow = Object.values(baseline).reduce(
    (n, files) => n + Object.values(files).reduce((a, b) => a + b, 0),
    0,
  );
  const summary = `modules: ${stats.modules} · files ${fmt(stats.files)} · cross-module edges ${fmt(stats.edges)} · late ports ${stats.late} · fresh ${fresh.length + zero.length} · baseline ${fmt(listedNow)} → ${fmt(baselinable.length)} · tables ${stats.tables.owned}/${stats.tables.total} owned`;
  out.push(summary);
  if (problems.length) {
    err.push(...problems, `modules: ${problems.length} problem(s)`);
    return { code: 1, out, err };
  }
  return { code: 0, out, err };
}

function main() {
  const { code, out, err } = run(process.argv.slice(2));
  if (out.length) console.log(out.join('\n'));
  if (err.length) console.error(err.join('\n'));
  process.exit(code);
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url)
  main();

export { scanFile };

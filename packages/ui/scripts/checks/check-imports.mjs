#!/usr/bin/env node
// check-imports — imports go one way. Fails when a file imports, directly or through others, a file
// that imports it, or when an import goes up through the layers a repo names.
//
//   glassyard-check-imports [--root <dir>]     (default: the current folder)
//
// oxlint's import/no-cycle sees neither a loop closed by `import('./x')` nor a lower folder reaching
// into a higher one; this counts both. `import type` is erased at run time and doesn't count;
// `import { type X }` still loads its file (verbatimModuleSyntax), so it does.
//
// The layers are in an import-layers.json, at the root or in an app's own folder, lowest first:
//
//   { "src/core": [["utils", "config"], ["hooks", "api"], ["ui"]] }
//
// Then nothing in src/core/utils may import src/core/hooks. Names in one layer are peers. A name is a
// folder, or a file without its extension; one that matches nothing fails, and so does a folder in
// no layer. Tests are held to loops but not to layers: a test may build the app around its subject.
// my-toolkit's harness/bin/import-loops reads the same file, and adds Python.
import { readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFiles, resolveImport, scanFile } from './import-graph.mjs';

export const LAYERS = 'import-layers.json';
const CODE = /(?<!\.d)\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const TEST = /\.(test|spec)\.\w+$|(^|\/)(tests?|e2e)\//;

/** Every import that loads a file at run time: `{ from, to, line }[]`. `~/` is the app's own src/. */
export function runtimeImports(root, files) {
  const code = new Set(files.filter((f) => CODE.test(f)));
  const apps = new Set(files.filter((f) => basename(f) === 'package.json').map(dirname));
  const appOf = (file) => {
    let dir = dirname(file);
    while (dir !== '.' && !apps.has(dir)) dir = dirname(dir);
    return dir;
  };
  const out = [];
  for (const from of code) {
    const aliases = { '~/': `${appOf(from)}/src/` };
    for (const e of scanFile(readFileSync(join(root, from), 'utf8')).edges) {
      if (e.typeOnly) continue;
      const to = resolveImport(root, from, e.spec, aliases).file;
      if (to && to !== from && code.has(to)) out.push({ from, to, line: e.line });
    }
  }
  return out;
}

/** The groups of files that can each reach the others (Tarjan's, without recursion). */
export function loops(edges) {
  const next = new Map();
  for (const { from, to } of edges) next.set(from, [...(next.get(from) ?? []), to]);
  const index = new Map();
  const low = new Map();
  const stack = [];
  const out = [];
  const open = (file) => {
    index.set(file, index.size);
    low.set(file, index.get(file));
    stack.push(file);
    return { file, rest: [...(next.get(file) ?? [])] };
  };
  const lower = (file, n) => low.set(file, Math.min(low.get(file), n));
  for (const start of next.keys()) {
    if (index.has(start)) continue;
    const work = [open(start)];
    while (work.length > 0) {
      const { file, rest } = work.at(-1);
      const to = rest.pop();
      if (to !== undefined) {
        if (!index.has(to)) work.push(open(to));
        else if (stack.includes(to)) lower(file, index.get(to));
        continue;
      }
      work.pop();
      if (work.length > 0) lower(work.at(-1).file, low.get(file));
      if (low.get(file) !== index.get(file)) continue;
      const group = stack.splice(stack.indexOf(file));
      if (group.length > 1) out.push(group.sort());
    }
  }
  return out;
}

/** Imports up through the named layers, and mistakes in the naming. */
export function climbs(layers, files, edges, at = '') {
  const out = [];
  for (const [folder, order] of Object.entries(layers)) {
    const top = at + folder;
    const rank = new Map(order.flatMap((names, i) => names.map((n) => [n, i])));
    if (rank.size < order.flat().length) out.push(`${at}${LAYERS}: ${top} names something twice`);
    const nameOf = (file) =>
      file.startsWith(`${top}/`) && !TEST.test(file.slice(top.length))
        ? file
            .slice(top.length + 1)
            .split('/')[0]
            .replace(/\.\w+$/, '')
        : undefined;
    const seen = new Set(files.filter((f) => CODE.test(f)).map(nameOf));
    seen.delete(undefined);
    for (const n of rank.keys())
      if (!seen.has(n)) out.push(`${at}${LAYERS}: ${top}/${n} matches nothing`);
    for (const n of seen) if (!rank.has(n)) out.push(`${at}${LAYERS}: ${top}/${n} is in no layer`);
    for (const { from, to, line } of edges)
      if (rank.get(nameOf(from)) < rank.get(nameOf(to)))
        out.push(`up: ${from}:${line} imports ${to}`);
  }
  return out;
}

export function checkImports(root) {
  const files = listFiles(root);
  if (!files.some((f) => CODE.test(f))) return { problems: [`no code in ${root}`], imports: 0 };
  const edges = runtimeImports(root, files);
  const problems = files
    .filter((f) => basename(f) === LAYERS)
    .flatMap((f) =>
      climbs(
        JSON.parse(readFileSync(join(root, f), 'utf8')),
        files,
        edges,
        f.slice(0, -LAYERS.length),
      ),
    );
  for (const group of loops(edges)) {
    problems.push(`loop of ${group.length} files:`);
    for (const { from, to, line } of edges)
      if (group.includes(from) && group.includes(to))
        problems.push(`  ${from}:${line} imports ${to}`);
  }
  return { problems, imports: edges.length };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--root');
  const { problems, imports } = checkImports(resolve(at === -1 ? '.' : process.argv[at + 1]));
  if (problems.length > 0) {
    console.error(`check-imports: imports must go one way\n${problems.join('\n')}`);
    process.exit(1);
  }
  console.log(`check-imports: ok (${imports} imports, none circular or upward)`);
}

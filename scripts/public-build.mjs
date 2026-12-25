#!/usr/bin/env node
// public-build — the packages as strangers install them from npm: compiled JavaScript, type
// declarations and ready-made CSS.
//
//   node scripts/public-build.mjs [--out <dir>]    # default dist/ (ignored by git)
//
// Our own apps install releases/ (kit-release.mjs): TypeScript source, compiled by the app. A
// stranger's app must not need our compiler settings, so this build gives each package a dist/:
//
//   colors   dist/*.js + .d.ts, css/
//   server   dist/*.js + .d.ts, the glassyard-*-proof bins
//   ui       dist/*.js + .d.ts (one file per module, so unused parts drop out of a bundle),
//            dist/styles.css (complete, no Tailwind needed) and css/ (for an app on Tailwind v4)
//   glassyard  the three in one install: a file per entry that passes on what the package exports
//
// It changes nothing in packages/ and publishes nothing: docs/PUBLISHING.md has the steps.
// `scripts/public-check.mjs` installs the result into a fresh app and proves it works there.
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PRIVATE, requireNotes } from './release-notes.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SCOPE = '@glassyard';
/** Build order: ui is compiled against the built colors. */
export const NAMES = ['colors', 'server', 'ui'];
/** The package that brings in the others. It has no scope, no source and no version of its own. */
export const ALL = 'glassyard';
/** A package's name on npm, from its folder in dist/. */
export const npmName = (name) => (name === ALL ? ALL : `${SCOPE}/${name}`);
export const packed = (name, version) =>
  `${name === ALL ? ALL : `${SCOPE.slice(1)}-${name}`}-${version}.tgz`;
const REPO = 'https://github.com/George-595/glassyard';

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const files = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)));

/** What must never reach a stranger's install: private names, and links that work only in this repo. */
export const leaks = (text) =>
  text.split('\n').filter((line) => PRIVATE.test(line) || /\]\(\.\.?\//.test(line));

const ASSET = /^import (\w+) from '(\.[^']+)\?no-inline';$/gm;
const SPECIFIER =
  /(\bfrom\s*|\bimport\s*\(\s*|^import\s*|\bnew URL\(\s*)(['"])(\.{1,2}(?:\/[^'"]*)?)\2/gm;

/** A relative specifier as Node needs it: with its file name and `.js`. */
export function resolveSpecifier(spec, exists) {
  if (/\.(wav|css|json|js)$/.test(spec)) return spec;
  const bare = spec.replace(/\.tsx?$/, '');
  for (const candidate of [`${bare}.js`, `${bare.replace(/\/$/, '')}/index.js`])
    if (exists(candidate)) return candidate.startsWith('.') ? candidate : `./${candidate}`;
  return null;
}

/** One emitted file, made to run anywhere: no bundler-only imports, no extensionless ones. */
export function finish(text, exists) {
  const missing = [];
  const out = text
    // Vite's `?no-inline` is the only spelling Vite keeps as a file; this one every bundler and Node know
    .replace(ASSET, "const $1 = new URL('$2', import.meta.url).href;")
    .replace(SPECIFIER, (all, lead, quote, spec) => {
      const to = resolveSpecifier(spec, exists);
      if (to === null) missing.push(spec);
      return to === null ? all : `${lead}${quote}${to}${quote}`;
    });
  return { text: out, missing };
}

/** The manifest npm publishes, written from the package's own. */
export function publicManifest(pkg, name) {
  const entry = (src) => {
    const base = src.replace(/^\.\/src\//, './dist/').replace(/\.ts$/, '');
    return { types: `${base}.d.ts`, default: `${base}.js` };
  };
  const exports = {};
  for (const [key, value] of Object.entries(pkg.exports))
    if (typeof value === 'string' && /^\.\/src\/.+\.ts$/.test(value)) exports[key] = entry(value);
    else if (name === 'colors') exports[key] = value;
  if (name === 'ui') {
    // a React Server Components build (Next.js) picks the entry that marks the components as browser code
    exports['.'] = {
      types: './dist/index.d.ts',
      'react-server': './dist/react-server.js',
      default: './dist/index.js',
    };
    exports['./styles.css'] = './dist/styles.css';
    exports['./tailwind.css'] = './css/index.css';
    exports['./tokens.css'] = './css/tokens.css';
  }
  exports['./package.json'] = './package.json';
  const out = {
    name: `${SCOPE}/${name}`,
    version: pkg.version,
    description: pkg.description,
    keywords: pkg.keywords,
    license: pkg.license,
    author: 'George Allan (https://github.com/George-595)',
    homepage: `${REPO}#readme`,
    repository: { type: 'git', url: `git+${REPO}.git`, directory: `packages/${name}` },
    bugs: `${REPO}/issues`,
    type: 'module',
    sideEffects: pkg.sideEffects,
    exports,
    publishConfig: { access: 'public' },
  };
  // the ui package's bins check this repo's own house rules, so they stay with releases/
  if (name === 'server' && pkg.bin)
    out.bin = Object.fromEntries(
      Object.entries(pkg.bin).map(([k, v]) => [k, v.replace(/^\.\//, '')]),
    );
  if (name === 'server') out.engines = { node: '>=24' };
  if (pkg.dependencies)
    out.dependencies = Object.fromEntries(
      Object.entries(pkg.dependencies).map(([dep, version]) => {
        // our own packages move together and a beta may change in any release, so both stay exact;
        // the rest share the app's copy
        const exact = dep.startsWith(`${SCOPE}/`) || version.includes('-');
        return [dep, exact ? version : `^${version}`];
      }),
    );
  // nothing in the kit imports it any more; our own apps still find it through the release
  delete out.dependencies?.motion;
  if (PEERS[name]) Object.assign(out, PEERS[name]);
  return out;
}

const PEERS = {
  // useEffectEvent, which the kit calls, arrived in React 19.2
  ui: { peerDependencies: { react: '^19.2.0', 'react-dom': '^19.2.0' } },
  // each is imported only when the app picks that driver, or runs Vite inside the server in development
  server: {
    peerDependencies: { mysql2: '^3.0.0', pg: '^8.0.0', vite: '>=7' },
    peerDependenciesMeta: {
      mysql2: { optional: true },
      pg: { optional: true },
      vite: { optional: true },
    },
  },
};

function tsc(stage, name, extra, outDir) {
  const base = readJson(join(ROOT, 'packages', name, 'tsconfig.json')).compilerOptions;
  const config = {
    compilerOptions: {
      ...base,
      noEmit: false,
      allowImportingTsExtensions: false,
      rewriteRelativeImportExtensions: true,
      rootDir: 'src',
      outDir,
      ...extra,
    },
    include: ['src'],
  };
  const file = join(stage, `tsconfig.${extra.emitDeclarationOnly ? 'types' : 'js'}.json`);
  writeFileSync(file, JSON.stringify(config));
  execFileSync(process.execPath, [join(ROOT, 'node_modules/typescript/bin/tsc'), '-p', file], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  rmSync(file);
}

/** Every package the built code names must be in the manifest, or a stranger's install breaks. */
export function undeclared(text, manifest) {
  const known = { ...manifest.dependencies, ...manifest.peerDependencies, [manifest.name]: '' };
  const found = new Set();
  for (const [, spec] of text.matchAll(
    /(?:\bfrom\s*|\bimport\s*\(\s*|^import\s*)['"]([^.'"][^'"]*)['"]/gm,
  )) {
    const pkg = spec
      .split('/')
      .slice(0, spec.startsWith('@') ? 2 : 1)
      .join('/');
    if (!spec.startsWith('node:') && !(pkg in known)) found.add(pkg);
  }
  return [...found];
}

/** What a type file may name: an optional package is not there for most people, and a type that
    needs it breaks their type check. */
export function typesManifest(manifest) {
  const optional = manifest.peerDependenciesMeta ?? {};
  const needed = Object.entries(manifest.peerDependencies ?? {}).filter(
    ([name]) => !optional[name]?.optional,
  );
  return { ...manifest, peerDependencies: Object.fromEntries(needed) };
}

function checkImports(dir, manifest) {
  for (const rel of files(join(dir, 'dist')).filter((f) => /\.(js|d\.ts)$/.test(f))) {
    const allowed = rel.endsWith('.d.ts') ? typesManifest(manifest) : manifest;
    const code = readFileSync(join(dir, 'dist', rel), 'utf8').replace(/^\s*\/\*[\s\S]*?\*\//gm, '');
    const lost = undeclared(code, allowed);
    if (lost.length)
      throw new Error(
        `${manifest.name}/dist/${rel} imports ${lost.join(', ')}, not in package.json`,
      );
  }
}

function checkLeaks(dir) {
  for (const rel of files(dir).filter((f) => /\.(js|ts|css|md|mjs|json)$/.test(f))) {
    const found = leaks(readFileSync(join(dir, rel), 'utf8'));
    if (found.length) throw new Error(`${relative(ROOT, join(dir, rel))} says: ${found[0].trim()}`);
  }
}

async function styles(dir) {
  const { compile } = await import('@tailwindcss/node');
  const { Scanner } = await import('@tailwindcss/oxide');
  const entry = join(dir, 'css/index.css');
  const compiler = await compile(readFileSync(entry, 'utf8'), {
    base: dirname(entry),
    onDependency: () => {},
  });
  const css = compiler.build(new Scanner({ sources: compiler.sources }).scan());
  writeFileSync(join(dir, 'dist/styles.css'), css);
}

/** Modules with no React in them, so a server component can call what they export. */
const SERVER_SAFE = ['./theme/themeCookie.js', './lib/cn.js'];

/** What a React Server Components build reads: every component from one 'use client' file (`export *` is not
    allowed across that boundary, so it names them), and the plain functions as they are. Only the
    react-server condition points here: a per-file 'use client' would print a warning per file in Vite. */
async function serverComponentsEntry(dir) {
  const load = async (rel) => Object.keys(await import(pathToFileURL(join(dir, 'dist', rel))));
  const all = (await load('index.js')).sort();
  const plain = new Map();
  for (const rel of SERVER_SAFE)
    plain.set(
      rel,
      (await load(rel)).filter((name) => all.includes(name)),
    );
  const client = all.filter((name) => ![...plain.values()].flat().includes(name));
  const list = (names) => `{\n  ${names.join(',\n  ')},\n}`;
  writeFileSync(
    join(dir, 'dist/client.js'),
    `'use client';\nexport ${list(client)} from './index.js';\n`,
  );
  writeFileSync(
    join(dir, 'dist/react-server.js'),
    [[`./client.js`, client], ...plain]
      .map(([from, names]) => `export ${list(names)} from '${from}';\n`)
      .join(''),
  );
}

/** `glassyard`: every entry of the three under one name (`glassyard/ui`, `glassyard/server/db`). Each is a
    file of its own, so a page that imports the ui never reaches the server. */
export function allInOne(manifests) {
  const files = {};
  const copied = {};
  const exports = {};
  for (const [name, pkg] of Object.entries(manifests))
    for (const [key, value] of Object.entries(pkg.exports)) {
      if (key === './package.json') continue;
      const entry = `${name}${key.slice(1)}`;
      const from = `${pkg.name}${key.slice(1)}`;
      if (typeof value !== 'string') {
        files[`dist/${entry}.js`] = files[`dist/${entry}.d.ts`] = `export * from '${from}';\n`;
        exports[`./${entry}`] = { types: `./dist/${entry}.d.ts`, default: `./dist/${entry}.js` };
      } else if (entry.endsWith('.css')) {
        files[`dist/${entry}`] = `@import '${from}';\n`;
        exports[`./${entry}`] = `./dist/${entry}`;
      } else {
        copied[`dist/${entry}`] = [name, value]; // a picture cannot pass another one on
        exports[`./${entry}`] = `./dist/${entry}`;
      }
    }
  // the first thing many people try; Node's own error would not say what to write instead
  files['dist/index.js'] =
    "throw new Error(\"Import one part of glassyard, such as 'glassyard/ui' or 'glassyard/server/actions'.\");\n";
  files['dist/index.d.ts'] =
    "/** Import one part instead, such as 'glassyard/ui' or 'glassyard/server/actions'. */\nexport {};\n";
  const { ui, server } = manifests;
  const manifest = {
    ...ui,
    name: ALL,
    description:
      'Glassyard in one install: accessible React components in two skins, and a typed server whose actions are your REST API, OpenAPI document and MCP tools at once.',
    keywords: [...new Set([...ui.keywords, ...server.keywords])],
    repository: { ...ui.repository, directory: 'packages/glassyard' },
    sideEffects: ['**/*.css', './dist/index.js'],
    exports: {
      '.': { types: './dist/index.d.ts', default: './dist/index.js' },
      ...exports,
      './package.json': './package.json',
    },
    engines: server.engines,
    dependencies: Object.fromEntries(
      Object.values(manifests).map((pkg) => [pkg.name, pkg.version]),
    ),
    peerDependencies: { ...ui.peerDependencies, ...server.peerDependencies },
    peerDependenciesMeta: server.peerDependenciesMeta,
  };
  return { files, copied, manifest };
}

function buildAll(out) {
  const dir = join(out, ALL);
  const {
    files: written,
    copied,
    manifest,
  } = allInOne(
    Object.fromEntries(NAMES.map((name) => [name, readJson(join(out, name, 'package.json'))])),
  );
  for (const [rel, text] of Object.entries(written)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  for (const [rel, [name, file]] of Object.entries(copied))
    copyFileSync(join(out, name, file), join(dir, rel));
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  copyFileSync(join(ROOT, 'LICENSE.md'), join(dir, 'LICENSE.md'));
  copyFileSync(join(ROOT, 'packages', ALL, 'README.npm.md'), join(dir, 'README.md'));
  checkImports(dir, manifest);
  checkLeaks(dir);
  symlinkSync(dir, join(out, 'node_modules', ALL));
}

export async function build(out = join(ROOT, 'dist')) {
  rmSync(out, { recursive: true, force: true });
  const modules = join(out, 'node_modules', SCOPE);
  mkdirSync(modules, { recursive: true });
  for (const name of NAMES) {
    const from = join(ROOT, 'packages', name);
    const dir = join(out, name);
    cpSync(join(from, 'src'), join(dir, 'src'), {
      recursive: true,
      filter: (f) => !/\.test\.tsx?$/.test(f),
    });
    tsc(dir, name, { declaration: false, removeComments: true }, 'dist');
    tsc(dir, name, { declaration: true, emitDeclarationOnly: true }, 'dist');
    const dist = join(dir, 'dist');
    for (const rel of files(dist)) {
      const at = join(dist, rel);
      // a declaration names its .js file too: both are emitted side by side
      const done = finish(readFileSync(at, 'utf8'), (spec) => existsSync(join(dirname(at), spec)));
      if (done.missing.length)
        throw new Error(`${name}/dist/${rel}: cannot resolve ${done.missing.join(', ')}`);
      writeFileSync(at, done.text);
    }
    if (existsSync(join(from, 'css')))
      cpSync(join(from, 'css'), join(dir, 'css'), { recursive: true });
    if (name === 'ui') {
      cpSync(join(from, 'src/sound/assets'), join(dist, 'sound/assets'), { recursive: true });
      mkdirSync(join(dir, 'css'), { recursive: true });
      for (const rel of files(join(from, 'src/styles')))
        writeFileSync(
          join(dir, 'css', rel),
          readFileSync(join(from, 'src/styles', rel), 'utf8').replace(
            '@source "../";',
            '@source "../dist";',
          ),
        );
    }
    if (name === 'server')
      for (const rel of files(join(from, 'scripts')).filter((f) => /-proof\.mjs$/.test(f))) {
        mkdirSync(join(dir, 'scripts'), { recursive: true });
        copyFileSync(join(from, 'scripts', rel), join(dir, 'scripts', rel));
      }
    rmSync(join(dir, 'src'), { recursive: true });
    const manifest = publicManifest(readJson(join(from, 'package.json')), name);
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    copyFileSync(join(ROOT, 'LICENSE.md'), join(dir, 'LICENSE.md'));
    // README.md is written for people working in this repo; README.npm.md is the page on npm
    copyFileSync(join(from, 'README.npm.md'), join(dir, 'README.md'));
    if (existsSync(join(from, 'THIRD_PARTY_NOTICES.md')))
      copyFileSync(join(from, 'THIRD_PARTY_NOTICES.md'), join(dir, 'THIRD_PARTY_NOTICES.md'));
    checkImports(dir, manifest);
    checkLeaks(dir);
    symlinkSync(dir, join(modules, name));
    if (name === 'ui') {
      await styles(dir);
      await serverComponentsEntry(dir);
    }
  }
  buildAll(out);
  return out;
}

/** The files npm publishes, beside the folders they were made from. */
export function pack(out) {
  for (const name of [...NAMES, ALL])
    execFileSync('npm', ['pack', '--silent', '--pack-destination', out], {
      cwd: join(out, name),
      stdio: ['ignore', 'ignore', 'inherit'],
    });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  requireNotes(); // a version nobody can read about is not ready to publish
  const at = process.argv.indexOf('--out');
  const out = await build(at > 0 ? resolve(process.argv[at + 1]) : undefined);
  pack(out);
  console.log(
    `built ${[...NAMES, ALL].map(npmName).join(', ')} in ${relative(process.cwd(), out)}/`,
  );
}

#!/usr/bin/env node
// kit-release — publishes @apps/ui, @apps/colors and @apps/server as versioned packages that any
// app installs with npm, so an app takes the kit by pinning a version, not by copying files. The
// three share one version (docs/SERVER-PACKAGE.md, section 1).
//
//   node scripts/kit-release.mjs          # pack the current version into releases/
//   node scripts/kit-release.mjs --check  # prove releases/ holds the current version, unchanged
//
// How it works: each package is staged with only what an app imports and ships (src/, css/, the
// checks every app runs (scripts/checks/, since 1.0.58), its
// manifest, README, notices, LICENSE.md, NOTICE), its manifest is made installable (no "private",
// no scripts, no devDependencies, @apps/colors pointed at its own release), and `npm pack` writes
// releases/apps-<name>-<version>.tgz. That file is committed and merged; an app then depends on
//
//   https://raw.githubusercontent.com/George-595/glasswork-ui/main/releases/apps-ui-<version>.tgz
//
// and its lockfile records the tarball's sha512, so the bytes it installs can never change under
// it. Nothing runs in CI and no registry account is needed: it is done from a session, then
// merged. A released file is never overwritten: to ship a change, raise "version" in both
// packages' package.json (they move together) and run this again.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RELEASES = join(ROOT, 'releases');
export const RAW = 'https://raw.githubusercontent.com/George-595/glasswork-ui/main/releases';
const PACKAGES = { colors: 'packages/colors', ui: 'packages/ui', server: 'packages/server' };
/** Packages whose every entry also ships as plain JS in node/, for Node to run from node_modules. */
const NODE_BUILT = new Set(['colors', 'server']);
/** Files under src/ that never ship: tests and their helpers stay in the repo. */
const TEST_ONLY = /\.test\.tsx?$/;
export const RUNTIME = [
  /^src\//,
  /^scripts\/checks\/(?!.*\.test\.mjs$)/,
  /^scripts\/[a-z-]+-proof\.mjs$/, // the server package's `glasswork-*-proof` bins (their tests stay)
  /^css\//,
  /^package\.json$/,
  /^README\.md$/,
  /^THIRD_PARTY_NOTICES\.md$/,
];
const SKIP = new Set(['node_modules', 'dist', '.turbo', '.vite', 'coverage']);

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
export const tarball = (name, version) => `apps-${name}-${version}.tgz`;
export const url = (name, version) => `${RAW}/${tarball(name, version)}`;

function walk(dir, out = [], rel = '') {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const abs = join(dir, name);
    const r = rel ? `${rel}/${name}` : name;
    if (statSync(abs).isDirectory()) walk(abs, out, r);
    else out.push(r);
  }
  return out;
}

/** The manifest an app installs: installable, no scripts, the colors dependency on its release. */
export function releaseManifest(pkg, version) {
  const out = { ...pkg, version };
  delete out.private;
  delete out.scripts;
  delete out.devDependencies;
  out.license = 'SEE LICENSE IN LICENSE.md';
  out.repository = { type: 'git', url: 'git+https://github.com/George-595/glasswork-ui.git' };
  if (out.dependencies?.['@apps/colors'])
    out.dependencies = { ...out.dependencies, '@apps/colors': url('colors', version) };
  return out;
}

/* @apps/colors is also imported by app servers (mail templates, share pages), which run on Node's
   own type stripping, and Node refuses to strip types inside node_modules. So the release carries
   a plain-JS copy of src/ in node/ for Node, while bundlers and TypeScript keep reading src/. */
/** `./src/x.ts` as an export with a Node condition: `{ types, node: ./node/x.js, default }`. */
export function nodeEntry(src) {
  return {
    types: src,
    node: src.replace(/^\.\/src\//, './node/').replace(/\.ts$/, '.js'),
    default: src,
  };
}

/** Every export of a manifest that points at a .ts file under src/, given its Node condition. */
export function nodeExports(exports) {
  const out = {};
  for (const [key, value] of Object.entries(exports ?? {})) {
    out[key] =
      typeof value === 'string' && /^\.\/src\/.+\.ts$/.test(value) ? nodeEntry(value) : value;
  }
  return out;
}

function nodeBuild(dir) {
  for (const rel of walk(join(dir, 'src')).filter((f) => f.endsWith('.ts'))) {
    const js = stripTypeScriptTypes(readFileSync(join(dir, 'src', rel), 'utf8'), {
      mode: 'strip',
    }).replace(/(from\s+['"]\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1.js$2');
    const out = join(dir, 'node', rel.replace(/\.ts$/, '.js'));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, js);
  }
}

function stage(name, version) {
  const src = join(ROOT, PACKAGES[name]);
  const dir = mkdtempSync(join(tmpdir(), `glasswork-${name}-`));
  const ships = (f) =>
    RUNTIME.some((re) => re.test(f)) && !(name === 'server' && TEST_ONLY.test(f));
  for (const rel of walk(src).filter(ships)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    copyFileSync(join(src, rel), join(dir, rel));
  }
  for (const f of ['LICENSE.md', 'NOTICE']) copyFileSync(join(ROOT, f), join(dir, f));
  const manifest = releaseManifest(readJson(join(src, 'package.json')), version);
  if (NODE_BUILT.has(name)) {
    nodeBuild(dir);
    manifest.exports = nodeExports(manifest.exports);
  }
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return dir;
}

function pack(name, version, dest) {
  const dir = stage(name, version);
  try {
    execFileSync('npm', ['pack', '--silent', '--pack-destination', dest], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return join(dest, tarball(name, version));
}

/** Unpacks a server tarball as `node_modules/@apps/server` and imports every entry with plain Node
    (no type stripping: Node refuses it under node_modules anyway). Returns what failed. */
function importsUnderNode(file) {
  const dir = mkdtempSync(join(tmpdir(), 'glasswork-node-'));
  try {
    const at = join(dir, 'node_modules', '@apps', 'server');
    mkdirSync(at, { recursive: true });
    execFileSync('tar', ['-xzf', file, '-C', at, '--strip-components=1']);
    const pkg = readJson(join(at, 'package.json'));
    const failed = [];
    for (const key of Object.keys(pkg.exports ?? {})) {
      const spec = `@apps/server${key.slice(1)}`;
      try {
        execFileSync(
          process.execPath,
          [
            '--no-experimental-strip-types',
            '--input-type=module',
            '-e',
            `await import(${JSON.stringify(spec)});`,
          ],
          {
            cwd: dir,
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
      } catch (err) {
        failed.push(
          `${spec}: ${String(err.stderr ?? err.message)
            .trim()
            .split('\n')
            .slice(0, 3)
            .join(' ')}`,
        );
      }
    }
    // every bin the server package ships runs `--help` from the unpacked tarball, as an app would run it
    for (const bin of Object.values(pkg.bin ?? {})) {
      const script = String(bin).replace(/^\.\/scripts\//, '');
      try {
        execFileSync(process.execPath, [join(at, 'scripts', script), '--help'], {
          cwd: dir,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        failed.push(
          `scripts/${script} --help: ${String(err.stderr ?? err.message)
            .trim()
            .split('\n')
            .slice(0, 3)
            .join(' ')}`,
        );
      }
    }
    return failed;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Unpacks the ui tarball and imports the module checker's entries with plain Node (no type stripping), the
    way an app runs them from node_modules, then runs its bin with no arguments (it must say what is missing).
    Returns what failed. */
function uiChecksUnderNode(file) {
  const dir = mkdtempSync(join(tmpdir(), 'glasswork-ui-'));
  try {
    const at = join(dir, 'node_modules', '@apps', 'ui');
    mkdirSync(at, { recursive: true });
    execFileSync('tar', ['-xzf', file, '-C', at, '--strip-components=1']);
    const failed = [];
    for (const spec of ['import-graph', 'rule-guard', 'check-modules', 'types']) {
      try {
        execFileSync(
          process.execPath,
          [
            '--no-experimental-strip-types',
            '--input-type=module',
            '-e',
            `await import(${JSON.stringify(`@apps/ui/checks/${spec}`)});`,
          ],
          { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] },
        );
      } catch (err) {
        failed.push(
          `@apps/ui/checks/${spec}: ${String(err.stderr ?? err.message)
            .trim()
            .split('\n')
            .slice(0, 3)
            .join(' ')}`,
        );
      }
    }
    try {
      execFileSync(process.execPath, [join(at, 'scripts/checks/check-modules.mjs')], {
        cwd: dir,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      failed.push('check-modules.mjs with no --config exited 0');
    } catch (err) {
      if (err.status !== 2) failed.push(`check-modules.mjs with no --config exited ${err.status}`);
    }
    for (const rel of ['module-manifest.schema.json', 'types.d.mts'])
      if (!existsSync(join(at, 'scripts/checks', rel)))
        failed.push(`scripts/checks/${rel} is not in the tarball`);
    return failed;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A digest of what a tarball holds (paths and bytes), so a different gzip never counts as a change. */
function contents(file) {
  const dir = mkdtempSync(join(tmpdir(), 'glasswork-x-'));
  try {
    execFileSync('tar', ['-xzf', file, '-C', dir]);
    const h = createHash('sha256');
    for (const rel of walk(dir).sort()) h.update(`${rel}\0`).update(readFileSync(join(dir, rel)));
    return h.digest('hex');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const integrity = (file) =>
  `sha512-${createHash('sha512').update(readFileSync(file)).digest('base64')}`;

function main() {
  const check = process.argv.includes('--check');
  const versions = Object.values(PACKAGES).map(
    (p) => readJson(join(ROOT, p, 'package.json')).version,
  );
  if (new Set(versions).size !== 1) {
    console.error(
      `@apps/ui, @apps/colors and @apps/server must share one version (have ${versions.join(', ')}).`,
    );
    process.exit(1);
  }
  const [version] = versions;
  mkdirSync(RELEASES, { recursive: true });
  const problems = [];
  for (const name of Object.keys(PACKAGES)) {
    const file = join(RELEASES, tarball(name, version));
    if (check) {
      if (!existsSync(file)) {
        problems.push(`${tarball(name, version)} is missing: run node scripts/kit-release.mjs`);
        continue;
      }
      const tmp = mkdtempSync(join(tmpdir(), 'glasswork-check-'));
      try {
        const fresh = pack(name, version, tmp);
        if (contents(fresh) !== contents(file))
          problems.push(
            `${tarball(name, version)} no longer matches packages/${name}: a released version never changes, so raise "version" in every package and run node scripts/kit-release.mjs`,
          );
        if (name === 'server')
          for (const f of importsUnderNode(file)) problems.push(`${tarball(name, version)}: ${f}`);
        if (name === 'ui')
          for (const f of uiChecksUnderNode(file)) problems.push(`${tarball(name, version)}: ${f}`);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
      continue;
    }
    if (existsSync(file)) {
      console.log(
        `${tarball(name, version)} already released; raise the version to ship a change.`,
      );
      continue;
    }
    pack(name, version, RELEASES);
    console.log(`released ${tarball(name, version)}  ${integrity(file)}`);
  }
  if (problems.length) {
    console.error(`Kit release check FAILED:\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  if (check) console.log(`Kit release check passed: releases/ holds ${version}, unchanged.`);
  else
    console.log(
      `\nIn an app's package.json:\n  "@apps/colors": "${url('colors', version)}",\n  "@apps/server": "${url('server', version)}",\n  "@apps/ui": "${url('ui', version)}"`,
    );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();

// The export broke twice without anyone noticing: a Dockerfile line it rewrites was removed, and a
// new package was never copied. This runs the real export and reads what came out.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('npm run export writes an app whose packages and Dockerfile are complete', (t) => {
  const dest = mkdtempSync(join(tmpdir(), 'glassyard-export-'));
  t.after(() => rmSync(dest, { recursive: true, force: true }));
  execFileSync(process.execPath, [join(root, 'base-app/scripts/export.mjs'), dest]);

  const { dependencies = {}, devDependencies = {} } = JSON.parse(
    readFileSync(join(dest, 'package.json'), 'utf8'),
  );
  const vendored = Object.fromEntries(
    readdirSync(join(dest, 'vendor')).map((name) => {
      const pkg = JSON.parse(readFileSync(join(dest, 'vendor', name, 'package.json'), 'utf8'));
      return [pkg.name, pkg.version];
    }),
  );
  for (const [name, version] of Object.entries({ ...dependencies, ...devDependencies }))
    if (name.startsWith('@glassyard/'))
      assert.equal(vendored[name], version, `${name} is in vendor/`);

  const docker = readFileSync(join(dest, 'Dockerfile'), 'utf8');
  const lines = docker.split('\n').filter((line) => !line.startsWith('#'));
  assert.doesNotMatch(
    lines.join('\n'),
    /packages\/|base-app/,
    'no path from the workspace is left',
  );
  assert.doesNotMatch(docker, /\/app\/base-app/);
  // package-lock.json comes from the copy's first install, dist from its build
  const later = new Set(['package-lock.json', 'dist']);
  for (const line of lines.filter((l) => l.startsWith('COPY ')))
    for (const from of line
      .split(/\s+/)
      .slice(1, -1)
      .filter((word) => !word.startsWith('--'))) {
      const path = from.replace(/^\/app\//, '');
      if (!later.has(path)) assert.ok(existsSync(join(dest, path)), `${line}: ${path} exists`);
    }
});

test('an export leaves uploads, databases, keys and project ids behind', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'glassyard-export-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const repo = join(temp, 'repo');
  const filter = (src) => !['node_modules', 'dist'].includes(basename(src));
  for (const part of ['base-app', 'packages', '.dockerignore'])
    cpSync(join(root, part), join(repo, part), { recursive: true, filter });
  const secret = [
    '.env',
    '.env.local',
    '.vercel/project.json',
    'app.db',
    'app.db-wal',
    'app.sqlite-shm',
    'data/uploads/photo.bin',
    'tsconfig.tsbuildinfo',
  ];
  for (const file of secret) {
    mkdirSync(join(repo, 'base-app', file, '..'), { recursive: true });
    writeFileSync(join(repo, 'base-app', file), 'private');
  }
  const dest = join(temp, 'out');
  execFileSync(process.execPath, [join(repo, 'base-app/scripts/export.mjs'), dest]);
  for (const file of secret) assert.ok(!existsSync(join(dest, file)), `${file} stays behind`);
  assert.ok(existsSync(join(dest, '.env.example')));
});

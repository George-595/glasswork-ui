// The export broke twice without anyone noticing: a Dockerfile line it rewrites was removed, and a
// new package was never copied. This runs the real export and reads what came out.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('npm run export writes an app whose packages and Dockerfile are complete', (t) => {
  const dest = mkdtempSync(join(tmpdir(), 'glasswork-export-'));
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
    if (name.startsWith('@apps/')) assert.equal(vendored[name], version, `${name} is in vendor/`);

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

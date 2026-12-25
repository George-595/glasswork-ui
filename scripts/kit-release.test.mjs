// kit-release: the manifest an app installs is installable, script-free and points at its releases.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { nodeExports, RUNTIME, releaseManifest, url } from './kit-release.mjs';

test('release manifest', () => {
  const out = releaseManifest(
    {
      name: '@glassyard/ui',
      private: true,
      version: '0.0.0',
      scripts: { prepare: 'x' },
      devDependencies: { tailwindcss: '4.3.5' },
      dependencies: { '@glassyard/colors': '1.0.0', clsx: '2.1.1' },
    },
    '1.2.3',
  );
  assert.equal(out.version, '1.2.3');
  assert.equal(out.private, undefined);
  assert.equal(out.scripts, undefined);
  assert.equal(out.devDependencies, undefined);
  assert.equal(out.dependencies.clsx, '2.1.1');
  assert.equal(
    out.dependencies['@glassyard/colors'],
    'https://raw.githubusercontent.com/George-595/glassyard/main/releases/glassyard-colors-1.2.3.tgz',
  );
  assert.equal(url('ui', '1.2.3').endsWith('/releases/glassyard-ui-1.2.3.tgz'), true);
});

test('every src entry also gets a plain-JS Node condition; other exports are left alone', () => {
  assert.deepEqual(nodeExports({ './http': './src/http/index.ts', './x.css': './css/x.css' }), {
    './http': {
      types: './src/http/index.ts',
      node: './node/http/index.js',
      default: './src/http/index.ts',
    },
    './x.css': './css/x.css',
  });
});

test('both proof bins of the server package are shipped, and their tests are not', () => {
  const ships = (rel) => RUNTIME.some((re) => re.test(rel));
  assert.equal(ships('scripts/mcp-oauth-proof.mjs'), true);
  assert.equal(ships('scripts/trace-proof.mjs'), true);
  assert.equal(ships('scripts/trace-proof.test.mjs'), false);
  assert.equal(ships('scripts/mcp-oauth-proof.test.mjs'), false);
  const bin = JSON.parse(readFileSync('packages/server/package.json', 'utf8')).bin;
  assert.equal(bin['glassyard-trace-proof'], './scripts/trace-proof.mjs');
  for (const file of Object.values(bin)) assert.equal(ships(file.replace(/^\.\//, '')), true, file);
});

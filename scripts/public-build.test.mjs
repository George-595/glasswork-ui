// The npm build's own steps (scripts/public-build.mjs). public-check.mjs proves the whole result.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  allInOne,
  finish,
  leaks,
  publicManifest,
  resolveSpecifier,
  typesManifest,
  undeclared,
} from './public-build.mjs';
import { snippet } from './public-check.mjs';

const has =
  (...known) =>
  (spec) =>
    known.includes(spec);
const manifest = (name) =>
  JSON.parse(readFileSync(new URL(`../packages/${name}/package.json`, import.meta.url), 'utf8'));

test('a relative import gets the file name Node needs', () => {
  assert.equal(resolveSpecifier('./cn', has('./cn.js')), './cn.js');
  assert.equal(resolveSpecifier('./cn.ts', has('./cn.js')), './cn.js');
  assert.equal(resolveSpecifier('../ai', has('../ai/index.js')), '../ai/index.js');
  assert.equal(resolveSpecifier('./gone', has()), null);
});

test('imports, re-exports, lazy imports, workers and sounds all resolve; packages are left alone', () => {
  const { text, missing } = finish(
    [
      "import { cn } from './cn';",
      "export * from '../ai';",
      "import React from 'react';",
      "const Three = lazy(() => import('./three'));",
      "new Worker(new URL('./worker.ts', import.meta.url));",
      "import tick from './assets/tick.wav?no-inline';",
      "import './lost';",
    ].join('\n'),
    has('./cn.js', '../ai/index.js', './three.js', './worker.js'),
  );
  assert.match(text, /from '\.\/cn\.js'/);
  assert.match(text, /from '\.\.\/ai\/index\.js'/);
  assert.match(text, /from 'react'/);
  assert.match(text, /import\('\.\/three\.js'\)/);
  assert.match(text, /new URL\('\.\/worker\.js', import\.meta\.url\)/);
  assert.match(text, /const tick = new URL\('\.\/assets\/tick\.wav', import\.meta\.url\)\.href;/);
  assert.deepEqual(missing, ['./lost']);
});

test('a package the code imports but the manifest does not name is found', () => {
  const code =
    "import { x } from 'left-pad/deep';\nimport fs from 'node:fs';\nimport '@glassyard/ui';";
  assert.deepEqual(undeclared(code, { name: '@glassyard/ui' }), ['left-pad']);
  assert.deepEqual(
    undeclared(code, { name: '@glassyard/ui', dependencies: { 'left-pad': '1' } }),
    [],
  );
});

test('a type file may not need a package most people have not installed', () => {
  const server = publicManifest(manifest('server'), 'server');
  const types = "import type { PoolConfig } from 'pg';";
  assert.deepEqual(undeclared(types, server), []);
  assert.deepEqual(undeclared(types, typesManifest(server)), ['pg']);
});

test('private names and links that only work in this repo are caught', () => {
  assert.equal(leaks('see [docs](../../docs/X.md)').length, 1);
  assert.equal(leaks('/* asked for by George, 1 Dec */').length, 1);
  assert.deepEqual(
    leaks('Copyright (c) 2026 George Allan\nhttps://github.com/George-595/glassyard'),
    [],
  );
});

test('the npm manifest: open, compiled, ranges on shared packages, exact on ours and betas', () => {
  const ui = publicManifest(manifest('ui'), 'ui');
  assert.equal(ui.license, 'MIT');
  assert.equal('private' in ui, false);
  assert.equal(ui.dependencies['@glassyard/colors'], ui.version);
  assert.match(ui.dependencies.clsx, /^\^/);
  assert.match(ui.dependencies['@ui-sdk/core'], /^\d/);
  assert.equal(JSON.stringify(ui.exports).includes('/src/'), false);
  assert.equal('bin' in ui, false);
  const server = publicManifest(manifest('server'), 'server');
  assert.equal(server.dependencies, undefined);
  assert.equal(server.peerDependenciesMeta.pg.optional, true);
});

test('the README example is the first block of its language', () => {
  assert.equal(snippet('a\n```ts\nlet x;\n```\n```ts\nlet y;\n```\n', 'ts'), 'let x;\n');
  assert.throws(() => snippet('none', 'ts'), /no ts example/);
});

test('the one package passes on every entry of the three, each in a file of its own', () => {
  const manifests = Object.fromEntries(
    ['colors', 'server', 'ui'].map((name) => [name, publicManifest(manifest(name), name)]),
  );
  const { files, manifest: one } = allInOne(manifests);
  for (const [name, pkg] of Object.entries(manifests))
    for (const [key, value] of Object.entries(pkg.exports)) {
      if (key !== './package.json')
        assert.ok(one.exports[`./${name}${key.slice(1)}`], `${name} ${key}`);
      if (typeof value !== 'string')
        assert.equal(
          files[`dist/${name}${key.slice(1)}.js`],
          `export * from '${pkg.name}${key.slice(1)}';\n`,
        );
    }
  assert.equal(files['dist/ui/styles.css'], "@import '@glassyard/ui/styles.css';\n");
  assert.match(files['dist/index.js'], /^throw new Error/);
  // the same version of all three, always
  assert.deepEqual(
    one.dependencies,
    Object.fromEntries(Object.values(manifests).map((pkg) => [pkg.name, one.version])),
  );
  assert.equal(one.peerDependenciesMeta.pg.optional, true);
  assert.equal(one.peerDependenciesMeta.react, undefined);
});

test('the front page shows the install and the component example that are tested', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const front = read('../README.md');
  const guide = read('../packages/glassyard/README.npm.md');
  assert.equal(snippet(front, 'tsx'), snippet(guide, 'tsx'));
  assert.ok(front.includes(snippet(guide, 'bash').split('\n')[0]));
});

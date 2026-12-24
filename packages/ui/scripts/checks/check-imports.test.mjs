import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkImports, loops } from './check-imports.mjs';

const BIN = fileURLToPath(new URL('./check-imports.mjs', import.meta.url));

function inRepo(files, run) {
  const root = mkdtempSync(join(tmpdir(), 'check-imports-'));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), typeof text === 'string' ? text : JSON.stringify(text));
    }
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const problems = (files) => inRepo(files, (root) => checkImports(root).problems);

test('a loop fails, however it is closed', () => {
  const back = "export { a } from './a';";
  const found = ['loop of 2 files:', '  a.ts:1 imports b.ts', '  b.ts:1 imports a.ts'];
  assert.deepEqual(problems({ 'a.ts': "import './b';", 'b.ts': back }), found);
  assert.deepEqual(problems({ 'a.ts': "const b = () => import('./b');", 'b.ts': back }), found);
});

test('~/ is the src of the app the file is in', () => {
  const app = {
    'web/package.json': {},
    'web/src/a.ts': "import '~/b';",
    'web/src/b/index.ts': "import '../a';",
  };
  assert.deepEqual(problems(app)[1], '  web/src/a.ts:1 imports web/src/b/index.ts');
});

test('a type-only import does not run, so it closes no loop', () => {
  const back = "import { a } from './a';";
  for (const a of [
    "import type { B } from './b';",
    "type B = typeof import('./b');",
    "let b: import('./b').B;",
    "// import './b';",
  ])
    assert.deepEqual(problems({ 'a.ts': a, 'b.ts': back }), [], a);
});

test('an inline type import still loads its file, so it counts', () => {
  const found = problems({ 'a.ts': "import { type B } from './b';", 'b.ts': "import './a';" });
  assert.equal(found[0], 'loop of 2 files:');
});

test('a mistake in the setup fails: no code, or a layer named twice', () => {
  assert.match(problems({ 'a.md': '' })[0], /^no code in /);
  assert.match(
    problems({ 'src/a.ts': '', 'import-layers.json': { src: [['a'], ['a']] } })[0],
    /names something twice/,
  );
});

test('loops finds each group once, and leaves the files around it out', () => {
  const edge = (pair) => ({ from: pair[0], to: pair[1] });
  const found = loops(['xa', 'ab', 'bc', 'ca', 'cd', 'de', 'ed', 'ey'].map(edge));
  assert.deepEqual(found.toSorted(), [
    ['a', 'b', 'c'],
    ['d', 'e'],
  ]);
});

test('layers: an import up fails, from an app folder too; a test may reach anything', () => {
  const layers = { src: [['low'], ['high']] };
  const files = { 'app/import-layers.json': layers, 'app/src/high.ts': '' };
  const up = "import '../high';";
  assert.deepEqual(problems({ ...files, 'app/src/low/a.ts': up }), [
    'up: app/src/low/a.ts:1 imports app/src/high.ts',
  ]);
  assert.deepEqual(problems({ ...files, 'app/src/low/a.ts': '', 'app/src/low/a.test.ts': up }), []);
  assert.deepEqual(problems({ ...files, 'app/src/new.ts': '' }), [
    'app/import-layers.json: app/src/low matches nothing',
    'app/import-layers.json: app/src/new is in no layer',
  ]);
});

test('the command exits 1 on a loop and 0 without one', () => {
  const run = (files) =>
    inRepo(files, (root) =>
      spawnSync(process.execPath, [BIN, '--root', root], { encoding: 'utf8' }),
    );
  const bad = run({ 'a.ts': "import './b';", 'b.ts': "import './a';" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /loop of 2 files/);
  const good = run({ 'a.ts': "import './b';", 'b.ts': '' });
  assert.equal(good.status, 0);
  assert.match(good.stdout, /ok \(1 imports, none circular or upward\)/);
});

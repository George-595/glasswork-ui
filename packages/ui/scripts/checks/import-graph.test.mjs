// import-graph: every parsing case of the AI-boundary check's test (ported), plus type-only, dynamic,
// names, lines, aliases, the glob matcher and the graph.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  buildGraph,
  expandBraces,
  expandGlob,
  globMatcher,
  importsOf,
  resolveImport,
  scanFile,
  scanSource,
  stripComments,
  tokenize,
} from './import-graph.mjs';

const TARGET = '../llm/client.ts';
/** Whether `body` loads TARGET at run time (a type-only import is erased and does not count). */
const loads = (body) => importsOf(body).includes(TARGET);
const specsOf = (body) => scanSource(body).map((e) => e.spec);

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), 'ig-'));
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  return root;
}

test('type-only imports and re-exports are edges marked typeOnly, and importsOf drops them', () => {
  for (const line of [
    `import type { ask } from '${TARGET}';`,
    `export type { ask } from '${TARGET}';`,
    `import type Ask from '${TARGET}';`,
    `import type * as ns from '${TARGET}';`,
  ]) {
    const [e] = scanSource(line);
    assert.equal(e.spec, TARGET, line);
    assert.equal(e.typeOnly, true, line);
    assert.equal(loads(line), false, line);
  }
  // `import { type A }` is not erased by Node's type stripping: the module still loads
  for (const line of [
    `import { type ask } from '${TARGET}';`,
    `export { type ask } from '${TARGET}';`,
    `import { type a, type b } from '${TARGET}';`,
  ]) {
    const [e] = scanSource(line);
    assert.equal(e.typeOnly, false, line);
    assert.equal(e.inlineTypeOnly, true, line);
    assert.equal(loads(line), true, line);
  }
  assert.equal(scanSource(`import { ask, type B } from '${TARGET}';`)[0].inlineTypeOnly, false);
  assert.equal(scanSource(`import { ask } from '${TARGET}';`)[0].typeOnly, false);
  assert.equal(scanSource(`import { ask, type B } from '${TARGET}';`)[0].typeOnly, false);
  assert.equal(scanSource(`import Def, { type B } from '${TARGET}';`)[0].typeOnly, false);
  // a default import that happens to be called `type`
  assert.equal(scanSource(`import type from '${TARGET}';`)[0].typeOnly, false);
});

test('a dynamic import() with a literal is an edge flagged dynamic; so is require', () => {
  for (const body of [
    `export const a = () => import('${TARGET}');`,
    `export const a = () => import(\`${TARGET}\`);`,
    `const a = require('${TARGET}');`,
  ]) {
    const [e] = scanSource(body);
    assert.equal(e.spec, TARGET, body);
    assert.equal(e.dynamic, true, body);
    assert.deepEqual(e.names, ['*']);
  }
});

test('names: what is imported or re-exported, as written', () => {
  const names = (s) => scanSource(s)[0].names;
  assert.deepEqual(names("import { a, b as c, type D } from './x';"), ['a', 'b', 'D']);
  assert.deepEqual(names("import X from './x';"), ['default']);
  assert.deepEqual(names("import X, { a } from './x';"), ['default', 'a']);
  assert.deepEqual(names("import * as ns from './x';"), ['*']);
  assert.deepEqual(names("export * from './x';"), ['*']);
  assert.deepEqual(names("export { a as b } from './x';"), ['a']);
  assert.deepEqual(names("import './x';"), []);
  assert.equal(scanSource("export * from './x';")[0].reexport, true);
  assert.equal(scanSource("import { a } from './x';")[0].reexport, false);
});

test('lines are right across comments and multi-line imports', () => {
  const src = `// one\n/* two\nthree */\nimport {\n  a,\n  b,\n} from './x';\n\nconst s = 'a';\nexport { c } from './y';\nimport('./z');\n`;
  assert.deepEqual(
    scanSource(src).map((e) => [e.spec, e.line]),
    [
      ['./x', 4],
      ['./y', 10],
      ['./z', 11],
    ],
  );
});

test('a non-literal import() or require is opaque, not an edge', () => {
  const t = ['export const a = (n) => import(`./', '$', '{n}`);\n'].join('');
  for (const body of ['export const a = (p) => import(p);\n', t, 'const a = require(p);\n']) {
    const r = scanFile(body);
    assert.equal(r.edges.length, 0, body);
    assert.equal(r.opaque.length, 1, body);
  }
});

test('require, createRequire(...)(x) and a createRequire function are followed', () => {
  for (const body of [
    `const a = require('${TARGET}');\n`,
    `import { createRequire } from 'node:module';\nconst a = createRequire(import.meta.url)('${TARGET}');\n`,
    `import { createRequire } from 'node:module';\nconst req = createRequire(import.meta.url);\nconst a = req('${TARGET}');\n`,
  ])
    assert.ok(loads(body), body);
});

test('every import on a line is found', () => {
  for (const body of [
    `const a = 1; import { z } from '${TARGET}';\n`,
    `import a from '../safe.ts'; import b from '${TARGET}';\n`,
    `export const f = async () => { const x = await import('../safe.ts'); await import('${TARGET}'); };\n`,
  ])
    assert.ok(loads(body), body);
});

test('a comment marker inside a string hides nothing', () => {
  assert.ok(loads(`const g = '/*';\nimport '${TARGET}';\nconst h = '*/';\n`));
  assert.ok(loads(`const u = 'a//b';\nimport '${TARGET}';\n`));
  assert.ok(loads("const t = `/*`;\nimport '../llm/client.ts';\n"));
});

test('a real comment still hides an import', () => {
  assert.equal(loads(`/* import '${TARGET}'; */\n// import '${TARGET}';\n`), false);
  assert.equal(stripComments("const a = 'x'; // c\n").includes('// c'), false);
});

test('strings and template literals never produce edges', () => {
  assert.deepEqual(specsOf(`const s = "import x from './x'";\nconst t = \`import './y'\`;\n`), []);
});

test('a regular expression literal before an import hides nothing', () => {
  assert.ok(loads(`const re=/^\\/*/;\nimport '${TARGET}'\n`));
  assert.ok(loads(`const re = /https?:\\/\\//;\nimport '${TARGET}';\n`));
});

test('a regular expression after the ) of an if, while or for hides nothing', () => {
  for (const head of ['if (x)', 'while (x)', 'for (;;)'])
    assert.ok(loads(`${head} /a\\/*/.test(y);\nimport '${TARGET}';\n`), head);
});

test('a regular expression after else, void and the other expression keywords hides nothing', () => {
  for (const head of [
    'if (x) {} else',
    'void',
    'do',
    'case 1: x = await',
    'y = a in',
    'z = new',
    'delete',
  ])
    assert.ok(loads(`${head} /a\\/*/.test(y);\nimport '${TARGET}';\n`), head);
});

test('a division after an identifier that ends like a keyword, or after a property of that name, is a division', () => {
  for (const lhs of ['undo', 'x.delete', 'o.of', 'redo', 'kind']) {
    const body = `const z = ${lhs} / 2; /* c */\nimport '${TARGET}';\n`;
    assert.equal(stripComments(body).includes('/* c'), false, body);
    assert.ok(loads(body), body);
  }
});

test('a division after ) is still read as a division', () => {
  assert.ok(loads(`const z = (a + b) / 2;\nimport '${TARGET}';\n`));
});

test('a regular expression is found after ( , = : [ ! & | ? { } ; at a line start and after return or typeof', () => {
  for (const c of ['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';']) {
    const body = `const f = (a) => {};\nlet x = ${c === '=' ? '' : '1 '}${c}/^\\/*/${c === '(' ? ')' : c === '[' ? ']' : c === '{' ? '}' : ''};\nimport '${TARGET}';\n`;
    assert.ok(loads(body), `after ${c}`);
  }
  assert.ok(loads(`/^\\/*/.test(x);\nimport '${TARGET}';\n`));
  assert.ok(loads(`function f(){ return /^\\/*/ }\nimport '${TARGET}';\n`));
  assert.ok(loads(`const t = typeof /^\\/*/;\nimport '${TARGET}';\n`));
});

test('a slash inside a character class does not end the regular expression, and flags are kept', () => {
  assert.ok(loads(`const re = /[/*]+/gi;\nimport '${TARGET}';\n`));
  assert.equal(stripComments('const re = /[/]x/gi;\n'), 'const re = /[/]x/gi;\n');
});

test('a division is still a division, and a real comment after one still hides its import', () => {
  assert.equal(
    loads(`const r = a / 2; /* import '${TARGET}'; */\nconst q = b / c; // import '${TARGET}'\n`),
    false,
  );
  assert.equal(stripComments('const r = a / 2; // c\n').includes('// c'), false);
  assert.equal(stripComments('const r = (a + b) / 2; /* c */\n').includes('/* c'), false);
  assert.equal(stripComments('x = a /\n b; /* c */\n').includes('/* c'), false);
});

test('tokenize returns each outermost string and template literal with its line', () => {
  const { literals } = tokenize("const a = 'x';\nconst b = `y ${'z'} w`;\n// 'no'\n");
  assert.deepEqual(
    literals.map((l) => [l.text, l.line]),
    [
      ["'x'", 1],
      ["`y ${'z'} w`", 2],
    ],
  );
});

test('expandBraces and the glob matcher: ** crosses folders, * does not, a class matches', () => {
  assert.deepEqual(expandBraces('a/{b,c{d,e}}/f'), ['a/b/f', 'a/cd/f', 'a/ce/f']);
  const m = globMatcher('app/{x,y}/**/*.ts');
  assert.ok(m('app/x/a.ts') && m('app/y/b/c.ts') && !m('app/z/a.ts') && !m('app/x/a.tsx'));
  assert.ok(globMatcher('a/*.ts')('a/b.ts') && !globMatcher('a/*.ts')('a/b/c.ts'));
  assert.ok(globMatcher('m/[0-9]*.ts')('m/001_x.ts') && !globMatcher('m/[0-9]*.ts')('m/index.ts'));
  assert.ok(globMatcher('**/testing/**')('a/testing/b.ts') && globMatcher('**/x.ts')('x.ts'));
});

test('resolveImport: .js to .ts, index files, aliases, assets, built-ins, packages, unresolved', () => {
  const root = tree({
    'app/a.ts': '',
    'app/d/index.ts': '',
    'app/m.mts': '',
    'app/s.css': '',
    'app/src/q.ts': '',
  });
  try {
    const r = (spec, aliases) => resolveImport(root, 'app/x.ts', spec, aliases);
    assert.deepEqual(r('./a.js'), { kind: 'file', file: 'app/a.ts' });
    assert.deepEqual(r('./d'), { kind: 'file', file: 'app/d/index.ts' });
    assert.deepEqual(r('./m.mjs'), { kind: 'file', file: 'app/m.mts' });
    assert.deepEqual(r('./s.css'), { kind: 'asset' });
    assert.deepEqual(r('~/q', { '~/': 'app/src/' }), { kind: 'file', file: 'app/src/q.ts' });
    assert.deepEqual(r('node:fs'), { kind: 'builtin' });
    assert.deepEqual(r('path'), { kind: 'builtin' });
    assert.deepEqual(r('left-pad'), { kind: 'external' });
    assert.deepEqual(r('./missing'), { kind: 'unresolved' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('buildGraph: files, edges between them, externals, unresolved and opaque calls', () => {
  const root = tree({
    'app/a.ts': "import { b } from './b';\nimport 'left-pad';\nimport './gone';\nimport(p);\n",
    'app/b.ts': "export type { T } from './c.ts';\nexport const b = 1;\n",
    'app/c.ts': 'export type T = 1;\n',
    'other/o.ts': "import '../app/a.ts';\n",
  });
  try {
    const g = buildGraph(root, ['app/**/*.ts']);
    assert.deepEqual(g.files, ['app/a.ts', 'app/b.ts', 'app/c.ts']);
    assert.deepEqual(
      g.edges.map((e) => [e.from, e.to, e.typeOnly]),
      [
        ['app/a.ts', 'app/b.ts', false],
        ['app/b.ts', 'app/c.ts', true],
      ],
    );
    assert.deepEqual(
      g.externals.map((e) => e.spec),
      ['left-pad'],
    );
    assert.deepEqual(
      g.unresolved.map((e) => e.spec),
      ['./gone'],
    );
    assert.equal(g.opaque.length, 1);
    assert.deepEqual(expandGlob(root, 'app/{a,c}.ts'), ['app/a.ts', 'app/c.ts']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a regex after => or an operator is a regex, so it cannot hide an import', () => {
  for (const [lead, re] of [
    ['() =>', '/\\/\\//'],
    ['x =>', '/`/'],
    ['1 +', '/\\/\\//'],
    ['1 -', '/\\/\\//'],
    ['1 *', '/\\/\\//'],
    ['1 %', '/\\/\\//'],
    ['1 <', '/\\/\\//'],
    ['~', '/\\/\\//'],
    ['1 ^', '/\\/\\//'],
    ['a &&', '/\\/\\//'],
    ['a ||', '/\\/\\//'],
    ['a ??', '/\\/\\//'],
  ]) {
    const body = `const f = ${lead} ${re}.test(s); import '${TARGET}';\n`;
    assert.equal(loads(body), true, body);
  }
  // postfix ++ and -- divide
  assert.equal(loads(`let i = 0; const q = i++ / 2; // x\nimport '${TARGET}';`), true);
});

test('a regex literal holding an import is text, not an edge', () => {
  assert.equal(loads(`const r = /import '${TARGET}'/;`), false);
  assert.equal(scanSource(`const r = /import x from '${TARGET}'/;`).length, 0);
  assert.equal(loads(`const r = () => /import '${TARGET}'/;`), false);
});

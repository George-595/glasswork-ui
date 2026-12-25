// rule-guard: the shrink-only baseline and the rule-reach checks (ships in @glassyard/ui since 1.0.58).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  applyBaseline,
  baselineCommitted,
  grownSinceHead,
  guard,
  renamesSince,
  shrunk,
  unreachedOverrides,
  unreachedRules,
  writeBaseline,
} from './rule-guard.mjs';

const f = (file, rule = 'r') => ({ file, line: 1, rule, why: 'w' });

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), 'guard-'));
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(root, dirname(p)), { recursive: true });
    writeFileSync(join(root, p), body);
  }
  return root;
}

test('a break listed in the baseline passes; one more in the same file fails', () => {
  const base = { r: { 'a.ts': 1 } };
  assert.deepEqual(applyBaseline([f('a.ts')], base), { fresh: [], stale: [] });
  assert.equal(applyBaseline([f('a.ts'), f('a.ts')], base).fresh.length, 2);
  assert.equal(applyBaseline([f('b.ts')], base).fresh.length, 1);
});

test('a fixed break makes the baseline stale until it is shrunk', () => {
  const base = { r: { 'a.ts': 2, 'b.ts': 1 } };
  const found = [f('a.ts')];
  assert.deepEqual(
    applyBaseline(found, base).stale.map((s) => [s.file, s.allowed, s.now]),
    [
      ['a.ts', 2, 1],
      ['b.ts', 1, 0],
    ],
  );
  assert.deepEqual(shrunk(found, base), { r: { 'a.ts': 1 } });
});

test('shrinking never adds an entry or raises a count', () => {
  assert.deepEqual(shrunk([f('a.ts'), f('a.ts'), f('c.ts')], { r: { 'a.ts': 1 } }), {
    r: { 'a.ts': 1 },
  });
});

test('a baseline that grew against the committed copy is caught', () => {
  const root = tree({ 'scripts/x.txt': '' });
  const git = (...a) => execFileSync('git', a, { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  writeBaseline(root, { r: { 'a.ts': 1 } });
  git('add', '.');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base');
  assert.deepEqual(grownSinceHead(root, { r: { 'a.ts': 1 } }), []);
  assert.deepEqual(grownSinceHead(root, { r: { 'a.ts': 0 } }), []);
  assert.deepEqual(
    grownSinceHead(root, { r: { 'a.ts': 2, 'b.ts': 1 } }).map((g) => [g.file, g.was, g.allowed]),
    [
      ['a.ts', 1, 2],
      ['b.ts', 0, 1],
    ],
  );
});

test('a rule whose folders hold no matching file is reported', () => {
  const root = tree({ 'src/a.ts': '' });
  const rules = [
    { id: 'reaches', dirs: ['src'], files: /\.ts$/ },
    { id: 'wrong-dir', dirs: ['nowhere'], files: /\.ts$/ },
    { id: 'wrong-ext', dirs: ['src'], files: /\.css$/ },
  ];
  assert.deepEqual(
    unreachedRules(root, rules, (r, file) => r.files.test(file)),
    ['wrong-dir', 'wrong-ext'],
  );
});

test('an oxlint override whose globs match no file is reported', () => {
  const root = tree({
    'app/.oxlintrc.json': `{
      // comment
      "ignorePatterns": ["gen"],
      "overrides": [
        { "files": ["server/routes/**"], "rules": {} },
        { "files": ["server/handlers/**"], "rules": {} },
        { "files": ["gen/**"], "rules": {} }
      ]
    }`,
    'app/server/routes/a.ts': '',
    'app/gen/b.ts': '',
  });
  assert.deepEqual(
    unreachedOverrides(root, ['app/.oxlintrc.json', 'missing/.oxlintrc.json']).map(
      (o) => o.files[0],
    ),
    ['server/handlers/**', 'gen/**', '(config file missing)'],
  );
});

test('a raise already committed on the branch is caught against where it left main', () => {
  const root = tree({ 'scripts/x.txt': '' });
  const git = (...a) =>
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  git('init', '-q', '-b', 'main');
  writeBaseline(root, { r: { 'a.ts': 1 } });
  git('add', '.');
  git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-qb', 'work');
  writeBaseline(root, { r: { 'a.ts': 3 } });
  git('commit', '-qam', 'raise');
  const base = git('rev-parse', 'origin/main').trim();
  assert.deepEqual(grownSinceHead(root, { r: { 'a.ts': 3 } }, ['HEAD']), []);
  assert.deepEqual(
    grownSinceHead(root, { r: { 'a.ts': 3 } }, ['HEAD', base]).map((g) => [g.was, g.allowed]),
    [[1, 3]],
  );
});

const cli = (root, found, argv = []) =>
  guard({ root, rules: [{ id: 'r', dirs: [''] }], found, eligible: () => true, argv });

test('guard fails on a new finding, a stale entry, and passes when clean', () => {
  const root = tree({ 'scripts/x.txt': '', 'a.ts': '' });
  const hit = { rule: 'r', file: 'a.ts', line: 1, why: 'w' };
  assert.equal(cli(root, [hit]).code, 1);
  writeBaseline(root, { r: { 'a.ts': 1 } });
  assert.equal(cli(root, [hit]).code, 0);
  assert.equal(cli(root, []).code, 1);
});

test('--shrink lowers the baseline but still fails while new findings remain', () => {
  const root = tree({ 'scripts/x.txt': '', 'a.ts': '', 'b.ts': '' });
  writeBaseline(root, { r: { 'a.ts': 2 } });
  const a = { rule: 'r', file: 'a.ts', line: 1, why: 'w' };
  const b = { rule: 'r', file: 'b.ts', line: 1, why: 'w' };
  assert.equal(cli(root, [a], ['--shrink']).code, 0);
  assert.equal(cli(root, [a]).code, 0);
  assert.equal(cli(root, [a, b], ['--shrink']).code, 1);
});

// ---------------------------------------------------------------------------------------------
// Renames, against a real git repository

const gitIn =
  (root) =>
  (...a) =>
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
const BODY = 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n';

/** A repo on main with `files` committed, origin/main there, and a branch `work` checked out. */
function repoWith(files) {
  const root = tree(files);
  const git = gitIn(root);
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-qb', 'work');
  return { root, git };
}

test('renamesSince maps the new path to the old one, staged or not', () => {
  const { root, git } = repoWith({ 'a.ts': BODY, 'keep.ts': 'export const k = 1;\n' });
  assert.equal(renamesSince(root, 'HEAD').size, 0);
  git('mv', 'a.ts', 'b.ts');
  assert.deepEqual([...renamesSince(root, 'HEAD')], [['b.ts', 'a.ts']]);
  assert.deepEqual([...renamesSince(tmpdir(), 'HEAD')], []);
});

test('renamesSince keeps rename detection when the diff is large', () => {
  const files = { 'moved.ts': `${BODY}export const d = 4;\nexport const e = 5;\n` };
  for (let i = 0; i < 1100; i++) files[`gone/${i}.ts`] = `export const n${i} = ${i};\n`;
  const { root, git } = repoWith(files);
  mkdirSync(join(root, 'fresh'), { recursive: true });
  for (let i = 0; i < 1100; i++) {
    renameSync(join(root, `gone/${i}.ts`), join(root, 'fresh/x.tmp'));
    writeFileSync(join(root, `fresh/${i}.ts`), `export const m${i} = ${i * 7 + 1};\n`);
  }
  // an inexact move (one line changed) among 1,100 deletions and 1,100 additions
  renameSync(join(root, 'moved.ts'), join(root, 'moved2.ts'));
  writeFileSync(join(root, 'moved2.ts'), `${BODY}export const d = 4;\nexport const e = 6;\n`);
  git('add', '-A');
  assert.equal(renamesSince(root, 'HEAD').get('moved2.ts'), 'moved.ts');
});

test('a baseline kept under another path is compared with its committed copy there', () => {
  const { root, git } = repoWith({ 'cfg/b.json': '{}', 'a.ts': '' });
  writeBaseline(root, { r: { 'a.ts': 1 } }, 'cfg/b.json');
  git('add', '.');
  git('commit', '-qm', 'listed');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.deepEqual(grownSinceHead(root, { r: { 'a.ts': 1 } }, undefined, 'cfg/b.json'), []);
  assert.deepEqual(
    grownSinceHead(root, { r: { 'a.ts': 2 } }, undefined, 'cfg/b.json').map((g) => g.allowed),
    [2],
  );
  assert.equal(baselineCommitted(root, undefined, 'cfg/b.json'), true);
  assert.equal(baselineCommitted(root, undefined, 'cfg/none.json'), false);
  // the default path has no committed copy (a ref without the file is skipped): a copy elsewhere does not count
  assert.deepEqual(grownSinceHead(root, { r: { 'a.ts': 2 } }), []);
});

test('guard: a staged git mv keeps its count; a moved file with a raised count fails', () => {
  const { root, git } = repoWith({ 'scripts/x.txt': '', 'a.ts': BODY });
  writeBaseline(root, { r: { 'a.ts': 1 } });
  git('add', '.');
  git('commit', '-qm', 'listed');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('mv', 'a.ts', 'b.ts');
  const hit = (file) => ({ rule: 'r', file, line: 1, why: 'w' });
  writeBaseline(root, { r: { 'b.ts': 1 } });
  const ok = cli(root, [hit('b.ts')]);
  assert.equal(ok.code, 0, ok.out.join('\n'));
  // moved and raised
  writeBaseline(root, { r: { 'b.ts': 2 } });
  const bad = cli(root, [hit('b.ts'), hit('b.ts')]);
  assert.equal(bad.code, 1);
  assert.match(bad.out.join('\n'), /r in b\.ts grew from 1 to 2/);
  // not moved, a new key
  writeBaseline(root, { r: { 'a.ts': 1, 'c.ts': 1 } });
  assert.match(cli(root, [hit('a.ts'), hit('c.ts')]).out.join('\n'), /r in c\.ts grew from 0 to 1/);
});

test('guard with a non-default baselinePath reads, shrinks and compares that file', () => {
  const { root, git } = repoWith({ 'scripts/x.txt': '', 'cfg/.keep': '', 'a.ts': BODY });
  writeBaseline(root, { r: { 'a.ts': 1 } }, 'cfg/own.json');
  git('add', '.');
  git('commit', '-qm', 'listed');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const own = (found, argv = []) =>
    guard({
      root,
      rules: [{ id: 'r', dirs: [''] }],
      found,
      eligible: () => true,
      argv,
      baselinePath: 'cfg/own.json',
    });
  const hit = { rule: 'r', file: 'a.ts', line: 1, why: 'w' };
  assert.equal(own([hit]).code, 0);
  writeBaseline(root, { r: { 'a.ts': 2 } }, 'cfg/own.json');
  assert.match(own([hit, hit]).out.join('\n'), /cfg\/own\.json: r in a\.ts grew from 1 to 2/);
});

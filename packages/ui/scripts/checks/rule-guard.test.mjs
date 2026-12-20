// rule-guard: the shrink-only baseline and the rule-reach checks (ships in @apps/ui since 1.0.58).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  applyBaseline,
  grownSinceHead,
  guard,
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

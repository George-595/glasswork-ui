// check-rules: each rule fires on a planted file and stays quiet on this repo.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyBaseline, guard, readBaseline, writeBaseline } from '@glassyard/ui/checks/rule-guard';
import { eligible, findAll, findings, RULES, stripComments } from './check-rules.mjs';

const plant = {
  'lint-disable-reason': ['packages/ui/src/a.tsx', 'x(); // oxlint-disable-line no-console\n'],
  'sound-only-through-playSound': ['base-app/src/b.ts', 'const a = new Audio("ding.mp3");\n'],
  'env-read-once': ['base-app/server/services/c.ts', 'const k = process.env.KEY;\n'],
  'portable-ids': ['base-app/server/infra/db/migrations/009.ts', 'id SERIAL PRIMARY KEY\n'],
  'no-is-has-columns': ['base-app/server/infra/db/migrations/010.ts', "col('is_archived')\n"],
  'no-returning': ['base-app/server/repositories/d.ts', 'INSERT INTO t VALUES (?) RETURNING id\n'],
  'sql-in-data-layer': ['base-app/server/services/q.ts', 'await db.all(`SELECT id FROM users`);\n'],
  'no-deleted-doc-citations': [
    'packages/ui/src/z.tsx',
    '/* blur on chrome only (ENGINEERING.md §5) */\n',
  ],
  'skin-is-css': ['base-app/src/pages/home/e.tsx', 'const skin = useDocumentSkin();\n'],
  'type-tokens-are-shorthands': ['packages/ui/src/f.css', '.x { font-size: var(--t-body); }\n'],
  'exits-are-transitions': [
    'packages/ui/src/y.tsx',
    "const c = 'data-ending-style:motion-safe:animate-[ui-out_0.2s]';\n",
  ],
  'fixtures-are-seeded': ['base-app/fixtures/g.ts', 'const now = Date.now();\n'],
  'actions-through-the-typed-client': [
    'base-app/src/pages/home/k.ts',
    "const r = await apiGet('/account');\n",
  ],
  'shared-is-types-only': ['base-app/shared/h.ts', 'export const LIMIT = 5;\n'],
};

test('every rule has a planted case', () => {
  assert.deepEqual(Object.keys(plant).sort(), RULES.map((r) => r.id).sort());
});

for (const [id, [file, body]] of Object.entries(plant)) {
  test(`${id} fires on a planted file`, () => {
    const root = mkdtempSync(join(tmpdir(), 'rules-'));
    mkdirSync(join(root, dirname(file)), { recursive: true });
    writeFileSync(join(root, file), body);
    const out = findings(root);
    assert.equal(out.length, 1, out.join('\n'));
    assert.match(out[0], new RegExp(`^${file}:1 ${id}: `));
  });
}

test('a rule never fires on its own explanation in a comment', () => {
  assert.equal(
    stripComments('// never call Date.now() here\n/* new Audio() */ ok();').includes('Date.now'),
    false,
  );
  const root = mkdtempSync(join(tmpdir(), 'rules-'));
  mkdirSync(join(root, 'base-app/fixtures'), { recursive: true });
  writeFileSync(
    join(root, 'base-app/fixtures/c.ts'),
    '/* Never use Date.now() */\nexport const a = 1;\n',
  );
  assert.deepEqual(findings(root), []);
});

test('the typed-client rule leaves src/core/api/ and prose alone', () => {
  const root = mkdtempSync(join(tmpdir(), 'rules-'));
  mkdirSync(join(root, 'base-app/src/core/api'), { recursive: true });
  mkdirSync(join(root, 'base-app/src/pages/home'), { recursive: true });
  writeFileSync(
    join(root, 'base-app/src/core/api/client.ts'),
    "export const x = apiGet('/health');\n",
  );
  writeFileSync(
    join(root, 'base-app/src/pages/home/a.ts'),
    '// never call apiPost here\nconst k = apiPaths.me; await api.account();\n',
  );
  assert.deepEqual(findings(root), []);
});

test('a lint exception with its reason on the line above passes', () => {
  const root = mkdtempSync(join(tmpdir(), 'rules-'));
  mkdirSync(join(root, 'packages/ui/src'), { recursive: true });
  writeFileSync(
    join(root, 'packages/ui/src/a.tsx'),
    '// the effect re-arms on purpose\n}, [a]); // eslint-disable-line x\n',
  );
  assert.deepEqual(findings(root), []);
});

test('this repo has no findings beyond its shrink-only baseline', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const { fresh } = applyBaseline(findAll(root), readBaseline(root));
  assert.deepEqual(fresh, []);
});

test('SQL is allowed in the data layer and ignored in prose', () => {
  const root = mkdtempSync(join(tmpdir(), 'rules-'));
  const files = {
    'base-app/server/repositories/users.ts': 'db.all(`SELECT id FROM users`);\n',
    'packages/server/src/agents/store.ts': "db.run('DELETE FROM agent_codes WHERE id = ?');\n",
    'packages/server/src/platform/users.ts': "db.run('UPDATE users SET name = ?');\n",
    'packages/server/src/jobs/migrations.ts': '`CREATE TABLE jobs (`\n',
    'base-app/server/services/r.ts':
      "// SELECT the newest\nconst m = 'select a plan from the list';\n",
  };
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(root, dirname(f)), { recursive: true });
    writeFileSync(join(root, f), body);
  }
  assert.deepEqual(findings(root), []);
});

test('SQL the first rule missed is caught, and look-alike file names are not the data layer', () => {
  const root = mkdtempSync(join(tmpdir(), 'rules-'));
  const files = {
    'base-app/server/services/backup/restore.ts': "db.run('DELETE FROM jobs');\n",
    'base-app/server/services/a.ts': 'db.all("select id, name from users");\n',
    'base-app/server/services/b.ts': "db.exec('PRAGMA journal_mode = WAL');\n",
    'base-app/server/services/c.ts': "db.run('INSERT OR IGNORE INTO seen VALUES (?)');\n",
    'base-app/server/services/d.ts': 'db.run(`UPDATE ${table} SET n = ?`);\n',
    'base-app/server/services/e.ts': 'db.run(`UPDATE jobs\n  SET n = ?`);\n',
  };
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(root, dirname(f)), { recursive: true });
    writeFileSync(join(root, f), body);
  }
  assert.deepEqual(
    [...new Set(findings(root).map((f) => f.split(':')[0]))].sort(),
    Object.keys(files).sort(),
  );
});

test('sql-in-data-layer: a listed break keeps its count when its file is renamed, and fails if raised', () => {
  const root = mkdtempSync(join(tmpdir(), 'rules-'));
  const git = (...a) =>
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  const q = 'base-app/server/services/q.ts';
  mkdirSync(join(root, dirname(q)), { recursive: true });
  const body =
    'export const rows = () => db.all(`SELECT id FROM users`);\nexport const n = 1;\nexport const m = 2;\n';
  writeFileSync(join(root, q), body);
  mkdirSync(join(root, 'scripts'), { recursive: true });
  git('init', '-q', '-b', 'main');
  writeBaseline(root, { 'sql-in-data-layer': { [q]: 1 } }, 'scripts/check-rules.baseline.json');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-qb', 'work');
  const q2 = 'base-app/server/services/q2.ts';
  git('mv', q, q2);
  const rules = RULES.filter((r) => r.id === 'sql-in-data-layer');
  const run = () =>
    guard({ root, rules, found: findAll(root).filter((f) => f.rule === rules[0].id), eligible });
  writeBaseline(root, { 'sql-in-data-layer': { [q2]: 1 } }, 'scripts/check-rules.baseline.json');
  const ok = run();
  assert.equal(ok.code, 0, ok.out.join('\n'));
  writeBaseline(root, { 'sql-in-data-layer': { [q2]: 2 } }, 'scripts/check-rules.baseline.json');
  assert.match(run().out.join('\n'), /sql-in-data-layer in .*q2\.ts grew from 1 to 2/);
});

test('RETURNING is refused in the server package too', () => {
  const root = mkdtempSync(join(tmpdir(), 'rules-'));
  const file = 'packages/server/src/jobs/store.ts';
  mkdirSync(join(root, dirname(file)), { recursive: true });
  writeFileSync(join(root, file), 'db.run(`INSERT INTO t VALUES (?) RETURNING id`);\n');
  assert.deepEqual(
    findings(root).map((f) => f.split(' ')[1]),
    ['no-returning:'],
  );
});

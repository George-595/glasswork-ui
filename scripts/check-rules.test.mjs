// check-rules: each rule fires on a planted file and stays quiet on this repo.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findings, RULES, stripComments } from './check-rules.mjs';

const plant = {
  'lint-disable-reason': ['packages/ui/src/a.tsx', 'x(); // oxlint-disable-line no-console\n'],
  'sound-only-through-playSound': ['base-app/src/b.ts', 'const a = new Audio("ding.mp3");\n'],
  'env-read-once': ['base-app/server/services/c.ts', 'const k = process.env.KEY;\n'],
  'portable-ids': ['base-app/server/infra/db/migrations/009.ts', 'id SERIAL PRIMARY KEY\n'],
  'no-is-has-columns': ['base-app/server/infra/db/migrations/010.ts', "col('is_archived')\n"],
  'no-returning': ['base-app/server/repositories/d.ts', 'INSERT INTO t VALUES (?) RETURNING id\n'],
  'skin-is-css': ['base-app/src/pages/home/e.tsx', 'const skin = useDocumentSkin();\n'],
  'type-tokens-are-shorthands': ['packages/ui/src/f.css', '.x { font-size: var(--t-body); }\n'],
  'fixtures-are-seeded': ['base-app/fixtures/g.ts', 'const now = Date.now();\n'],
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

test('a lint exception with its reason on the line above passes', () => {
  const root = mkdtempSync(join(tmpdir(), 'rules-'));
  mkdirSync(join(root, 'packages/ui/src'), { recursive: true });
  writeFileSync(
    join(root, 'packages/ui/src/a.tsx'),
    '// the effect re-arms on purpose\n}, [a]); // eslint-disable-line x\n',
  );
  assert.deepEqual(findings(root), []);
});

test('this repo has no findings', () => {
  assert.deepEqual(findings(join(dirname(fileURLToPath(import.meta.url)), '..')), []);
});

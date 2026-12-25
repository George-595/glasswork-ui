// check-modules: every rule bites on a synthetic fixture (modules alpha, beta, gamma; tables widgets and
// gadgets; an owned adapter folder infra/thing). Nothing here is from any real repo.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  aiLists,
  CONFIG_KEYS,
  CONFIG_REQUIRED,
  classify,
  entryNames,
  exportedNames,
  finalTables,
  loadConfig,
  MANIFEST_KEYS,
  MANIFEST_REQUIRED,
  moduleGraph,
  RULES,
  run,
  sqlTables,
} from './check-modules.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIG = 'app/modules.config.json';
const ARGS = ['--config', CONFIG];

const manifest = (name, extra = {}) => ({
  name,
  summary: `the ${name} module`,
  specs: [],
  dependsOn: [],
  paths: [`app/server/modules/${name}/**`],
  ai: { safe: [], model: [] },
  tables: [],
  routes: [],
  settings: [],
  ui: [],
  ...extra,
});
const config = (extra = {}) => ({
  root: 'app',
  manifests: 'server/modules/*/module.json',
  source: ['server/**/*.ts'],
  shared: [{ name: 'kernel', paths: ['server/kernel/**'] }],
  open: [
    { name: 'composition', paths: ['server/compose.ts', 'server/main.ts', 'server/cloud.ts'] },
  ],
  below: ['server/infra/generic/**', 'server/migrations/**'],
  entries: { public: ['index.ts'], hub: 'hub.ts', testing: 'testing.ts' },
  hosted: { paths: ['server/cloud.ts'] },
  tests: ['**/*.test.ts'],
  testing: ['server/testing/**', '**/*rig.ts'],
  tables: {
    migrations: 'server/migrations/[0-9]*.ts',
    dataLayer: '/(repositories|migrations)/',
  },
  repositoryDir: 'repositories',
  baseline: 'check-modules.baseline.json',
  ...extra,
});

/** A clean three-module repo: alpha (widgets), beta (gadgets, owns infra/thing, uses alpha), gamma (uses beta). */
const base = () => ({
  [CONFIG]: JSON.stringify(config()),
  'app/server/modules/alpha/module.json': JSON.stringify(
    manifest('alpha', { tables: ['widgets'] }),
  ),
  'app/server/modules/alpha/index.ts': "export { a } from './private.ts';\n",
  'app/server/modules/alpha/private.ts': 'export const a = 1;\n',
  'app/server/modules/alpha/service.ts': "import { a } from './private.ts';\nexport const s = a;\n",
  'app/server/modules/alpha/repositories/x.ts':
    "export const q = 'SELECT id FROM widgets WHERE id = ?';\n",
  'app/server/modules/alpha/repositories/y.ts': 'export const y = 1;\n',
  'app/server/modules/beta/module.json': JSON.stringify(
    manifest('beta', {
      dependsOn: ['alpha'],
      tables: ['gadgets'],
      infra: ['app/server/infra/thing/**'],
    }),
  ),
  'app/server/modules/beta/index.ts':
    "import { a } from '../alpha/index.ts';\nimport { t } from '../../infra/thing/x.ts';\nexport const b = a + t;\n",
  'app/server/modules/gamma/module.json': JSON.stringify(
    manifest('gamma', { dependsOn: ['beta'] }),
  ),
  'app/server/modules/gamma/index.ts':
    "import { b } from '../beta/index.ts';\nexport const g = b;\n",
  'app/server/infra/thing/x.ts': 'export const t = 1;\n',
  'app/server/infra/generic/g.ts': 'export const g = 1;\n',
  'app/server/kernel/k.ts': 'export const k = 1;\n',
  'app/server/compose.ts':
    "import { g } from './modules/gamma/index.ts';\nimport { t } from './infra/thing/x.ts';\nexport const c = [g, t];\n",
  'app/server/main.ts': "import { c } from './compose.ts';\nexport const m = c;\n",
  'app/server/cloud.ts': "import { a } from './modules/alpha/index.ts';\nexport const cl = a;\n",
  'app/server/testing/rig.ts': 'export const rig = 1;\n',
  'app/server/modules/alpha/service.test.ts':
    "import { rig } from '../../testing/rig.ts';\nimport { a } from './private.ts';\nexport const x = [rig, a];\n",
  'app/server/migrations/001_init.ts':
    "export const up = 'CREATE TABLE widgets (id int); CREATE TABLE gadgets (id int);';\n",
});

const roots = [];
/** Builds the fixture on disk (a `null` value deletes a base file) and returns its root. */
function repo(overrides = {}, { git = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cm-'));
  roots.push(root);
  const files = { ...base(), ...overrides };
  for (const [p, text] of Object.entries(files)) {
    if (text === null) continue;
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), typeof text === 'string' ? text : JSON.stringify(text));
  }
  if (git) {
    for (const a of [
      ['init', '-q', '-b', 'main'],
      ['config', 'user.email', 't@t'],
      ['config', 'user.name', 't'],
      ['add', '.'],
      ['commit', '-q', '-m', 'one'],
    ])
      execFileSync('git', a, { cwd: root, stdio: 'ignore' });
  }
  return root;
}
process.on('exit', () => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
const go = (root, extra = []) => run([...ARGS, ...extra], { cwd: root });
/** The findings of a run: "R1 app/…:line". With an empty baseline file every finding is fresh. */
const findings = (root, extra = []) => {
  const r = go(root, extra);
  return r.err
    .map((l) => /^(\S+?):(\d+) (R\d+) /.exec(l))
    .filter(Boolean)
    .map((m) => ({ file: m[1], line: Number(m[2]), id: m[3] }));
};
const ids = (root) => [...new Set(findings(root).map((f) => f.id))].sort();
const text = (r) => [...r.out, ...r.err].join('\n');
const git = (root, ...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' });

// 1
test('a clean three-module fixture passes and prints the summary line', () => {
  const r = go(repo());
  assert.equal(r.code, 0, text(r));
  assert.match(
    r.out[0],
    /^modules: 3 · files \d+ · cross-module edges 2 · late ports 0 · fresh 0 · baseline 0 → 0 · tables 2\/2 owned$/,
  );
});

test('the summary uses thousands separators and the baseline arrow shows listed and found', () => {
  const r = go(
    repo({ 'app/server/modules/gamma/bad.ts': "import { a } from '../alpha/private.ts';\n" }),
  );
  assert.equal(r.code, 1);
  assert.match(r.out[0], /fresh 2 · baseline 0 → 2/);
});

// 2
test('R1: a deep import fails naming the entry; through the entry it passes; composition too', () => {
  const deep = repo({
    'app/server/modules/beta/x.ts':
      "import { a } from '../alpha/private.ts';\nexport const x = a;\n",
  });
  const r = go(deep);
  assert.equal(r.code, 1);
  assert.match(
    text(r),
    /app\/server\/modules\/beta\/x\.ts:1 R1 module-deep-import: .*private to module `alpha`\. Import it from `app\/server\/modules\/alpha\/index\.ts`/,
  );
  assert.equal(go(repo()).code, 0);
  const comp = repo({
    'app/server/compose.ts':
      "import { a } from './modules/alpha/private.ts';\nexport const c = a;\n",
  });
  assert.ok(findings(comp).some((f) => f.id === 'R1' && f.file === 'app/server/compose.ts'));
});

// 3
test('type-only and dynamic imports count for R1 and R3', () => {
  for (const body of [
    "import type { a } from '../alpha/private.ts';\nexport type X = typeof a;\n",
    "export const f = () => import('../alpha/private.ts');\n",
  ]) {
    const f = findings(repo({ 'app/server/modules/gamma/x.ts': body }));
    assert.ok(
      f.some((x) => x.id === 'R1'),
      body,
    );
    assert.ok(
      f.some((x) => x.id === 'R3'),
      body,
    );
  }
});

// 4
test('R3 undeclared; a lateDependsOn entry does not satisfy it', () => {
  const body = {
    'app/server/modules/gamma/x.ts':
      "import { a } from '../alpha/index.ts';\nexport const x = a;\n",
  };
  assert.deepEqual(ids(repo(body)), ['R3']);
  const late = repo({
    ...body,
    'app/server/modules/gamma/module.json': JSON.stringify(
      manifest('gamma', { dependsOn: ['beta'], lateDependsOn: { alpha: 'filled after build' } }),
    ),
  });
  assert.deepEqual(ids(late), ['R3']);
  assert.match(text(go(late)), /take it as a late port/);
});

test('R4: a declared dependency nothing imports fails', () => {
  const r = repo({
    'app/server/modules/gamma/module.json': JSON.stringify(
      manifest('gamma', { dependsOn: ['beta', 'alpha'] }),
    ),
  });
  assert.deepEqual(ids(r), ['R4']);
  assert.match(text(go(r)), /declares `alpha` but never imports it: remove it from `dependsOn`/);
});

test('R5: a cycle fails and cannot be baselined; a late edge closing a loop does not fail it and shows as late', () => {
  const cyc = repo({
    'app/server/modules/alpha/module.json': JSON.stringify(
      manifest('alpha', { tables: ['widgets'], dependsOn: ['gamma'] }),
    ),
    'app/server/modules/alpha/c.ts':
      "import { g } from '../gamma/index.ts';\nexport const c = g;\n",
  });
  const out = text(go(cyc));
  assert.match(
    out,
    /R5 module-cycle: Declared dependencies form a cycle: alpha → gamma → beta → alpha/,
  );
  const root = repo({
    'app/server/modules/alpha/module.json': JSON.stringify(
      manifest('alpha', {
        tables: ['widgets'],
        lateDependsOn: { gamma: 'the alpha port is filled later' },
      }),
    ),
  });
  assert.equal(go(root).code, 0, text(go(root)));
  const j = JSON.parse(go(root, ['--json']).out[0]);
  assert.deepEqual(
    j.graph.filter((e) => e.late),
    [{ from: 'alpha', to: 'gamma', late: true }],
  );
  assert.deepEqual(moduleGraph(loadConfig(CONFIG, { repoRoot: root })).cycles, []);
});

test('R27: a late key in dependsOn, unknown, or the module itself', () => {
  for (const late of [{ beta: 'x' }, { nope: 'x' }, { gamma: 'x' }]) {
    const r = repo({
      'app/server/modules/gamma/module.json': JSON.stringify(
        manifest('gamma', { dependsOn: ['beta'], lateDependsOn: late }),
      ),
    });
    assert.deepEqual(ids(r), ['R27'], JSON.stringify(late));
  }
});

// 5
test('R6: the kernel importing a module; below importing owned infra', () => {
  assert.deepEqual(
    ids(
      repo({
        'app/server/kernel/k.ts':
          "import { a } from '../modules/alpha/index.ts';\nexport const k = a;\n",
      }),
    ),
    ['R6'],
  );
  assert.deepEqual(
    ids(
      repo({
        'app/server/infra/generic/g.ts':
          "import { t } from '../thing/x.ts';\nexport const g = t;\n",
      }),
    ),
    ['R6'],
  );
  assert.deepEqual(
    ids(
      repo({
        'app/server/kernel/k.ts': "import { c } from '../compose.ts';\nexport const k = c;\n",
      }),
    ),
    ['R6'],
  );
});

test('R7: production importing a rig, a testing folder or a testing.ts entry; a test may', () => {
  assert.deepEqual(
    ids(
      repo({
        'app/server/modules/alpha/p.ts':
          "import { rig } from '../../testing/rig.ts';\nexport const p = rig;\n",
      }),
    ),
    ['R7'],
  );
  assert.deepEqual(
    ids(
      repo({
        'app/server/modules/alpha/some-rig.ts': 'export const r = 1;\n',
        'app/server/modules/beta/p.ts':
          "import { r } from '../alpha/some-rig.ts';\nexport const p = r;\n",
      }),
    ).includes('R7'),
    true,
  );
  const withTesting = {
    'app/server/modules/alpha/module.json': JSON.stringify(
      manifest('alpha', { tables: ['widgets'], entries: { testing: true } }),
    ),
    'app/server/modules/alpha/testing.ts':
      "import { a } from './private.ts';\nexport const fake = a;\n",
  };
  assert.equal(go(repo(withTesting)).code, 0);
  assert.deepEqual(
    ids(
      repo({
        ...withTesting,
        'app/server/modules/beta/p.ts':
          "import { fake } from '../alpha/testing.ts';\nexport const p = fake;\n",
      }),
    ).includes('R7'),
    true,
  );
  // the clean fixture already has a test importing the rig and a private file: it passes
  assert.equal(go(repo()).code, 0);
});

test('R10: a module importing its own index or hub', () => {
  assert.deepEqual(
    ids(
      repo({
        'app/server/modules/alpha/own.ts': "import { a } from './index.ts';\nexport const o = a;\n",
      }),
    ),
    ['R10'],
  );
});

test('R11: export * in an entry', () => {
  const r = repo({ 'app/server/modules/alpha/index.ts': "export * from './private.ts';\n" });
  assert.deepEqual(ids(r), ['R11']);
  assert.match(text(go(r)), /re-export by name: list what `alpha` exposes/);
});

test('R12: the hosted roots reaching a hub entry, directly or through other files', () => {
  const hubMod = {
    'app/server/modules/alpha/module.json': JSON.stringify(
      manifest('alpha', { tables: ['widgets'], entries: { hub: true } }),
    ),
    'app/server/modules/alpha/hub.ts': 'export const h = 1;\n',
  };
  assert.equal(go(repo(hubMod)).code, 0);
  const direct = repo({
    ...hubMod,
    'app/server/cloud.ts': "import { h } from './modules/alpha/hub.ts';\nexport const cl = h;\n",
  });
  assert.deepEqual(ids(direct), ['R12']);
  const viaCompose = repo({
    ...hubMod,
    'app/server/cloud.ts': "import { c } from './compose.ts';\nexport const cl = c;\n",
    'app/server/compose.ts':
      "import { h } from './modules/alpha/hub.ts';\nimport { g } from './modules/gamma/index.ts';\nexport const c = [h, g];\n",
  });
  assert.ok(ids(viaCompose).includes('R12'));
  const typeOnly = repo({
    ...hubMod,
    'app/server/cloud.ts':
      "import type { h } from './modules/alpha/hub.ts';\nexport type X = typeof h;\n",
  });
  assert.equal(go(typeOnly).code, 0);
  // `import { type h }` is not erased by Node's type stripping: the hub entry still loads
  const inline = repo({
    ...hubMod,
    'app/server/cloud.ts':
      "import { type h } from './modules/alpha/hub.ts';\nexport type X = typeof h;\n",
  });
  assert.deepEqual(ids(inline), ['R12']);
});

test('R23: a module importing a composition file', () => {
  assert.deepEqual(
    ids(
      repo({
        'app/server/modules/alpha/c.ts':
          "import { c } from '../../compose.ts';\nexport const x = c;\n",
      }),
    ),
    ['R23'],
  );
});

test("R25: a module importing another module's adapter; composition and the owner may", () => {
  const r = repo({
    'app/server/modules/gamma/x.ts':
      "import { t } from '../../infra/thing/x.ts';\nexport const x = t;\n",
  });
  assert.deepEqual(ids(r), ['R25']);
  assert.match(
    text(go(r)),
    /`beta`'s adapter: import what you need from `app\/server\/modules\/beta\/index\.ts`/,
  );
  assert.equal(go(repo()).code, 0); // beta (owner) and composition import it in the clean fixture
});

test("R26: a repository importing its module's service; another repository file is fine", () => {
  assert.deepEqual(
    ids(
      repo({
        'app/server/modules/alpha/repositories/y.ts':
          "import { s } from '../service.ts';\nexport const y = s;\n",
      }),
    ),
    ['R26'],
  );
  assert.equal(
    go(
      repo({
        'app/server/modules/alpha/repositories/y.ts':
          "import { q } from './x.ts';\nexport const y = q;\n",
      }),
    ).code,
    0,
  );
});

// 6
test('R8: an unowned file, including an infra file in neither below nor an infra list', () => {
  const r = repo({ 'app/server/stray.ts': 'export const s = 1;\n' });
  assert.deepEqual(ids(r), ['R8']);
  assert.match(text(go(r)), /has no owner: add it to one module's `paths`/);
  assert.deepEqual(ids(repo({ 'app/server/infra/other/o.ts': 'export const o = 1;\n' })), ['R8']);
  // client code outside the server tree is not in scope
  assert.equal(
    go(
      repo({
        'app/src/page.ts': 'export const p = 1;\n',
        [CONFIG]: JSON.stringify(config({ source: ['server/**/*.ts', 'src/**/*.ts'] })),
      }),
    ).code,
    0,
  );
});

test('R9: two manifests claim a file; precedence keeps a testing file out of composition and a module glob over open', () => {
  const r = repo({
    'app/server/modules/gamma/module.json': JSON.stringify(
      manifest('gamma', {
        dependsOn: ['beta'],
        paths: ['app/server/modules/gamma/**', 'app/server/modules/alpha/private.ts'],
      }),
    ),
  });
  assert.ok(ids(r).includes('R9'));
  assert.match(text(go(r)), /is claimed by `alpha` and `gamma`: narrow one of the globs/);
  // `server/*.ts` in open and `server/testing.ts` in testing: not R9, testing wins
  const prec = repo({
    [CONFIG]: JSON.stringify(
      config({
        open: [{ name: 'composition', paths: ['server/*.ts'] }],
        testing: ['server/testing/**', 'server/testing.ts'],
      }),
    ),
    'app/server/testing.ts': 'export const t = 1;\n',
  });
  assert.equal(go(prec).code, 0, text(go(prec)));
  const model = loadConfig(CONFIG, { repoRoot: prec });
  assert.equal(classify(model, 'app/server/testing.ts').cls, 'testing');
  assert.equal(classify(model, 'app/server/main.ts').cls, 'open');
});

test('R13: manifest paths, infra, ai, ui, dynamicTables keys and config globs that match nothing; ai.later is exempt', () => {
  const cases = {
    paths: manifest('alpha', {
      tables: ['widgets'],
      paths: ['app/server/modules/alpha/**', 'app/server/nope/**'],
    }),
    infra: manifest('alpha', { tables: ['widgets'], infra: ['app/server/infra/none/**'] }),
    ai: manifest('alpha', { tables: ['widgets'], ai: { safe: ['nothing/**'], model: [] } }),
    ui: manifest('alpha', { tables: ['widgets'], ui: ['src/pages/none'] }),
    dyn: manifest('alpha', {
      tables: ['widgets'],
      dynamicTables: { 'repositories/none.ts': { tables: ['widgets'], reason: 'r' } },
    }),
  };
  for (const [k, m] of Object.entries(cases)) {
    const r = repo({ 'app/server/modules/alpha/module.json': JSON.stringify(m) });
    assert.ok(ids(r).includes('R13'), k);
    if (k !== 'paths' && k !== 'tests') assert.deepEqual(ids(r), ['R13'], k);
  }
  for (const [k, c] of Object.entries({
    below: config({ below: ['server/infra/generic/**', 'server/migrations/**', 'server/lib/**'] }),
    brace: config({ shared: [{ name: 'kernel', paths: ['server/kernel/{k,typo}.ts'] }] }),
    tests: config({ tests: ['**/*.spec.ts'] }),
    ai: config({ ai: { safe: ['nope/**'], model: [] } }),
  })) {
    const got = ids(repo({ [CONFIG]: JSON.stringify(c) }));
    assert.ok(got.includes('R13'), k);
    if (k !== 'tests') assert.deepEqual(got, ['R13'], k); // a `tests` glob that misses turns the test file into production (R7)
  }
  const later = repo({
    [CONFIG]: JSON.stringify(
      config({ ai: { safe: [], model: [], later: { safe: [], model: ['server/later/**'] } } }),
    ),
  });
  assert.equal(go(later).code, 0);
  assert.deepEqual(JSON.parse(go(later, ['--ai-lists']).out[0]).notBuilt, ['app/server/later/**']);
});

test('R14: a client folder owned by no module or by two', () => {
  const withPages = (alphaUi, betaUi) => ({
    [CONFIG]: JSON.stringify(config({ coverage: [{ glob: 'src/pages/*/', field: 'ui' }] })),
    'app/src/pages/login/Page.tsx': 'export const P = 1;\n',
    'app/src/pages/home/Page.tsx': 'export const P = 1;\n',
    'app/server/modules/alpha/module.json': JSON.stringify(
      manifest('alpha', { tables: ['widgets'], ui: alphaUi }),
    ),
    'app/server/modules/beta/module.json': JSON.stringify(
      manifest('beta', {
        dependsOn: ['alpha'],
        tables: ['gadgets'],
        infra: ['app/server/infra/thing/**'],
        ui: betaUi,
      }),
    ),
  });
  assert.equal(go(repo(withPages(['src/pages/login'], ['src/pages/home']))).code, 0);
  assert.deepEqual(ids(repo(withPages(['src/pages/login'], []))), ['R14']);
  assert.deepEqual(
    ids(repo(withPages(['src/pages/login', 'src/pages/home'], ['src/pages/home']))),
    ['R14'],
  );
  assert.equal(go(repo(withPages(['src/pages/{login,home}'], []))).code, 0);
});

test('R15: a spec that does not exist', () => {
  const r = repo({
    'app/server/modules/alpha/module.json': JSON.stringify(
      manifest('alpha', { tables: ['widgets'], specs: ['docs/nope.md'] }),
    ),
  });
  assert.deepEqual(ids(r), ['R15']);
  assert.equal(
    go(
      repo({
        'docs/yes.md': '#',
        'app/server/modules/alpha/module.json': JSON.stringify(
          manifest('alpha', { tables: ['widgets'], specs: ['docs/yes.md#part'] }),
        ),
      }),
    ).code,
    0,
  );
});

test('R16: a moved module with legacy paths, or a module with moves whose paths are already its folder', () => {
  const legacy = repo({
    'app/server/modules/alpha/module.json': JSON.stringify(
      manifest('alpha', {
        tables: ['widgets'],
        paths: ['app/server/modules/alpha/**', 'app/server/modules/alpha/private.ts'],
      }),
    ),
  });
  assert.deepEqual(ids(legacy), ['R16']);
  const still = repo({
    'app/server/modules/alpha/module.json': JSON.stringify(
      manifest('alpha', { tables: ['widgets'], moves: [{ from: 'app/old/**', to: './' }] }),
    ),
  });
  assert.deepEqual(ids(still), ['R16']);
});

test('R2: a moved module with no index.ts', () => {
  const r = repo({
    'app/server/modules/gamma/index.ts': null,
    'app/server/modules/gamma/other.ts': 'export const o = 1;\n',
    'app/server/compose.ts': 'export const c = 1;\n',
  });
  assert.ok(ids(r).includes('R2'));
  assert.match(
    text(go(r)),
    /Module `gamma` has no index\.ts: create it with named exports of what other modules use \(`--entry-names gamma`\)/,
  );
});

// 7
test('tables: CREATE, RENAME TO and DROP give the final set; R17 and R18', () => {
  const root = repo({
    'app/server/migrations/001_init.ts':
      "export const a = 'CREATE TABLE widgets (id int); CREATE TABLE gadgets (id int); CREATE TABLE old_t (id int);';\n",
    'app/server/migrations/002_x.ts':
      'export const b = `ALTER TABLE old_t RENAME TO new_t; DROP TABLE IF EXISTS widgets; CREATE TABLE IF NOT EXISTS extra (id int);`;\n',
    'app/server/migrations/003_y.ts': "export const c = 'CREATE TEMP TABLE scratch (id int);';\n",
  });
  assert.deepEqual([...finalTables(loadConfig(CONFIG, { repoRoot: root }))].sort(), [
    'extra',
    'gadgets',
    'new_t',
  ]);
  const out = text(go(root));
  assert.match(out, /R17 module-table-unowned: Table `extra` has no owner/);
  assert.match(out, /R17 .*`new_t`/);
  assert.match(out, /R18 .*`widgets` is listed by `alpha` but no migration creates it/);
  const dup = repo({
    'app/server/modules/gamma/module.json': JSON.stringify(
      manifest('gamma', { dependsOn: ['beta'], tables: ['widgets'] }),
    ),
  });
  assert.deepEqual(ids(dup), ['R18']);
});

test("R19: a write to another module's table; replicates allows it; R20", () => {
  const write = (path) => ({
    'app/server/modules/gamma/repositories/w.ts':
      "export const w = 'INSERT INTO gadgets (id) VALUES (1)';\n",
    ...path,
  });
  const gamma = (extra) => ({
    'app/server/modules/gamma/module.json': JSON.stringify(
      manifest('gamma', { dependsOn: ['beta'], ...extra }),
    ),
  });
  const r = repo(write());
  assert.deepEqual(ids(r), ['R19']);
  assert.match(
    text(go(r)),
    /`gamma` writes `gadgets`, owned by `beta`\. Call `beta`'s write API from `app\/server\/modules\/beta\/index\.ts`, passing your `tx`/,
  );
  assert.equal(go(repo(write(gamma({ replicates: ['gadgets'] })))).code, 0);
  for (const bad of [['widgets'], ['nothing']])
    assert.ok(ids(repo(write(gamma({ replicates: bad })))).includes('R20'), bad.join());
  assert.deepEqual(
    ids(repo(write(gamma({ replicates: ['gamma_own'], tables: ['gamma_own'] })))).includes('R20'),
    true,
  );
  for (const sql of [
    'UPDATE gadgets SET id = 2',
    'DELETE FROM gadgets WHERE id = 1',
    'INSERT OR REPLACE INTO gadgets (id) VALUES (1)',
  ])
    assert.ok(
      ids(
        repo({ 'app/server/modules/gamma/repositories/w.ts': `export const w = '${sql}';\n` }),
      ).includes('R19'),
      sql,
    );
});

test("R21 and R22: a read of another module's table needs a reads entry whose owner is a dependency", () => {
  const read = {
    'app/server/modules/gamma/repositories/r.ts':
      "export const r = 'SELECT * FROM gadgets g JOIN widgets w ON w.id = g.id';\n",
  };
  const r = repo(read);
  assert.deepEqual(ids(r), ['R21']);
  assert.match(
    text(go(r)),
    /reads `widgets` \(owner `alpha`\)\. Prefer `alpha`'s API; if a join is right, add `"widgets": "<why>"` to `reads`/,
  );
  const g = (reads, dependsOn = ['beta']) => ({
    'app/server/modules/gamma/module.json': JSON.stringify(manifest('gamma', { dependsOn, reads })),
  });
  assert.deepEqual(ids(repo({ ...read, ...g({ gadgets: 'j', widgets: 'j' }) })), ['R22']);
  assert.deepEqual(
    ids(
      repo({
        ...read,
        ...g({ gadgets: 'j', widgets: 'j' }, ['beta']),
        'app/server/modules/gamma/x.ts':
          "import { a } from '../alpha/index.ts';\nexport const x = a;\n",
      }),
    ).includes('R22'),
    true,
  );
  const ok = repo({
    ...read,
    'app/server/modules/gamma/x.ts':
      "import { a } from '../alpha/index.ts';\nexport const x = a;\n",
    ...g({ gadgets: 'j', widgets: 'j' }, ['beta', 'alpha']),
  });
  assert.equal(go(ok).code, 0, text(go(ok)));
});

test('R24: a table named through a variable; listing, bad listing, and ON DUPLICATE KEY UPDATE ${col}', () => {
  const dyn = (extra = {}) => ({
    'app/server/modules/alpha/repositories/d.ts':
      'export const d = (t: string) => `SELECT id FROM ${t} WHERE id = 1`;\n',
    ...extra,
  });
  assert.deepEqual(ids(repo(dyn())), ['R24']);
  const listed = (tables) => ({
    'app/server/modules/alpha/module.json': JSON.stringify(
      manifest('alpha', {
        tables: ['widgets'],
        dynamicTables: { 'repositories/d.ts': { tables, reason: 'closed union' } },
      }),
    ),
  });
  assert.equal(go(repo(dyn(listed(['widgets'])))).code, 0);
  assert.ok(ids(repo(dyn(listed(['gadgets'])))).includes('R24'));
  const dup = repo({
    'app/server/modules/alpha/repositories/d.ts':
      'export const d = (c: string) => `INSERT INTO widgets (id) VALUES (1) ON DUPLICATE KEY UPDATE ${c} = 1`;\n',
  });
  assert.equal(go(dup).code, 0, text(go(dup)));
  const noise = repo({
    'app/server/modules/alpha/repositories/d.ts':
      "export const d = 'ON CONFLICT (id) DO UPDATE SET id = 1';\nexport const e = 'copied from the old table';\n",
  });
  assert.equal(go(noise).code, 0, text(go(noise)));
});

test('sqlTables reads only literals that look like statements, and names with schema or quotes', () => {
  const known = new Set(['widgets', 'gadgets']);
  assert.deepEqual(sqlTables('const a = "moved from widgets";', known), []);
  assert.deepEqual(
    sqlTables(
      'const a = `\nSELECT *\nFROM public."widgets" w\nJOIN gadgets g ON g.id = w.id`;',
      known,
    ).map((h) => [h.table, h.write, h.line]),
    [
      ['widgets', false, 3],
      ['gadgets', false, 4],
    ],
  );
  assert.deepEqual(sqlTables('// SELECT * FROM widgets\nconst a = 1;', known), []);
});

test('sqlTables: a quoted or schema-qualified dynamic table name is dynamic (R24 fails closed)', () => {
  const known = new Set(['widgets']);
  for (const body of [
    'const a = `SELECT * FROM ${t}`;',
    'const a = `SELECT * FROM "${t}"`;',
    'const a = `SELECT * FROM \\`${t}\\``;',
    'const a = `SELECT * FROM [${t}]`;',
    'const a = `SELECT * FROM main.${t}`;',
    'const a = `DELETE FROM "main"."${t}"`;',
    'const a = `UPDATE main.${t} SET x = 1`;',
    'const a = `INSERT INTO "${t}" VALUES (1)`;',
  ])
    assert.deepEqual(
      sqlTables(body, known).map((h) => h.dynamic),
      [true],
      body,
    );
  // a literal name next to an interpolated value is still a table, not dynamic
  assert.deepEqual(
    sqlTables('const a = `SELECT * FROM widgets WHERE id = ${id}`;', known).map((h) => h.table),
    ['widgets'],
  );
});

// 8
test('ai: --ai-lists expands module-relative globs through moves before the move and the folder after; infra globs match owned infra; R28', () => {
  const mk = (alpha, extraFiles = {}) => ({
    'app/server/modules/alpha/module.json': JSON.stringify(alpha),
    ...extraFiles,
  });
  const after = repo(
    mk(
      manifest('alpha', {
        tables: ['widgets'],
        ai: { safe: ['repositories/**', 'private.ts'], model: ['service.ts'] },
      }),
    ),
  );
  const lists = JSON.parse(go(after, ['--ai-lists']).out[0]);
  assert.deepEqual(lists.safe, [
    'app/server/modules/alpha/private.ts',
    'app/server/modules/alpha/repositories/x.ts',
    'app/server/modules/alpha/repositories/y.ts',
  ]);
  assert.deepEqual(lists.model, ['app/server/modules/alpha/service.ts']);
  // the same module before its move: files elsewhere, `moves` maps them to the same inner paths
  const before = repo({
    [CONFIG]: JSON.stringify(config({ source: ['server/**/*.ts', 'old/**/*.ts'] })),
    'app/server/modules/alpha/module.json': JSON.stringify(
      manifest('alpha', {
        tables: ['widgets'],
        paths: ['app/old/alpha/**'],
        moves: [
          { from: 'app/old/alpha/repo/**', to: 'repositories/' },
          { from: 'app/old/alpha/{private,service}.ts', to: './' },
        ],
        ai: { safe: ['repositories/**', 'private.ts'], model: ['service.ts'] },
      }),
    ),
    'app/server/modules/alpha/index.ts': null,
    'app/server/modules/alpha/private.ts': null,
    'app/server/modules/alpha/service.ts': null,
    'app/server/modules/alpha/service.test.ts': null,
    'app/server/modules/alpha/repositories/x.ts': null,
    'app/server/modules/alpha/repositories/y.ts': null,
    'app/server/modules/beta/index.ts':
      "import { t } from '../../infra/thing/x.ts';\nexport const b = t;\n",
    'app/old/alpha/private.ts': 'export const a = 1;\n',
    'app/old/alpha/service.ts': 'export const s = 1;\n',
    'app/old/alpha/repo/x.ts': "export const q = 'SELECT id FROM widgets';\n",
    'app/old/alpha/repo/y.ts': 'export const y = 1;\n',
  });
  const bl = JSON.parse(go(before, ['--ai-lists']).out[0]);
  assert.deepEqual(
    bl.safe.map((f) => f.replace('app/old/alpha/', '')),
    ['private.ts', 'repo/x.ts', 'repo/y.ts'],
  );
  assert.deepEqual(bl.model, ['app/old/alpha/service.ts']);
  // an infra glob names the module's owned infra only
  const infra = repo({
    'app/server/modules/beta/module.json': JSON.stringify(
      manifest('beta', {
        dependsOn: ['alpha'],
        tables: ['gadgets'],
        infra: ['app/server/infra/thing/**'],
        ai: { safe: [], model: ['app/server/infra/thing/**'] },
      }),
    ),
  });
  assert.deepEqual(JSON.parse(go(infra, ['--ai-lists']).out[0]).model, [
    'app/server/infra/thing/x.ts',
  ]);
  // R28
  const both = repo(
    mk(manifest('alpha', { tables: ['widgets'], ai: { safe: ['**'], model: ['private.ts'] } })),
  );
  assert.deepEqual(ids(both), ['R28']);
  assert.deepEqual(aiLists(loadConfig(CONFIG, { repoRoot: both })).both, [
    'app/server/modules/alpha/private.ts',
  ]);
});

// 9
test('baseline: a listed break passes; more fails; fewer fails until --shrink; --shrink never raises or adds', () => {
  const files = {
    'app/server/modules/gamma/bad.ts':
      "import { a } from '../alpha/private.ts';\nexport const x = a;\n",
  };
  const root = repo(files);
  assert.equal(go(root, ['--init-baseline']).code, 0);
  const path = join(root, 'check-modules.baseline.json');
  const b = JSON.parse(readFileSync(path, 'utf8'));
  assert.deepEqual(b, {
    'module-deep-import': { 'app/server/modules/gamma/bad.ts': 1 },
    'module-undeclared-dependency': { 'app/server/modules/gamma/bad.ts': 1 },
  });
  assert.equal(go(root).code, 0, text(go(root)));
  assert.match(go(root).out[0], /baseline 2 → 2/);
  // one more break in the same file fails
  writeFileSync(
    join(root, 'app/server/modules/gamma/bad.ts'),
    "import { a } from '../alpha/private.ts';\nimport { a as b } from '../alpha/private.ts';\n",
  );
  assert.equal(go(root).code, 1);
  // a fixed break leaves the baseline stale
  writeFileSync(join(root, 'app/server/modules/gamma/bad.ts'), 'export const x = 1;\n');
  const stale = go(root);
  assert.equal(stale.code, 1);
  assert.match(
    text(stale),
    /allows 1 in app\/server\/modules\/gamma\/bad\.ts, 0 left\. Good: run glassyard-check-modules/,
  );
  assert.equal(go(root, ['--shrink']).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {});
  assert.equal(go(root).code, 0);
  // --shrink never adds: a new break is reported and not written
  writeFileSync(
    join(root, 'app/server/modules/gamma/bad.ts'),
    "import { a } from '../alpha/private.ts';\n",
  );
  const again = go(root, ['--shrink']);
  assert.equal(again.code, 1);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {});
  // --init-baseline refuses when one exists
  assert.equal(go(root, ['--init-baseline']).code, 1);
});

test('baseline: a zero rule cannot be listed, and a raise against the merge base fails', () => {
  const root = repo({}, { git: true });
  writeFileSync(
    join(root, 'check-modules.baseline.json'),
    JSON.stringify({ 'module-unowned-file': { 'app/server/x.ts': 1 } }),
  );
  assert.match(
    text(go(root)),
    /module-unowned-file cannot be listed in the baseline \(R8 must stay at zero\)/,
  );
  // committed baseline with one break; the branch raises it
  const bad = "import { a } from '../alpha/private.ts';\nexport const x = a;\n";
  const r2 = repo(
    {
      'app/server/modules/gamma/bad.ts': bad,
      'check-modules.baseline.json': JSON.stringify({
        'module-deep-import': { 'app/server/modules/gamma/bad.ts': 1 },
        'module-undeclared-dependency': { 'app/server/modules/gamma/bad.ts': 1 },
      }),
    },
    { git: true },
  );
  assert.equal(go(r2).code, 0, text(go(r2)));
  writeFileSync(
    join(r2, 'app/server/modules/gamma/bad.ts'),
    bad + bad.replace('const x', 'const y'),
  );
  writeFileSync(
    join(r2, 'check-modules.baseline.json'),
    JSON.stringify({
      'module-deep-import': { 'app/server/modules/gamma/bad.ts': 2 },
      'module-undeclared-dependency': { 'app/server/modules/gamma/bad.ts': 1 },
    }),
  );
  assert.match(
    text(go(r2)),
    /module-deep-import in app\/server\/modules\/gamma\/bad\.ts grew from 1 to 2/,
  );
});

test('baseline: a renamed file keeps its count; renamed and raised fails', () => {
  const bad = "import { a } from '../alpha/private.ts';\nexport const x = a;\n";
  const listed = (f) =>
    JSON.stringify({
      'module-deep-import': { [f]: 1 },
      'module-undeclared-dependency': { [f]: 1 },
    });
  const start = 'app/server/modules/gamma/bad.ts';
  const setup = () =>
    repo({ [start]: bad, 'check-modules.baseline.json': listed(start) }, { git: true });
  const root = setup();
  assert.equal(go(root).code, 0, text(go(root)));
  git(root, 'mv', start, 'app/server/modules/gamma/renamed.ts');
  const next = 'app/server/modules/gamma/renamed.ts';
  writeFileSync(join(root, 'check-modules.baseline.json'), listed(next));
  assert.equal(go(root).code, 0, text(go(root)));
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'rename');
  assert.equal(go(root).code, 0, text(go(root)));
  // renamed and raised
  const root2 = setup();
  git(root2, 'mv', start, next);
  writeFileSync(join(root2, next), `${bad}import { a as c } from '../alpha/private.ts';\n`);
  writeFileSync(
    join(root2, 'check-modules.baseline.json'),
    JSON.stringify({
      'module-deep-import': { [next]: 2 },
      'module-undeclared-dependency': { [next]: 2 },
    }),
  );
  const out = text(go(root2));
  assert.equal(go(root2).code, 1);
  assert.match(out, /grew from 1 to 2/);
  // without rename following the same move would have failed: a new key with no old path is "was 0"
  const root3 = setup();
  writeFileSync(join(root3, 'app/server/modules/gamma/other.ts'), bad);
  writeFileSync(
    join(root3, 'check-modules.baseline.json'),
    JSON.stringify({
      'module-deep-import': { 'app/server/modules/gamma/other.ts': 1, [start]: 1 },
      'module-undeclared-dependency': { [start]: 1, 'app/server/modules/gamma/other.ts': 1 },
    }),
  );
  assert.match(text(go(root3)), /grew from 0 to 1/);
});

// 10
test('comments, strings, template literals and regex literals never produce edges', () => {
  const body = [
    "// import { a } from '../alpha/private.ts';",
    "/* import { a } from '../alpha/private.ts'; */",
    'export const s = "import { a } from \'../alpha/private.ts\'";',
    "export const t = `import('../alpha/private.ts')`;",
    'export const r = /^import x from/;',
    '',
  ].join('\n');
  assert.equal(go(repo({ 'app/server/modules/gamma/x.ts': body })).code, 0);
});

// 11
test('--write-map is deterministic; the default run fails on a stale map', () => {
  const root = repo({ [CONFIG]: JSON.stringify(config({ map: 'MODULES.md' })) });
  assert.match(text(go(root)), /MODULES\.md is stale/);
  assert.equal(go(root, ['--write-map']).code, 0);
  const first = readFileSync(join(root, 'MODULES.md'), 'utf8');
  assert.equal(go(root).code, 0, text(go(root)));
  go(root, ['--write-map']);
  assert.equal(readFileSync(join(root, 'MODULES.md'), 'utf8'), first);
  assert.match(first, /^# Modules/);
  assert.match(first, /\| 0 \| alpha \| none \| none \|/);
  assert.match(first, /## beta[\s\S]*Owned infra: `app\/server\/infra\/thing\/\*\*`/);
  assert.match(first, /Entries: `index\.ts` \(1: b\)/);
  writeFileSync(
    join(root, 'app/server/modules/alpha/module.json'),
    JSON.stringify(manifest('alpha', { tables: ['widgets'], summary: 'changed' })),
  );
  assert.match(text(go(root)), /MODULES\.md is stale/);
  assert.deepEqual(
    exportedNames(
      "export { a as b, type C } from './x';\nexport const d = 1;\nexport type E = 1;\nexport * from './y';\n",
    ),
    ['*', 'C', 'b', 'd', 'E'].sort(),
  );
});

test('--entry-names prints exactly the names outside files import, per file, with type-only marked', () => {
  const root = repo({
    'app/server/modules/alpha/more.ts': 'export const m = 1;\nexport type T = 1;\n',
    'app/server/modules/alpha/index.ts':
      "export { a } from './private.ts';\nexport { m } from './more.ts';\nexport type { T } from './more.ts';\n",
    'app/server/modules/beta/index.ts':
      "import { a, m } from '../alpha/index.ts';\nimport type { T } from '../alpha/index.ts';\nimport { t } from '../../infra/thing/x.ts';\nexport const b = [a, m, t];\nexport type TT = T;\n",
  });
  const r = go(root, ['--entry-names', 'alpha']);
  assert.equal(r.code, 0);
  assert.deepEqual(r.out, ['app/server/modules/alpha/index.ts: type T, a, m']);
  // a type-only importer alone
  const t = repo({
    'app/server/modules/beta/index.ts':
      "import type { a } from '../alpha/index.ts';\nexport type B = typeof a;\n",
    'app/server/compose.ts': 'export const c = 1;\n',
    'app/server/cloud.ts': 'export const cl = 1;\n',
    'app/server/modules/gamma/index.ts':
      "import type { a } from '../alpha/index.ts';\nimport { b } from '../beta/index.ts';\nexport const g = b;\nexport type A = typeof a;\n",
    'app/server/modules/gamma/module.json': JSON.stringify(
      manifest('gamma', { dependsOn: ['alpha', 'beta'] }),
    ),
  });
  assert.deepEqual(go(t, ['--entry-names', 'alpha']).out, [
    'app/server/modules/alpha/index.ts: type a',
  ]);
  assert.deepEqual(
    entryNames(loadConfig(CONFIG, { repoRoot: t }), 'alpha').map((e) => e.names),
    [['type a']],
  );
  assert.equal(go(root, ['--entry-names', 'nope']).code, 2);
});

// 12
test('every rule has a message with its fix sentence', () => {
  const samples = [
    [
      'R1',
      { 'app/server/modules/beta/x.ts': "import { a } from '../alpha/private.ts';\n" },
      /Import it from `[^`]+index\.ts` \(add a named export there if it is missing\), or move this code into `alpha`\./,
    ],
    [
      'R7',
      { 'app/server/modules/alpha/p.ts': "import { rig } from '../../testing/rig.ts';\n" },
      /Move the shared part out of the rig, or inject it\./,
    ],
    [
      'R10',
      { 'app/server/modules/alpha/own.ts': "import { a } from './index.ts';\n" },
      /import the file directly, never the module's own index \(load order\)\./,
    ],
    [
      'R23',
      { 'app/server/modules/alpha/c.ts': "import { c } from '../../compose.ts';\n" },
      /take the value as an argument of create<Name>Module, or move the type to the kernel\./,
    ],
    [
      'R6',
      { 'app/server/kernel/k.ts': "import { a } from '../modules/alpha/index.ts';\n" },
      /Move `[^`]+` into the kernel \(or lib\), or keep this code in a module\./,
    ],
    [
      'R8',
      { 'app/server/stray.ts': 'export const s = 1;\n' },
      /or to the config's `below` if it is generic\./,
    ],
    [
      'R26',
      { 'app/server/modules/alpha/repositories/y.ts': "import { s } from '../service.ts';\n" },
      /Repositories hold SQL only and call nothing above them: move the shared type to lib or `alpha\/repositories\/`\./,
    ],
    [
      'R24',
      {
        'app/server/modules/alpha/repositories/d.ts':
          'export const d = (t: string) => `SELECT id FROM ${t}`;\n',
      },
      /list the file in `dynamicTables` with the tables it may name and why\./,
    ],
  ];
  for (const [id, files, re] of samples) {
    const out = text(go(repo(files)));
    assert.ok(out.includes(` ${id} ${RULES[id].slug}: `), `${id}\n${out}`);
    assert.match(out, re, id);
  }
});

// 13
test('the exports resolve from a consumer: types, schema, bin, and a tsc fixture', () => {
  const kit = join(HERE, '..', '..');
  const pkg = JSON.parse(readFileSync(join(kit, 'package.json'), 'utf8'));
  assert.equal(pkg.bin['glassyard-check-modules'], './scripts/checks/check-modules.mjs');
  assert.deepEqual(pkg.exports['./checks/types'], {
    types: './scripts/checks/types.d.mts',
    default: './scripts/checks/types.mjs',
  });
  assert.equal(
    pkg.exports['./checks/module-manifest.schema.json'],
    './scripts/checks/module-manifest.schema.json',
  );
  const keys = Object.keys(pkg.exports);
  assert.ok(keys.indexOf('./checks/types') < keys.indexOf('./checks/*'));
  const consumer = mkdtempSync(join(tmpdir(), 'cm-consumer-'));
  roots.push(consumer);
  const at = join(consumer, 'node_modules/@glassyard/ui');
  mkdirSync(join(at, 'scripts'), { recursive: true });
  cpSync(join(kit, 'scripts/checks'), join(at, 'scripts/checks'), { recursive: true });
  writeFileSync(join(at, 'package.json'), JSON.stringify(pkg));
  writeFileSync(join(consumer, 'package.json'), '{"type":"module"}');
  const node = (code) =>
    execFileSync(
      process.execPath,
      ['--no-experimental-strip-types', '--input-type=module', '-e', code],
      { cwd: consumer, encoding: 'utf8' },
    );
  assert.equal(
    node(
      "const m = await import('@glassyard/ui/checks/types'); console.log(Object.keys(m).length)",
    ).trim(),
    '0',
  );
  assert.equal(
    node(
      "import { createRequire } from 'node:module'; const p = createRequire(import.meta.url).resolve('@glassyard/ui/checks/module-manifest.schema.json'); console.log(p.endsWith('module-manifest.schema.json'))",
    ).trim(),
    'true',
  );
  assert.equal(
    node(
      "const m = await import('@glassyard/ui/checks/check-modules'); console.log(typeof m.run)",
    ).trim(),
    'function',
  );
  // tsc: the type import compiles, and a wrong field does not
  const tsc = join(kit, '..', '..', 'node_modules/.bin/tsc');
  writeFileSync(
    join(consumer, 'ok.ts'),
    "import type { ModuleManifest, ModulesConfig } from '@glassyard/ui/checks/types';\nexport const m: ModuleManifest = { name: 'a', summary: '', specs: [], dependsOn: [], paths: [], ai: { safe: [], model: [] }, tables: [], routes: [], settings: [], ui: [] };\nexport const c = {} as ModulesConfig;\n",
  );
  const flags = [
    '--noEmit',
    '--module',
    'nodenext',
    '--moduleResolution',
    'nodenext',
    '--target',
    'es2022',
    '--strict',
    '--skipLibCheck',
  ];
  execFileSync(tsc, [...flags, 'ok.ts'], { cwd: consumer, stdio: 'pipe' });
  writeFileSync(
    join(consumer, 'bad.ts'),
    "import type { ModuleManifest } from '@glassyard/ui/checks/types';\nexport const m: ModuleManifest = { name: 1 } as unknown as ModuleManifest;\nexport const n: ModuleManifest['nope'] = 1;\n",
  );
  assert.throws(() => execFileSync(tsc, [...flags, 'bad.ts'], { cwd: consumer, stdio: 'pipe' }));
});

test('the schema, the validator and the types name the same manifest and config fields', () => {
  const dir = HERE;
  const schema = JSON.parse(readFileSync(join(dir, 'module-manifest.schema.json'), 'utf8'));
  assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(MANIFEST_KEYS).sort());
  assert.deepEqual([...schema.required].sort(), [...MANIFEST_REQUIRED].sort());
  const dts = readFileSync(join(dir, 'types.d.mts'), 'utf8');
  for (const k of Object.keys(MANIFEST_KEYS))
    assert.ok(
      dts.includes(`${k === '$schema' ? '$schema' : k}?: `) || dts.includes(`  ${k}: `),
      `types: ${k}`,
    );
  for (const k of CONFIG_KEYS)
    assert.ok(dts.includes(`  ${k}?: `) || dts.includes(`  ${k}: `), `types: ${k}`);
  for (const k of CONFIG_REQUIRED) assert.ok(dts.includes(`  ${k}: `), `required in types: ${k}`);
});

test('a bad manifest is reported (R0), a bad config exits 2, and a missing --config exits 2', () => {
  const r = repo({
    'app/server/modules/alpha/module.json': JSON.stringify({
      ...manifest('alpha'),
      extra: 1,
      name: 'wrong',
    }),
  });
  const out = text(go(r));
  assert.match(out, /R0 module-manifest-invalid: unknown field "extra"/);
  assert.match(out, /name "wrong" must equal its folder "alpha"/);
  assert.equal(run(['--config', 'nope.json'], { cwd: r }).code, 2);
  assert.equal(run([], { cwd: r }).code, 2);
  assert.equal(run(ARGS, { cwd: repo({ [CONFIG]: '{"root":"app"}' }) }).code, 2);
});

test('--touched lists the modules a diff touches and the modules that depend on them', () => {
  const root = repo({}, { git: true });
  writeFileSync(join(root, 'app/server/modules/alpha/private.ts'), 'export const a = 2;\n');
  const r = go(root, ['--touched', 'HEAD']);
  assert.deepEqual(JSON.parse(r.out[0]), { touched: ['alpha'], dependents: ['beta', 'gamma'] });
});

test('--init-baseline refuses when the branch started from a committed baseline, even if the file was deleted', () => {
  const root = repo(
    {
      'check-modules.baseline.json': '{}',
      'app/server/modules/gamma/bad.ts': "import { a } from '../alpha/private.ts';\n",
    },
    { git: true },
  );
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  rmSync(join(root, 'check-modules.baseline.json'));
  const r = go(root, ['--init-baseline']);
  assert.equal(r.code, 1);
  assert.match(text(r), /exists: it only shrinks/);
  assert.equal(existsSync(join(root, 'check-modules.baseline.json')), false);
});

test('output is sorted in plain code-unit order, not by locale', () => {
  const root = repo({
    'app/server/modules/alpha/Zed.ts': 'export const z = 1;\n',
    'app/server/modules/alpha/aaa.ts': 'export const a = 1;\n',
    'app/server/compose.ts':
      "import { z } from './modules/alpha/Zed.ts';\nimport { a } from './modules/alpha/aaa.ts';\nexport const c = [z, a];\n",
  });
  const files = go(root, ['--entry-names', 'alpha']).out.map((l) => l.split(':')[0]);
  assert.deepEqual(files, [...files].sort());
  assert.ok(
    files.indexOf('app/server/modules/alpha/Zed.ts') <
      files.indexOf('app/server/modules/alpha/aaa.ts'),
  );
});

test('--touched counts both sides of a rename, and a ref is never read as an option', () => {
  const root = repo({}, { git: true });
  git(root, 'mv', 'app/server/modules/alpha/private.ts', 'app/server/modules/gamma/private.ts');
  const r = go(root, ['--touched', 'HEAD']);
  assert.equal(r.code, 0, text(r));
  assert.deepEqual(JSON.parse(r.out[0]).touched, ['alpha', 'gamma']);
  const bad = go(root, ['--touched', '--output=pwned.txt']);
  assert.equal(bad.code, 2);
  assert.equal(existsSync(join(root, 'pwned.txt')), false);
});

test('--json gives each file its class and the module graph', () => {
  const j = JSON.parse(go(repo(), ['--json']).out[0]);
  assert.equal(j.files['app/server/modules/alpha/private.ts'], 'module');
  assert.equal(j.files['app/server/infra/thing/x.ts'], 'infra');
  assert.equal(j.files['app/server/testing/rig.ts'], 'testing');
  assert.equal(j.files['app/server/modules/alpha/service.test.ts'], 'tests');
  assert.equal(j.files['app/server/kernel/k.ts'], 'shared');
  assert.equal(j.files['app/server/compose.ts'], 'open');
  assert.equal(j.files['app/server/infra/generic/g.ts'], 'below');
  assert.deepEqual(j.modules.gamma, { rank: 2, folder: 'app/server/modules/gamma', moved: true });
});

// speed
test('speed: a 1,800-file fixture checks well inside the budget', () => {
  const files = {};
  for (let i = 0; i < 1800; i++)
    files[`app/server/modules/alpha/gen/f${i}.ts`] =
      `import { a } from '../private.ts';\nimport { x${i === 0 ? 0 : i - 1} } from './f${i === 0 ? 0 : i - 1}.ts';\nexport const x${i} = a + ${i}; // export const q = 'SELECT id FROM widgets';\n`;
  files['app/server/modules/alpha/gen/f0.ts'] =
    "import { a } from '../private.ts';\nexport const x0 = a;\nexport const x1799 = 1;\n";
  const root = repo(files);
  const t = performance.now();
  const r = go(root);
  const ms = performance.now() - t;
  assert.equal(r.code, 0, text(r).slice(0, 400));
  assert.ok(ms < 5000, `${ms.toFixed(0)} ms`);
  console.log(`# 1,806 files: ${ms.toFixed(0)} ms`);
});

test('--ai-lists reports a manifest with no "ai" (R0) instead of crashing', () => {
  const { ai: _ai, ...bare } = manifest('alpha', { tables: ['widgets'] });
  const root = repo({ 'app/server/modules/alpha/module.json': bare });
  assert.doesNotThrow(() => go(root, ['--ai-lists']));
  assert.match(text(go(root)), /R0 module-manifest-invalid: .*ai/);
});

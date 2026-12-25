import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import {
  bumpApp,
  exportClashes,
  releaseFacts,
  rewritePins,
  tarballUrl,
  updateLock,
} from './kit-bump.mjs';
import { mergeWithRetry, supersededPulls } from './kit-bump-prs.mjs';

/* The tests need several releases, and the kit's older ones carry its old name (Glasswork, @apps/*). So
   four of them are repacked under today's name in a temporary folder. */
const RELEASES = mkdtempSync(join(tmpdir(), 'kit-releases-'));
after(() => rmSync(RELEASES, { recursive: true, force: true }));
for (const version of ['1.0.4', '1.0.5', '1.0.6', '1.0.72'])
  for (const name of ['ui', 'colors']) {
    const old = new URL(`../releases/apps-${name}-${version}.tgz`, import.meta.url).pathname;
    const dir = mkdtempSync(join(RELEASES, 'x-'));
    execFileSync('tar', ['-xzf', old, '-C', dir]);
    const manifest = join(dir, 'package/package.json');
    writeFileSync(
      manifest,
      readFileSync(manifest, 'utf8')
        .replaceAll('glasswork-ui/main/releases/apps-', 'glassyard/main/releases/glassyard-')
        .replaceAll('@apps/', '@glassyard/')
        .replaceAll('"glasswork-', '"glassyard-'),
    );
    execFileSync('tar', [
      '-czf',
      join(RELEASES, `glassyard-${name}-${version}.tgz`),
      '-C',
      dir,
      'package',
    ]);
  }

test('rewritePins moves both packages and reports the old versions', () => {
  const { text, from } = rewritePins(
    `"${tarballUrl('ui', '1.0.2')}" "${tarballUrl('colors', '1.0.2')}" "other.tgz"`,
    '1.0.5',
  );
  assert.deepEqual(from, ['1.0.2']);
  assert.equal(
    text,
    `"${tarballUrl('ui', '1.0.5')}" "${tarballUrl('colors', '1.0.5')}" "other.tgz"`,
  );
});

test('bumpApp rewrites manifests and the lockfile from the release tarballs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kit-bump-test-'));
  try {
    const old = {
      ui: releaseFacts(RELEASES, 'ui', '1.0.4'),
      colors: releaseFacts(RELEASES, 'colors', '1.0.4'),
    };
    const deps = {
      '@glassyard/colors': tarballUrl('colors', '1.0.4'),
      '@glassyard/ui': tarballUrl('ui', '1.0.4'),
    };
    writeFileSync(
      join(dir, 'package.json'),
      `${JSON.stringify({ name: 'app', dependencies: deps }, null, 2)}\n`,
    );
    mkdirSync(join(dir, 'node_modules', 'x'), { recursive: true });
    writeFileSync(
      join(dir, 'node_modules', 'x', 'package.json'),
      JSON.stringify({ dependencies: deps }),
    );
    const lock = {
      name: 'app',
      lockfileVersion: 3,
      packages: {
        '': { name: 'app', dependencies: deps },
        'node_modules/@glassyard/colors': {
          version: '1.0.4',
          resolved: tarballUrl('colors', '1.0.4'),
          integrity: old.colors.integrity,
          license: old.colors.license,
        },
        'node_modules/@glassyard/ui': {
          version: '1.0.4',
          resolved: tarballUrl('ui', '1.0.4'),
          integrity: old.ui.integrity,
          license: old.ui.license,
          dependencies: old.ui.dependencies,
          peerDependencies: old.ui.peerDependencies,
        },
      },
    };
    writeFileSync(join(dir, 'package-lock.json'), `${JSON.stringify(lock, null, 2)}\n`);

    const report = bumpApp(dir, '1.0.5', RELEASES);
    assert.deepEqual(report.from, ['1.0.4']);
    assert.deepEqual(report.files.toSorted(), ['package-lock.json', 'package.json']);
    assert.equal(report.needsInstall, false);

    const fresh = releaseFacts(RELEASES, 'ui', '1.0.5');
    const after = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'));
    assert.equal(after.packages['node_modules/@glassyard/ui'].version, '1.0.5');
    assert.equal(after.packages['node_modules/@glassyard/ui'].integrity, fresh.integrity);
    assert.equal(
      after.packages['node_modules/@glassyard/ui'].dependencies['@glassyard/colors'],
      tarballUrl('colors', '1.0.5'),
    );
    assert.equal(after.packages[''].dependencies['@glassyard/ui'], tarballUrl('ui', '1.0.5'));
    // node_modules is never touched.
    assert.match(readFileSync(join(dir, 'node_modules', 'x', 'package.json'), 'utf8'), /1\.0\.4/);
    // A second run changes nothing.
    assert.deepEqual(bumpApp(dir, '1.0.5', RELEASES).files, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the lockfile learns the commands a release adds, or npm never links them', () => {
  const ui = releaseFacts(RELEASES, 'ui', '1.0.72');
  const entry = { version: '1.0.71', resolved: tarballUrl('ui', '1.0.71'), bin: { gone: 'x' } };
  updateLock({ packages: { 'node_modules/@glassyard/ui': entry } }, { ui });
  assert.equal(entry.bin['glassyard-check-imports'], 'scripts/checks/check-imports.mjs');
  assert.equal(entry.bin.gone, undefined);
});

test('an app without the kit is left alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kit-bump-test-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{"name":"plain"}\n');
    const report = bumpApp(dir, '1.0.5', RELEASES);
    assert.deepEqual(report, {
      from: [],
      to: '1.0.5',
      files: [],
      lockfiles: [],
      needsInstall: false,
      clashes: [],
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a new kit export that the app also star-exports is reported as a clash', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kit-bump-test-'));
  try {
    const deps = {
      '@glassyard/colors': tarballUrl('colors', '1.0.5'),
      '@glassyard/ui': tarballUrl('ui', '1.0.5'),
    };
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'app', dependencies: deps }));
    mkdirSync(join(dir, 'src', 'ui'), { recursive: true });
    writeFileSync(
      join(dir, 'src', 'ui', 'index.ts'),
      "export * from '@glassyard/ui';\nexport * from './own';\n",
    );
    writeFileSync(
      join(dir, 'src', 'ui', 'own.tsx'),
      'export function PointerPredict() {}\nexport const Unrelated = 1;\n',
    );
    const report = bumpApp(dir, '1.0.6', RELEASES);
    assert.deepEqual(report.clashes, ['PointerPredict']);
    assert.deepEqual(exportClashes(dir, RELEASES, ['1.0.6'], '1.0.6'), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeWithRetry retries a moved base, updating the branch and using the new head', async () => {
  const calls = [];
  let merges = 0;
  const call = async (method, path, body) => {
    calls.push([method, path, body]);
    if (path.endsWith('/merge') && ++merges < 3)
      throw new Error(`PUT ${path}: 405 Base branch was modified. Review and try the merge again.`);
    if (method === 'GET') return { head: { sha: `sha${merges}` } };
    return { merged: true };
  };
  const out = await mergeWithRetry(call, 'o/r', 7, 'sha0', { wait: async () => {} });
  assert.deepEqual(out, { merged: true });
  const mergeShas = calls.filter(([, p]) => p.endsWith('/merge')).map(([, , b]) => b.sha);
  assert.deepEqual(mergeShas, ['sha0', 'sha1', 'sha2']);
  assert.ok(calls.some(([, p]) => p.endsWith('/update-branch')));
});

const alwaysMoved = async () => {
  throw new Error('PUT x: 405 Base branch was modified.');
};
const kitPr = (number, ref) => ({ number, head: { ref } });

test('mergeWithRetry gives up after its tries and on non-retriable errors', async () => {
  await assert.rejects(
    mergeWithRetry(alwaysMoved, 'o/r', 1, 's', { tries: 2, wait: async () => {} }),
  );
  let n = 0;
  const forbidden = async () => {
    n++;
    throw new Error('PUT x: 403 Forbidden');
  };
  await assert.rejects(mergeWithRetry(forbidden, 'o/r', 1, 's', { wait: async () => {} }));
  assert.equal(n, 1);
});

test('supersededPulls picks only older kit bumps', () => {
  const got = supersededPulls(
    [
      kitPr(1, 'kit/v1.0.13'),
      kitPr(2, 'kit/v1.0.25'),
      kitPr(3, 'kit/v1.0.30'),
      kitPr(4, 'feature/x'),
    ],
    '1.0.25',
  );
  assert.deepEqual(
    got.map((p) => p.number),
    [1],
  );
});

test('a changed peer dependency needs an install too', () => {
  const facts = (peer) => ({
    ui: { version: '2.0.0', integrity: 'x', peerDependencies: { react: peer } },
  });
  const lock = () => ({
    packages: {
      'node_modules/@glassyard/ui': {
        version: '1.0.0',
        resolved: tarballUrl('ui', '1.0.0'),
        peerDependencies: { react: '19.0.0' },
      },
    },
  });
  assert.equal(updateLock(lock(), facts('19.0.0')), false);
  assert.equal(updateLock(lock(), facts('20.0.0')), true);
});

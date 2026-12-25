// check-kit-versions: one release, one version, on every line.
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mismatches, versionLines } from './check-kit-versions.mjs';

const lines = (over = {}) =>
  [
    'packages/colors version',
    'packages/ui version',
    'packages/ui -> @glassyard/colors',
    'base-app -> @glassyard/ui',
    'base-app -> @glassyard/colors',
    'package-lock packages/ui',
  ].map((k) => [k, over[k] ?? '1.0.32']);

test('agreeing lines pass', () => {
  assert.deepEqual(mismatches(lines()), []);
});

test('a ui -> colors dependency left behind fails', () => {
  const bad = mismatches(lines({ 'packages/ui -> @glassyard/colors': '1.0.31' }));
  assert.equal(bad.length, 1);
  assert.match(bad[0], /packages\/ui -> @glassyard\/colors is 1\.0\.31, want 1\.0\.32/);
});

test('base-app pins bumped without the lockfile fail', () => {
  const bad = mismatches(lines({ 'package-lock packages/ui': '1.0.31' }));
  assert.equal(bad.length, 1);
});

test('a missing line fails', () => {
  const bad = mismatches(
    lines().map(([k, v]) => [k, k === 'base-app -> @glassyard/ui' ? undefined : v]),
  );
  assert.deepEqual(bad, ['base-app -> @glassyard/ui is missing, want 1.0.32']);
});

test('this repo agrees with itself', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  assert.deepEqual(mismatches(versionLines(root)), []);
});

test('no packages/ui version at all fails, even if every line is missing', () => {
  assert.ok(
    mismatches([
      ['packages/ui version', undefined],
      ['base-app -> @glassyard/ui', undefined],
    ]).length > 0,
  );
});

// glasswork-checks.json: where it is found and how its entries match (review of kit 1.0.58).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readConfig } from './config.mjs';

function repo(files) {
  const root = mkdtempSync(join(tmpdir(), 'gw-checks-'));
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(root, f, '..'), { recursive: true });
    writeFileSync(join(root, f), text);
  }
  return root;
}

const cfg = JSON.stringify({
  colours: { allow: [{ path: '^hub/public/art\\.svg$', why: 'artwork' }] },
  pages: { pageDirs: ['core/home'] },
});

test('no file: nothing added', () => {
  const r = readConfig(repo({ 'package.json': '{}' }));
  assert.deepEqual(r.colours.allow, []);
  assert.deepEqual(r.pages.pageDirs, []);
});

test('an allow entry matches from the repo root and from the app folder', () => {
  const root = repo({
    'package.json': '{"workspaces":["hub"]}',
    'glasswork-checks.json': cfg,
    'hub/package.json': '{}',
  });
  const [atRoot] = readConfig(root).colours.allow;
  assert.equal(atRoot.path.test('hub/public/art.svg'), true);
  const [inApp] = readConfig(join(root, 'hub')).colours.allow;
  assert.equal(inApp.path.test('public/art.svg'), true);
  assert.equal(inApp.path.test('public/other.svg'), false);
  assert.deepEqual(readConfig(join(root, 'hub')).pages.pageDirs, ['core/home']);
});

test('a parent that is not a workspace root is never read', () => {
  const root = repo({ 'glasswork-checks.json': cfg, 'app/package.json': '{}' });
  assert.deepEqual(readConfig(join(root, 'app')).colours.allow, []);
});

test('a bad file names itself', () => {
  assert.throws(
    () => readConfig(repo({ 'glasswork-checks.json': '{' })),
    /glasswork-checks\.json: not valid JSON/,
  );
  const bad = JSON.stringify({ colours: { allow: [{ path: '(', why: 'x' }] } });
  assert.throws(() => readConfig(repo({ 'glasswork-checks.json': bad })), /not a valid regex/);
  const noWhy = JSON.stringify({ colours: { allow: [{ path: 'x' }] } });
  assert.throws(
    () => readConfig(repo({ 'glasswork-checks.json': noWhy })),
    /needs a path and a why/,
  );
});

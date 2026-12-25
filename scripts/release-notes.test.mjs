import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notesFor, problems } from './release-notes.mjs';

const log = (body, version = '2.0.0') =>
  `# Changelog\n\n## ${version}\n\n${body}\n\n## 1.9.0\n\nOld.\n`;
const good = '- The database client says which package to install when one is missing.';

test('a version is ready when its own notes come first', () => {
  assert.deepEqual(problems(log(good), '2.0.0'), []);
  assert.equal(notesFor(log(good), '2.0.0'), good);
});

test('a version with no notes, thin notes or notes in the wrong place is refused', () => {
  assert.match(problems(log(good), '2.1.0')[0], /no section for 2\.1\.0/);
  assert.match(problems(log('Fixes.'), '2.0.0')[0], /almost nothing/);
  const buried = `# Changelog\n\n## 1.9.0\n\n${good}\n\n## 2.0.0\n\n${good}\n`;
  assert.match(problems(buried, '2.0.0')[0], /not the first section/);
});

test('notes a stranger should not read are refused, wherever they are', () => {
  for (const line of [
    'Asked for by George on Friday.',
    'Fixes the tiles in Home OS.',
    'Follows #158 and is ready.',
    'Adds approval links (G4).',
    'No app of ours used it.',
    'Write to someone@example.com for help.',
    'See https://claude.ai/code/project for why.',
  ])
    assert.equal(problems(log(`${good}\n- ${line}`), '2.0.0').length, 1, line);
  assert.deepEqual(
    problems(log(`${good}\n- See https://github.com/George-595/glassyard.`), '2.0.0'),
    [],
  );
});

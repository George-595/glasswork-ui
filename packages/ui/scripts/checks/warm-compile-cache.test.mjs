import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'warm-compile-cache.mjs');
const root = mkdtempSync(join(tmpdir(), 'warm-cache-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** Warms an app whose server/main.ts is `source`, as a build with a real database in its variables would. */
function warm(name, source, args = [], cache = true) {
  const cwd = join(root, name);
  mkdirSync(join(cwd, 'server'), { recursive: true });
  writeFileSync(join(cwd, 'package.json'), '{"type":"module"}');
  writeFileSync(join(cwd, 'server/main.ts'), source);
  const { NODE_COMPILE_CACHE: _, ...rest } = process.env;
  const env = { ...rest, DATABASE_URL: 'postgres://real.example/db' };
  if (cache) env.NODE_COMPILE_CACHE = join(cwd, 'cache');
  const ran = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env, encoding: 'utf8' });
  const files = existsSync(join(cwd, 'cache'))
    ? readdirSync(join(cwd, 'cache'), { recursive: true })
    : [];
  return { cwd, status: ran.status, said: ran.stdout + ran.stderr, files };
}

const SERVER = `
import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';
const seen = (line: string): void => appendFileSync('seen.txt', line + '\\n');
seen(String(process.env.DATABASE_URL));
createServer((req, res) => { seen(String(req.url)); res.end('ok'); }).listen(Number(process.env.API_PORT));
process.on('SIGTERM', () => process.exit(0));
`;

test('fills the cache from a run of the server, on an in-memory database, and asks for the pages', () => {
  const app = warm('good', SERVER, ['/hub', '/stock']);
  assert.equal(app.status, 0, app.said);
  assert.match(app.said, /compile cache: filled/);
  assert.ok(app.files.length > 1, 'cache files were written');
  const seen = readFileSync(join(app.cwd, 'seen.txt'), 'utf8').trim().split('\n');
  assert.deepEqual(seen, ['sqlite::memory:', '/api/health', '/hub', '/stock']);
});

test('a server that does not start warns and does not fail the build', () => {
  const app = warm('broken', 'process.exit(3);');
  assert.equal(app.status, 0);
  assert.match(app.said, /not filled.*stopped before it was healthy/);
});

test('without NODE_COMPILE_CACHE it says so and does not fail the build', () => {
  const app = warm('unset', SERVER, [], false);
  assert.equal(app.status, 0);
  assert.match(app.said, /NODE_COMPILE_CACHE is not set/);
});

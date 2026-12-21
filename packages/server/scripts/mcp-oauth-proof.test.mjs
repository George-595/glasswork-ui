import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CLIENT_ID, parseArgs, runProof } from './mcp-oauth-proof.mjs';

const script = fileURLToPath(new URL('./mcp-oauth-proof.mjs', import.meta.url));
const good = [
  '--base',
  'http://127.0.0.1:3000/',
  '--email',
  'a@example.test',
  '--password',
  'pw',
  '--read',
  'list_things',
  '--write',
  'rename_thing',
];

test('parses the contract: defaults, the origin of --base, JSON inputs, --flag=value', () => {
  const o = parseArgs([...good, '--write-input', '{"id":"1"}', '--cap=admin', '--enable']);
  assert.equal(o.base, 'http://127.0.0.1:3000');
  assert.equal(o.origin, 'http://127.0.0.1:3000');
  assert.equal(o.clientId, DEFAULT_CLIENT_ID);
  assert.deepEqual(o.writeInput, { id: '1' });
  assert.deepEqual(o.readInput, {});
  assert.equal(o.cap, 'admin');
  assert.equal(o.enable, true);
});

test('takes the password from the environment, and refuses a missing or bad argument', () => {
  const noPassword = good.filter((_, i) => i !== 4 && i !== 5);
  assert.equal(parseArgs(noPassword, { PROOF_PASSWORD: 'env' }).password, 'env');
  assert.throws(() => parseArgs(noPassword, {}), /--password is required/);
  assert.throws(() => parseArgs(good.slice(2)), /--base is required/);
  assert.throws(() => parseArgs([...good, '--bogus', 'x']), /unknown option: --bogus/);
  assert.throws(() => parseArgs([...good, 'stray']), /unexpected argument/);
  assert.throws(
    () => parseArgs([...good, '--write-input', '[1]']),
    /--write-input must be a JSON object/,
  );
  assert.throws(
    () => parseArgs([...good, '--write-input', '{nope']),
    /--write-input must be a JSON object/,
  );
  assert.throws(() => parseArgs(['--base', 'ftp://x', ...good.slice(2)]), /http: or https:/);
  assert.throws(() => parseArgs([...good, '--cap']), /--cap needs a value/);
});

test('--help prints the usage and exits 0; a bad call prints it and exits 2', () => {
  const help = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--write-input/);
  const bad = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--base is required/);
});

test('a run against an app that answers nothing right fails at the first step and prints no secret', async () => {
  const lines = [];
  const failed = await runProof(parseArgs([...good, '--password', 'hunter2-secret']), {
    fetch: async () => new Response('{}', { status: 404 }),
    log: (l) => lines.push(l),
  });
  assert.equal(failed, 1);
  assert.match(lines[0], /^FAIL\s+404\s+sign in/);
  assert.match(lines.at(-1), /^FAIL\s+1 of 1 steps/);
  assert.ok(!lines.join('\n').includes('hunter2-secret'));
});

test('an unreachable app is a failed run, not a crash', async () => {
  const lines = [];
  const failed = await runProof(parseArgs(good), {
    fetch: async () => {
      throw new Error('connect ECONNREFUSED');
    },
    log: (l) => lines.push(l),
  });
  assert.equal(failed, 1);
  assert.match(lines[0], /ECONNREFUSED/);
});

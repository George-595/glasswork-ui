import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { silentLogger } from '../log/logger.ts';
import { watchProcess } from './process.ts';

/* watchProcess in a child process: it writes one line and does not change Node's exit. */

const dir = mkdtempSync(join(tmpdir(), 'watch-process-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));

function run(body: string, release?: string) {
  const file = join(dir, `${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(
    file,
    `import { createLogger } from ${JSON.stringify(here('../log/logger.ts'))};
import { watchProcess } from ${JSON.stringify(here('./process.ts'))};
watchProcess(createLogger(), { root: ${JSON.stringify(dir)}, release: ${JSON.stringify(release ?? null)} });
${body}`,
  );
  return spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 20_000 });
}

describe('watchProcess', () => {
  it('writes one line for a throw and the process still exits with the default code 1', () => {
    const r = run(
      "setTimeout(() => { throw new TypeError('secret value for ada@example.test'); }, 0);",
      'rel-1',
    );
    expect(r.status).toBe(1);
    const lines = r.stdout.trim().split('\n');
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0] ?? '');
    expect(line).toMatchObject({
      level: 'error',
      msg: 'process crashed',
      origin: 'uncaughtException',
      errorType: 'TypeError',
      release: 'rel-1',
    });
    expect(line.fingerprint).toMatch(/^[0-9a-f]{32}$/);
    expect(r.stdout).not.toContain('secret value');
    expect(r.stdout).not.toContain('ada@');
    expect(r.stderr).toContain('TypeError'); // Node's own report is untouched
  });

  it('sees an unhandled rejection (Node 24 throws it)', () => {
    const r = run("Promise.reject(new RangeError('later'));");
    expect(r.status).toBe(1);
    const lines = r.stdout.trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      origin: 'unhandledRejection',
      errorType: 'RangeError',
    });
  });

  it('the unsubscribe removes the listener', () => {
    const before = process.listenerCount('uncaughtExceptionMonitor');
    const off = watchProcess(silentLogger);
    expect(process.listenerCount('uncaughtExceptionMonitor')).toBe(before + 1);
    off();
    expect(process.listenerCount('uncaughtExceptionMonitor')).toBe(before);
  });

  it('does not write for a clean exit', () => {
    const r = run('console.error("fine");');
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });
});

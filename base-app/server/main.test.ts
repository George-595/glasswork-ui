/* The production entry (`server/main.ts`, what the Docker image and `npm start` run) asks for the security
   headers on every response: a real process each time, so what is proved is the entry itself. */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const MAIN = join(import.meta.dirname, 'main.ts');
const MINIMAL = "default-src 'none'; frame-ancestors 'none'";

let child: ChildProcess | undefined;
let dir: string | undefined;
afterEach(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const gone = new Promise((resolve) => child?.once('exit', resolve));
    child.kill('SIGKILL');
    await gone;
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

/** `main.ts` listening, on a scratch SQLite file; the base of its address. */
async function serve(env: Record<string, string>): Promise<string> {
  dir = mkdtempSync(join(tmpdir(), 'app-main-'));
  const port = await freePort();
  const started = spawn(process.execPath, [MAIN], {
    env: {
      PATH: process.env.PATH ?? '',
      DATABASE_URL: `sqlite:${join(dir, 'app.sqlite')}`,
      UPLOADS_DIR: join(dir, 'uploads'),
      API_PORT: String(port),
      SSR_MODE: 'off',
      SERVE_DIST: 'false',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child = started;
  let out = '';
  await new Promise<void>((resolve, reject) => {
    const read = (chunk: Buffer) => {
      out += chunk.toString();
      if (out.includes('"listening"')) resolve();
    };
    started.stdout.on('data', read);
    started.stderr.on('data', read);
    started.once('exit', () => reject(new Error(`exited early: ${out}`)));
  });
  return `http://127.0.0.1:${port}`;
}

const PRODUCTION = {
  NODE_ENV: 'production',
  ADMIN_EMAIL: 'admin@example.test',
  ADMIN_PASSWORD: 'a-long-production-password',
  APP_BASE_URL: 'https://app.example.org',
  MAIL_TRANSPORT: 'log',
};

describe('the production entry', () => {
  it('sends the security headers on API answers, refusals and 404s', async () => {
    const base = await serve(PRODUCTION);
    for (const [path, status] of [
      ['/api/health', 200],
      ['/api/users', 401],
      ['/api/nothing', 404],
    ] as const) {
      const res = await fetch(`${base}${path}`);
      expect([path, res.status]).toEqual([path, status]);
      expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('permissions-policy')).toContain('microphone=()');
      expect(res.headers.get('content-security-policy')).toBe(MINIMAL);
    }
  });

  it('promises no TLS where cookies are not Secure (plain http)', async () => {
    const base = await serve({ ...PRODUCTION, COOKIE_SECURE: 'false' });
    const res = await fetch(`${base}/api/health`);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('strict-transport-security')).toBeNull();
  });

  it('leaves development as it was', async () => {
    const base = await serve({});
    const res = await fetch(`${base}/api/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('strict-transport-security')).toBeNull();
    expect(res.headers.get('content-security-policy')).toBeNull();
  });
});

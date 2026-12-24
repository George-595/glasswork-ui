#!/usr/bin/env node
/* warm-compile-cache: fill Node's compile cache while an app's image is built, so a container that has been asleep
   starts without compiling every module again.

     glasswork-warm-compile-cache [page ...]   (from the folder that holds server/main.ts; the page defaults to /)

   Set NODE_COMPILE_CACHE to a folder in the image, and NODE_COMPILE_CACHE_PORTABLE=1 so that any user can read it, in
   the Dockerfile's last stage: after `npm ci` (npm would fill it with itself) and after the app's files are in place.

   It starts the real server on an empty in-memory database, waits until it is healthy, asks for each page so the
   server render is compiled too, and stops it: Node writes the cache as it exits. The Postgres driver is imported only
   when there is a Postgres to talk to, so it is loaded on its own.

   The cache is only a head start. An image without it works and starts as slowly as before, so this warns and never
   fails a build. */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';

const LIMIT_MS = 30_000;
const LOAD_PG = `import('pg').catch((e) => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; })`;
const pages = process.argv.length > 2 ? process.argv.slice(2) : ['/'];

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

const port = String(await freePort());
const origin = `http://127.0.0.1:${port}`;

/* Only these, never the build's own variables: one of them could name a real database. */
const env = {
  PATH: process.env.PATH,
  NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE,
  NODE_COMPILE_CACHE_PORTABLE: process.env.NODE_COMPILE_CACHE_PORTABLE ?? '1',
  NODE_ENV: 'production',
  DATABASE_URL: 'sqlite::memory:',
  API_HOST: '127.0.0.1',
  API_PORT: port,
  APP_BASE_URL: origin,
  PUBLIC_HOSTS: '127.0.0.1',
  COOKIE_SECURE: 'false',
  MAIL_TRANSPORT: 'log',
  LOG_LEVEL: 'error',
  ADMIN_EMAIL: 'warm@example.test',
  ADMIN_PASSWORD: `${randomUUID()}-Aa1`,
};

async function run(args, work) {
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'inherit', 'inherit'] });
  const exited = once(child, 'exit');
  const limit = setTimeout(() => child.kill('SIGKILL'), LIMIT_MS);
  try {
    await work?.(child);
    const [code] = await exited;
    if (code !== 0) throw new Error(`node ${args[0]} ended with ${code ?? 'a signal'}`);
  } finally {
    clearTimeout(limit);
    child.kill('SIGKILL');
  }
}

async function get(path) {
  const res = await fetch(origin + path, { headers: { accept: 'text/html' } });
  await res.arrayBuffer();
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
}

async function healthy(child) {
  while (child.exitCode === null && child.signalCode === null) {
    try {
      return await get('/api/health');
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error('the server stopped before it was healthy');
}

try {
  if (!env.NODE_COMPILE_CACHE) throw new Error('NODE_COMPILE_CACHE is not set');
  await run(['server/main.ts'], async (child) => {
    await healthy(child);
    for (const page of pages) await get(page);
    child.kill('SIGTERM');
  });
  await run(['--eval', LOAD_PG]);
  console.log('compile cache: filled');
} catch (err) {
  console.warn(`compile cache: not filled, so the app starts more slowly. ${err.message}`);
}

#!/usr/bin/env node
// public-check — proves the public packages work in an app that is not ours.
//
//   node scripts/public-check.mjs            # offline, against this repo's node_modules (npm run verify)
//   node scripts/public-check.mjs --fresh    # npm installs the tarballs into a new folder outside the repo
//   node scripts/public-check.mjs --fresh --pm pnpm --out node_modules/.public   # built apart, so two can run at once
//
// The app is the code in each package's README.npm.md, so the first thing a stranger pastes is what
// is tested: its types, a Vite build, a server render in plain Node, every entry, and the server
// answering a page and an agent. It all runs twice: with the packages installed one by one, and with only
// `glassyard`, which brings them in. The database example runs on SQLite, and on a real Postgres and
// MySQL too when TEST_POSTGRES_URL and TEST_MYSQL_URL name an empty database. A fresh app stays in the system's temporary folder, to look at.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL, build, NAMES, npmName, pack, packed } from './public-build.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fresh = process.argv.includes('--fresh');
const pmAt = process.argv.indexOf('--pm');
const outAt = process.argv.indexOf('--out');
const pm = pmAt > 0 ? process.argv[pmAt + 1] : 'npm';

/** The first fenced block of `lang` in a README. */
export function snippet(markdown, lang) {
  const found = new RegExp(`^\`\`\`${lang}\\n([\\s\\S]*?)^\`\`\``, 'm').exec(markdown);
  if (!found) throw new Error(`no ${lang} example in the README`);
  return found[1];
}

const run = (cwd, cmd, args) =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const node = (cwd, code) => run(cwd, process.execPath, ['--input-type=module', '-e', code]).trim();
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const manifestOf = (out, name) => readJson(join(out, name, 'package.json'));

/** The databases to try. Each run needs its example's table gone, so each URL names a throwaway one. */
const DATABASES = {
  SQLite: 'sqlite::memory:',
  Postgres: process.env.TEST_POSTGRES_URL,
  MySQL: process.env.TEST_MYSQL_URL,
};
const servers = Object.entries(DATABASES).some(([name, url]) => name !== 'SQLite' && url);

function packageJson(out, only) {
  const root = readJson(join(ROOT, 'package.json')).devDependencies;
  const react = readJson(join(ROOT, 'packages/ui/package.json')).peerDependencies;
  const file = (name) => `file:${join(out, packed(name, manifestOf(out, name).version))}`;
  const ours = Object.fromEntries(only.map((name) => [npmName(name), file(name)]));
  // the packages name each other by version, which npm cannot find before the first publish
  const within = Object.fromEntries(NAMES.map((name) => [npmName(name), file(name)]));
  const dev = [
    '@types/node',
    '@types/react',
    '@types/react-dom',
    '@vitejs/plugin-react',
    'typescript',
    'vite',
  ];
  return {
    name: 'stranger',
    private: true,
    type: 'module',
    dependencies: { ...ours, ...react },
    devDependencies: Object.fromEntries(dev.map((name) => [name, root[name]])),
    overrides: Object.fromEntries(
      Object.keys(within).map((name) => [name, name in ours ? `$${name}` : within[name]]),
    ),
    pnpm: { overrides: within },
  };
}

function writeApp(app, out, only) {
  mkdirSync(join(app, 'src'), { recursive: true });
  const one = only.includes(ALL);
  // with the one package, the same guides hold with `glassyard/` for `@glassyard/`
  const readme = (name) => {
    const text = readFileSync(join(out, name, 'README.md'), 'utf8');
    return one ? text.replaceAll('@glassyard/', 'glassyard/') : text;
  };
  const files = {
    'index.html':
      '<!doctype html><html lang="en"><head><title>App</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
    'src/App.tsx': snippet(readme('ui'), 'tsx'),
    'src/main.tsx':
      "import { createRoot } from 'react-dom/client';\nimport { App } from './App';\n\ncreateRoot(document.getElementById('root')!).render(<App />);\n",
    'src/colours.ts': snippet(readme('colors'), 'ts').replace('const line', 'export const line'),
    'server.ts': snippet(readme('server'), 'ts').replace(
      'listen(3000',
      'listen(Number(process.env.PORT)',
    ),
    'database.mjs': snippet(readme('server'), 'js'),
    ...(one && {
      'src/One.tsx': snippet(readme(ALL), 'tsx'),
      'one.mjs': snippet(readme(ALL), 'js'),
    }),
    // an app's own types reach the package through either name (checked by itself: server.ts has other roles)
    'register.ts': `declare module '${one ? '' : '@'}glassyard/server/register' {
  interface Register {
    role: 'cook' | 'waiter';
  }
}
import type { AppRole } from '${one ? '' : '@'}glassyard/server/register';
export const role: AppRole = 'cook';
// @ts-expect-error: not a role this app has
export const wrong: AppRole = 'pilot';
`,
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        target: 'ES2023',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        jsx: 'react-jsx',
        strict: true,
        noEmit: true,
        types: ['vite/client', 'node'],
      },
      include: ['src', 'server.ts'],
    }),
    'package.json': JSON.stringify(packageJson(out, only), null, 2),
    // our own rule holds for the test app too: nothing younger than 7 days
    '.npmrc': 'min-release-age=7\naudit=false\nfund=false\n',
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(app, name), text);
}

const bin = (app, pkg, file) => join(fresh ? app : ROOT, 'node_modules', pkg, file);

async function freePort() {
  const probe = createServer();
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  return port;
}

async function serverAnswers(app) {
  const port = await freePort();
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: app,
    env: { ...process.env, PORT: String(port), AGENT_TOKEN: 'choose-one' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    let page;
    for (let i = 0; i < 100 && !page; i++) {
      page = await fetch(`${base}/api/notes`).catch(() => undefined);
      if (!page) await new Promise((done) => setTimeout(done, 100));
    }
    const body = await page?.json();
    if (body?.notes?.[0] !== 'Buy milk')
      throw new Error(`GET /api/notes said ${JSON.stringify(body)}`);
    const ask = (method, params, token) =>
      fetch(`${base}/api/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-11-25',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
    const stranger = await ask('tools/list', {});
    if (stranger.status !== 401) throw new Error(`an agent with no token got ${stranger.status}`);
    const tools = await (await ask('tools/list', {}, 'choose-one')).json();
    if (tools.result?.tools?.[0]?.name !== 'list_notes')
      throw new Error(`tools/list said ${JSON.stringify(tools)}`);
    const args = { name: 'list_notes', arguments: {} };
    const call = await (await ask('tools/call', args, 'choose-one')).json();
    if (!JSON.stringify(call.result ?? '').includes('Buy milk'))
      throw new Error(`tools/call said ${JSON.stringify(call)}`);
  } finally {
    child.kill();
  }
}

/** The README's database example, in the app as it stands. */
function database(app, url, file = 'database.mjs') {
  return execFileSync(process.execPath, [file], {
    cwd: app,
    encoding: 'utf8',
    env: { ...process.env, DATABASE_URL: url },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** The example's tables are dropped afterwards, so a database that holds anything is refused first. */
function mustBeEmpty(app, name, url, one) {
  const tables = node(
    app,
    `import { createDbClient, introspect } from '${one ? '' : '@'}glassyard/server/db';
     const db = await createDbClient(${JSON.stringify(url)});
     console.log((await introspect(db)).map((t) => t.name).join(', '));
     await db.close();`,
  );
  if (tables)
    throw new Error(`the ${name} database is not empty (${tables}): name a throwaway one`);
}

function databases(app, one) {
  if (fresh) {
    // nobody has installed a driver yet: the error has to say which one
    for (const [url, name] of [
      ['postgres://a:b@localhost/x', 'pg'],
      ['mysql://a:b@localhost/x', 'mysql2'],
    ]) {
      let said = 'nothing';
      try {
        database(app, url);
      } catch (err) {
        said = err.stderr;
      }
      if (!said.includes(`Run: npm install ${name}`))
        throw new Error(`without ${name} it said: ${said}`);
    }
    if (servers) run(app, pm, [pm === 'npm' ? 'install' : 'add', 'pg', 'mysql2']);
  }
  for (const [name, url] of Object.entries(DATABASES)) {
    if (!url) continue;
    mustBeEmpty(app, name, url, one);
    const said = database(app, url);
    if (!/status: 'open',\s+paid: 1,\s+placed_at: '[^']+Z'/.test(said))
      throw new Error(`${name} said ${said}`);
    // leave the database as it was, for the next run
    node(
      app,
      `import { createDbClient } from '${one ? '' : '@'}glassyard/server/db';
       const db = await createDbClient(${JSON.stringify(url)});
       if (db.driver !== 'sqlite') for (const t of ['orders', 'schema_migrations']) await db.execute('DROP TABLE ' + t);
       await db.close();`,
    );
    if (one && !/ok: 1/.test(database(app, url, 'one.mjs'))) throw new Error(`${name}: no answer`);
  }
}

/** The browser build must hold no server code: a Node built-in in it is the sign. */
function noServerCode(app) {
  const dir = join(app, 'dist/assets');
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.js')))
    if (/["']node:|__vite-browser-external/.test(readFileSync(join(dir, file), 'utf8')))
      throw new Error(`dist/assets/${file} has server code in it`);
}

async function check(out, only) {
  const one = only.includes(ALL);
  const label = one ? ALL : 'one by one';
  const app = fresh ? mkdtempSync(join(tmpdir(), 'stranger-')) : join(out, one ? 'app-one' : 'app');
  const from = (name, key = '') => `${one ? '' : '@'}glassyard/${name}${key}`;
  writeApp(app, out, only);
  if (fresh) run(app, pm, ['install']);
  const tsc = (...args) => run(app, process.execPath, [bin(app, 'typescript', 'bin/tsc'), ...args]);

  const steps = {
    types: () => {
      tsc('-p', '.');
      const alone = JSON.parse(readFileSync(join(app, 'tsconfig.json'), 'utf8'));
      writeFileSync(
        join(app, 'tsconfig.register.json'),
        JSON.stringify({ ...alone, include: ['register.ts'] }),
      );
      tsc('-p', 'tsconfig.register.json');
    },
    'browser build': () => {
      const log = run(app, process.execPath, [bin(app, 'vite', 'bin/vite.js'), 'build']);
      const css = readdirSync(join(app, 'dist/assets')).filter((f) => f.endsWith('.css'));
      if (!css.length) throw new Error(`no stylesheet came out:\n${log}`);
      const text = css.map((f) => readFileSync(join(app, 'dist/assets', f), 'utf8')).join('');
      if (!text.includes('.ui-app')) throw new Error('the stylesheet is not in the build');
      noServerCode(app);
    },
    'every entry in plain Node': () => {
      for (const name of NAMES)
        for (const [key, value] of Object.entries(manifestOf(out, name).exports))
          if (value.default) node(app, `await import('${from(name, key.slice(1))}')`);
    },
    'server render': () => {
      const html = node(
        app,
        `import { createElement as h } from 'react';
         import { renderToString } from 'react-dom/server';
         import { Button } from '${from('ui')}';
         console.log(renderToString(h(Button, { variant: 'primary' }, 'New order')));`,
      );
      if (!/<button[^>]*>.*New order/s.test(html)) throw new Error(`rendered ${html}`);
    },
    'a page and an agent': () => serverAnswers(app),
    [`the database example on ${Object.keys(DATABASES)
      .filter((name) => DATABASES[name])
      .join(', ')}`]: () => databases(app, one),
  };
  let failed = false;
  for (const [name, step] of Object.entries(steps))
    try {
      await step();
      console.log(`  ok    ${label}: ${name}`);
    } catch (err) {
      failed = true;
      console.error(`  FAIL  ${label}: ${name}\n${err.stdout ?? ''}${err.stderr ?? err.message}`);
    }
  if (fresh) console.log(`        (${app})`);
  return !failed;
}

async function main() {
  const out = await build(outAt > 0 ? resolve(process.argv[outAt + 1]) : undefined);
  pack(out);
  const results = [];
  for (const only of [NAMES, [ALL]]) results.push(await check(out, only));
  const where = fresh ? `a fresh ${pm} install` : 'this repo';
  if (results.includes(false)) {
    console.error(`public-check: the public packages do not work in ${where}.`);
    process.exit(1);
  }
  console.log(`public-check: ${[...NAMES, ALL].map(npmName).join(', ')} work in ${where}.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

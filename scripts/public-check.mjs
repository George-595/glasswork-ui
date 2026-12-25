#!/usr/bin/env node
// public-check — proves the public packages work in an app that is not ours.
//
//   node scripts/public-check.mjs            # offline, against this repo's node_modules (npm run verify)
//   node scripts/public-check.mjs --fresh    # npm installs the tarballs into a new folder outside the repo
//   node scripts/public-check.mjs --fresh --pm pnpm
//
// The app is the code in each package's README.npm.md, so the first thing a stranger pastes is what
// is tested: its types, a Vite build, a server render in plain Node, every entry, and the server
// answering a page and an agent. A fresh app stays in the system's temporary folder, to look at.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, NAMES, SCOPE } from './public-build.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fresh = process.argv.includes('--fresh');
const pmAt = process.argv.indexOf('--pm');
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

function packageJson(out) {
  const root = readJson(join(ROOT, 'package.json')).devDependencies;
  const react = readJson(join(ROOT, 'packages/ui/package.json')).peerDependencies;
  const ours = Object.fromEntries(
    NAMES.map((name) => {
      const file = `${SCOPE.slice(1)}-${name}-${manifestOf(out, name).version}.tgz`;
      return [`${SCOPE}/${name}`, `file:${join(out, file)}`];
    }),
  );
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
    // ui names colors by version, which npm cannot find before the first publish
    overrides: { [`${SCOPE}/colors`]: `$${SCOPE}/colors` },
    pnpm: { overrides: { [`${SCOPE}/colors`]: ours[`${SCOPE}/colors`] } },
  };
}

function writeApp(app, out) {
  mkdirSync(join(app, 'src'), { recursive: true });
  const readme = (name) => readFileSync(join(out, name, 'README.md'), 'utf8');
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
    'package.json': JSON.stringify(packageJson(out), null, 2),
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

async function main() {
  const out = await build();
  for (const name of NAMES)
    run(join(out, name), 'npm', ['pack', '--silent', '--pack-destination', out]);
  const app = fresh ? mkdtempSync(join(tmpdir(), 'stranger-')) : join(out, 'app');
  writeApp(app, out);
  if (fresh) run(app, pm, ['install']);

  const steps = {
    types: () => run(app, process.execPath, [bin(app, 'typescript', 'bin/tsc'), '-p', '.']),
    'browser build': () => {
      const log = run(app, process.execPath, [bin(app, 'vite', 'bin/vite.js'), 'build']);
      const css = readdirSync(join(app, 'dist/assets')).filter((f) => f.endsWith('.css'));
      if (!css.length) throw new Error(`no stylesheet came out:\n${log}`);
    },
    'every entry in plain Node': () => {
      for (const name of NAMES)
        for (const [key, value] of Object.entries(manifestOf(out, name).exports))
          if (value.default)
            node(app, `await import(${JSON.stringify(`${SCOPE}/${name}${key.slice(1)}`)})`);
    },
    'server render': () => {
      const html = node(
        app,
        `import { createElement as h } from 'react';
         import { renderToString } from 'react-dom/server';
         import { Button } from '${SCOPE}/ui';
         console.log(renderToString(h(Button, { variant: 'primary' }, 'New order')));`,
      );
      if (!/<button[^>]*>.*New order/s.test(html)) throw new Error(`rendered ${html}`);
    },
    'a page and an agent': () => serverAnswers(app),
  };
  let failed = false;
  for (const [name, step] of Object.entries(steps))
    try {
      await step();
      console.log(`  ok    ${name}`);
    } catch (err) {
      failed = true;
      console.error(`  FAIL  ${name}\n${err.stdout ?? ''}${err.stderr ?? err.message}`);
    }
  const where = fresh ? `a fresh ${pm} install (${app})` : 'this repo';
  if (failed) {
    console.error(`public-check: the public packages do not work in ${where}.`);
    process.exit(1);
  }
  console.log(`public-check: ${NAMES.map((n) => `${SCOPE}/${n}`).join(', ')} work in ${where}.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

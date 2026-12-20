// shot.mjs: sign in as a dev account and screenshot routes at phone size (Playwright; preinstalled in cloud sessions).
//   node .claude/skills/verify/shot.mjs <email> <out-dir> <route>...   (BASE_URL to point elsewhere)
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [email, out, ...routes] = process.argv.slice(2);
const base = process.env.BASE_URL ?? 'http://127.0.0.1:5173';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
const p = await ctx.newPage();
await p.goto(`${base}/`);
const r = await p.evaluate(
  async ([e]) =>
    (
      await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: e, password: 'adminpassword' }),
      })
    ).status,
  [email],
);
console.log('login', r);
for (const route of routes) {
  await p.goto(base + route, { waitUntil: 'networkidle' });
  const f = `${out}/${route.replace(/\W+/g, '_') || 'home'}.png`;
  await p.screenshot({ path: f, fullPage: true });
  console.log('wrote', f);
}
await b.close();

// plan-targets — the crowded floor plan in a real browser: every marker button in view must keep a
// part of itself that no other button, lock or card covers: 24 by 24 px for a mouse, 44 by 44 for
// a finger. Runs axe's target-size rule too. jsdom has no layout, so this cannot be a unit test.
//
//   npm run dev                              # in one terminal
//   node scripts/plan-targets.mjs            # in another; BASE_URL points it elsewhere
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { fullChrome } from './browser.mjs';

const require = createRequire(import.meta.url);
const BASE = (process.env.BASE_URL ?? 'http://127.0.0.1:5173').replace(/\/+$/, '');
const EMAIL = process.env.A11Y_EMAIL ?? 'admin@example.test';
const PASSWORD = process.env.A11Y_PASSWORD ?? 'adminpassword';
const axe = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

/** In the page: what is wrong with the targets under `root`. */
function measure({ root, least }) {
  const view = document.querySelector(root);
  const shown = (el) =>
    getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).opacity !== '0';
  const buttons = [...view.querySelectorAll('.ui-plan-markers > button')].filter(shown);
  const covers = [
    ...buttons,
    ...view.querySelectorAll('[data-lock]'),
    ...view.querySelectorAll('[data-callout]'),
  ].filter(shown);
  const bad = [];
  for (const button of buttons) {
    const r = button.getBoundingClientRect();
    const box = button.closest('.ui-plan-markers').getBoundingClientRect();
    const others = covers.filter((c) => c !== button).map((c) => c.getBoundingClientRect());
    // the largest free square, in whole px
    const wide = Math.round(r.width);
    let row = Array.from({ length: wide + 1 }, () => 0);
    let best = 0;
    for (let y = 0; y < Math.round(r.height); y++) {
      const next = Array.from({ length: wide + 1 }, () => 0);
      for (let x = 0; x < wide; x++) {
        const px = r.left + x + 0.5;
        const py = r.top + y + 0.5;
        const inside = (o) => px > o.left && px < o.right && py > o.top && py < o.bottom;
        if (!inside(box) || others.some(inside)) continue;
        next[x + 1] = 1 + Math.min(next[x], row[x], row[x + 1]);
        best = Math.max(best, next[x + 1]);
      }
      row = next;
    }
    if (best < least) bad.push(`${button.getAttribute('aria-label')}: ${best} px of ${wide} free`);
  }
  return { buttons: buttons.length, bad };
}

const exe = fullChrome();
const browser = await chromium.launch({
  ...(exe ? { executablePath: exe } : {}),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
let failed = 0;
try {
  for (const [name, options, least] of [
    ['desktop', { viewport: { width: 1280, height: 900 } }, 24],
    ['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, 44],
  ]) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    await page.addInitScript(() =>
      Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 }),
    );
    await page.goto(`${BASE}/`);
    await page.evaluate(
      (body) =>
        fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
        }),
      JSON.stringify({ email: EMAIL, password: PASSWORD }),
    );
    await page.goto(`${BASE}/kit`, { waitUntil: 'networkidle' });
    await page.getByRole('switch', { name: 'Forty more devices' }).click({ timeout: 90_000 });
    await page.getByRole('switch', { name: 'Live states' }).click();

    const check = async (what, root) => {
      await page.locator(root).first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(1500);
      const { buttons, bad } = await page.evaluate(measure, { root, least });
      await page.evaluate(axe);
      const small = await page.evaluate(async (selector) => {
        const r = await window.axe.run(document.querySelector(selector), {
          runOnly: { type: 'rule', values: ['target-size'] },
        });
        return r.violations.flatMap((v) =>
          v.nodes.map((n) => `${n.target.join(' ')}: ${n.any[0]?.message ?? v.help}`),
        );
      }, root);
      const wrong = bad.length + small.length + (buttons === 0 ? 1 : 0);
      failed += wrong;
      console.log(
        `${wrong ? 'FAIL' : 'ok  '} ${name} ${what}: ${buttons} buttons, ${bad.length} under ${least} px, ${small.length} axe target-size`,
      );
      for (const line of [...bad, ...small].slice(0, 6)) console.log(`       ${line}`);
    };
    await check('2D', '.ui-plan-view');
    await page.getByRole('button', { name: 'Zoom out' }).first().click();
    await check('2D zoomed out', '.ui-plan-view');
    await page.getByRole('switch', { name: 'Show 3D' }).click();
    // the scene draws only once it is in view
    await page.locator('.ui-plan-scene').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.locator('canvas.ui-plan-canvas').waitFor({ timeout: 60_000 });
    await check('3D', '.ui-plan-scene');
    await context.close();
  }
} finally {
  await browser.close();
}
console.log(failed ? `\n${failed} target(s) too small` : '\nEvery target is big enough');
process.exit(failed ? 1 : 0);

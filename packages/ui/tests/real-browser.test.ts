// @vitest-environment node
/* What jsdom cannot say: which element a real pointer's click lands on, what a cover really hides,
   and whether a style change starts a transition. Needs a browser (`npm run browsers`). */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { headlessShell } from '../scripts/chrome-clones.mjs';

const pkg = resolve(import.meta.dirname, '..');
let dir = '';
let url = '';

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ui-real-browser-'));
  await build({
    root: pkg,
    configFile: false,
    // vitest runs with NODE_ENV=test, which would compile the development JSX against production React
    oxc: { jsx: { runtime: 'automatic', development: false } },
    logLevel: 'warn',
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      outDir: dir,
      // the package marks its modules free of side effects; this entry's whole job is one
      rolldownOptions: { treeshake: { moduleSideEffects: true } },
      lib: {
        entry: join(pkg, 'tests/fixture/real-browser-entry.tsx'),
        formats: ['iife'],
        name: 'page',
        fileName: () => 'page.js',
      },
    },
  });
  execFileSync(process.execPath, [join(pkg, 'scripts/build-css.mjs'), join(dir, 'styles.css')]);
  writeFileSync(
    join(dir, 'index.html'),
    `<!doctype html><html lang="en-GB" data-theme="light" data-skin="glass"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>page</title>
<link rel="stylesheet" href="styles.css"></head><body><div id="root"></div><script src="page.js"></script></body></html>`,
  );
  url = pathToFileURL(join(dir, 'index.html')).href;
}, 120_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function open(touch: boolean, run: (page: Page) => Promise<void>) {
  const exe = headlessShell();
  const browser = await chromium.launch(exe ? { executablePath: exe } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 700 }, hasTouch: touch });
    await page.goto(url);
    await page.locator('.ui-frost-glass').waitFor();
    await run(page);
  } finally {
    await browser.close();
  }
}

const show = (page: Page) => page.getByRole('button', { name: 'Show picture' });
const hide = (page: Page) => page.getByRole('button', { name: 'Hide picture' });

describe('FrostReveal under a real pointer', () => {
  it('shows on a mouse click on Show', async () => {
    await open(false, async (page) => {
      await show(page).click();
      expect(await show(page).count()).toBe(0);
      expect(await hide(page).count()).toBe(1);
    });
  });

  it('still shows when the mouse wipes most of it clear', async () => {
    await open(false, async (page) => {
      const box = await page.locator('.ui-frost-glass').boundingBox();
      if (!box) throw new Error('no glass');
      await page.mouse.move(box.x + 5, box.y + 5);
      await page.mouse.down();
      for (let row = 0; row < 8; row++) {
        const y = box.y + (box.height * (row + 0.5)) / 8;
        for (let column = 0; column < 8; column++)
          await page.mouse.move(box.x + (box.width * (column + 0.5)) / 8, y);
      }
      await page.mouse.up();
      await hide(page).waitFor();
      expect(await show(page).count()).toBe(0);
    });
  });

  it('shows on a tap on Show', async () => {
    await open(true, async (page) => {
      await show(page).tap();
      expect(await hide(page).count()).toBe(1);
    });
  });

  it('lets nothing of what it covers through on a touch screen, and blurs nothing', async () => {
    await open(true, async (page) => {
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
      const glass = page.locator('.ui-frost-glass');
      expect(await glass.evaluate((el) => getComputedStyle(el).backdropFilter)).toBe('none');
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
        // the covered picture painted two very different ways: the pixels on screen must not differ
        const shot = async (paint: string) => {
          await page.evaluate((p) => {
            (document.getElementById('secret') as HTMLElement).style.background = p;
          }, paint);
          await page.waitForTimeout(200);
          return page.locator('.ui-frost').screenshot({ animations: 'disabled' });
        };
        const one = await shot('white');
        const other = await shot('repeating-linear-gradient(90deg, black 0 12px, lime 12px 24px)');
        expect(one.equals(other)).toBe(true);
        // the control: with the cover taken away the same two do differ
        await glass.evaluate((el) => {
          (el as HTMLElement).style.visibility = 'hidden';
        });
        expect((await shot('white')).equals(await shot('black'))).toBe(false);
        await glass.evaluate((el) => {
          (el as HTMLElement).style.visibility = '';
        });
      }
    });
  });
});

describe('a light/dark switch in a browser', () => {
  const started = (page: Page, flip: string) =>
    page.evaluate(async (how) => {
      let n = 0;
      const count = () => n++;
      document.addEventListener('transitionrun', count, true);
      const root = document.documentElement;
      if (how === 'button')
        (document.querySelector('[aria-label^="Switch to"]') as HTMLElement).click();
      else root.setAttribute('data-theme', root.dataset.theme === 'dark' ? 'light' : 'dark');
      await new Promise((r) => setTimeout(r, 600));
      document.removeEventListener('transitionrun', count, true);
      return { n, held: root.hasAttribute('data-theme-switching') };
    }, flip);

  it('starts no transition, from the button or from the attribute alone', async () => {
    await open(false, async (page) => {
      await page.waitForTimeout(300);
      expect(await started(page, 'button')).toEqual({ n: 0, held: false });
      expect(await started(page, 'attribute')).toEqual({ n: 0, held: false });
      // the control: a colour change that is not a mode switch does transition
      const other = await page.evaluate(async () => {
        let n = 0;
        document.addEventListener('transitionrun', () => n++, true);
        for (const el of document.querySelectorAll<HTMLElement>('.transition-colors'))
          el.style.color = 'transparent';
        await new Promise((r) => setTimeout(r, 100));
        return n;
      });
      expect(other).toBeGreaterThan(0);
    });
  });
});

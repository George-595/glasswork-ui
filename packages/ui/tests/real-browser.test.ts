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

async function open(
  touch: boolean,
  run: (page: Page) => Promise<void>,
  { hash = '', ready = '.ui-frost-glass' } = {},
) {
  const exe = headlessShell();
  const browser = await chromium.launch(exe ? { executablePath: exe } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 700 }, hasTouch: touch });
    await page.goto(url + hash);
    await page.locator(ready).waitFor();
    await run(page);
  } finally {
    await browser.close();
  }
}

/** The largest difference between two screenshots in any channel of any pixel, 0 to 255. */
const furthest = (page: Page, one: Buffer, other: Buffer) =>
  page.evaluate(
    async (shots) => {
      const pixels = async (png: string) => {
        const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
        const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, image.width, image.height).data;
      };
      const [a, b] = await Promise.all(shots.map(pixels));
      if (!a || !b || a.length !== b.length) return 255;
      return a.reduce((most, v, i) => Math.max(most, Math.abs(v - (b[i] ?? 0))), 0);
    },
    [one.toString('base64'), other.toString('base64')],
  );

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
      const looks = ['enterprise', 'glass'].flatMap((skin) => [
        { skin, theme: 'light' },
        { skin, theme: 'dark' },
      ]);
      for (const look of looks) {
        // on the element, after the page has set its own: glass is the skin whose surfaces let light through
        await page.evaluate((l) => Object.assign(document.documentElement.dataset, l), look);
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
        // one step of 255 is the browser rounding a repaint: it covers whole rows, never the stripes
        expect(await furthest(page, one, other)).toBeLessThanOrEqual(1);
        // the control: with the cover taken away the same two do differ
        await glass.evaluate((el) => {
          (el as HTMLElement).style.visibility = 'hidden';
        });
        expect(await furthest(page, await shot('white'), await shot('black'))).toBeGreaterThan(200);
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

/* George, 24 Dec 2026, on his iPhone's home screen: the breadcrumbs sat under the top bar. The app
   scrolled a column of a fixed height, and there the bar shrank by most of the safe area. */
describe('the phone top bar in an app that scrolls a column', () => {
  it('keeps its height, so the breadcrumbs start below its controls', async () => {
    await open(
      true,
      async (page) => {
        const cdp = await page.context().newCDPSession(page);
        for (const top of [0, 59]) {
          await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top } });
          const at = await page.evaluate(() => {
            const box = (q: string) =>
              (document.querySelector(q) as Element).getBoundingClientRect();
            return {
              menu: box('.ui-topbar-menu').top,
              controls: box('.ui-topbar-menu').bottom,
              crumbs: box('.ui-shell-crumbs').top,
            };
          });
          expect(at.menu).toBeGreaterThanOrEqual(top);
          expect(at.crumbs).toBeGreaterThanOrEqual(at.controls);
        }
      },
      { hash: '#shell', ready: '.ui-shell-crumbs' },
    );
  });
});

/* A touch screen's 48px minimum replaced the tab's own width as the least it may shrink to, so four
   tabs squeezed onto a phone and their names ran over each other (Dec 2026). */
describe('tabs wider than the screen', () => {
  for (const touch of [false, true])
    it(`keep room for their names and scroll (${touch ? 'touch' : 'mouse'})`, async () => {
      await open(
        touch,
        async (page) => {
          const at = await page.evaluate(() => ({
            cut: [...document.querySelectorAll('.ui-tab')]
              .filter((t) => t.scrollWidth > t.clientWidth)
              .map((t) => t.textContent),
            scrolls: [...document.querySelectorAll('.ui-tablist')].map(
              (l) => l.scrollWidth > l.clientWidth,
            ),
          }));
          expect(at).toEqual({ cut: [], scrolls: [true] });
        },
        { hash: '#tabs', ready: '.ui-tablist' },
      );
    });
});

/* 25 Dec 2026, on an iPhone: a car tapped far down a long list opened its dialog at the top of the page,
   off the screen. Safari's fault cannot be drawn by Chromium, so this holds what makes it harmless: while
   the dialog is open the document's top is the screen's top, and nothing behind has moved. */
describe('a dialog opened far down a long page on an iPhone', () => {
  it('covers the screen, holds the page still, and gives the scroll position back', async () => {
    await open(
      true,
      async (page) => {
        await page.evaluate(() => {
          const supports = CSS.supports.bind(CSS) as (...a: string[]) => boolean;
          CSS.supports = (...a: string[]) => a[0] === '-webkit-touch-callout' || supports(...a);
          window.scrollTo(0, 6000);
        });
        const item = page.getByRole('button', { name: 'Item 80', exact: true });
        const where = () =>
          page.evaluate(() => ({
            scrolled: window.scrollY,
            item: [...document.querySelectorAll('button')]
              .find((b) => b.textContent === 'Item 80')
              ?.getBoundingClientRect().top,
          }));
        const before = await where();
        expect(before.scrolled).toBe(6000);
        await item.tap();
        await page.waitForTimeout(400);
        expect(await where()).toEqual({ scrolled: 0, item: before.item });
        const panel = await page.evaluate(() => {
          const box = (document.querySelector('dialog') as Element).getBoundingClientRect();
          const body = document.querySelector('.ui-dialog-body') as Element;
          window.scrollTo(0, 500); // nothing behind can be scrolled
          // WebKit closes the panel to its title when the body's basis is zero
          const basis = getComputedStyle(body).flexBasis;
          return {
            top: box.top,
            bottom: box.bottom,
            body: body.clientHeight,
            basis,
            y: window.scrollY,
          };
        });
        expect(panel.top).toBeGreaterThanOrEqual(0);
        expect(panel.bottom).toBeLessThanOrEqual(700);
        expect(panel.body).toBeGreaterThan(400);
        expect(panel.basis).toBe('auto');
        expect(panel.y).toBe(0);
        await page.getByRole('button', { name: 'Close' }).tap();
        await page.waitForTimeout(200);
        expect(await where()).toEqual(before);
      },
      { hash: '#dialog', ready: '#root button:first-child' },
    );
  });
});

/* The same fault, the kit's other panels: they come from the UI SDK, whose own lock hides the root's
   overflow while the page is scrolled down. Each now holds the page as the dialog does. */
describe('a panel opened far down a long page on an iPhone', () => {
  const asIPhone = (page: Page) =>
    page.evaluate(() => {
      const supports = CSS.supports.bind(CSS) as (...a: string[]) => boolean;
      CSS.supports = (...a: string[]) => a[0] === '-webkit-touch-callout' || supports(...a);
      window.scrollTo(0, 6000);
    });
  const where = (page: Page) =>
    page.evaluate(() => ({
      scrolled: window.scrollY,
      opener: [...document.querySelectorAll('button')]
        .find((b) => b.textContent?.includes('Item 80'))
        ?.getBoundingClientRect().top,
    }));
  const opener = (page: Page) => page.getByRole('button', { name: 'Item 80', exact: true });

  for (const [hash, panel] of [
    ['#sheet', '.ui-sheet'],
    ['#side', '.ui-sheet'],
    ['#drawer', '.ui-snap-drawer'],
    ['#palette', '.ui-palette'],
  ] as const)
    it(`${hash} holds the page still and gives the scroll position back`, async () => {
      await open(
        true,
        async (page) => {
          await asIPhone(page);
          const before = await where(page);
          expect(before.scrolled).toBe(6000);
          await opener(page).tap();
          await page.waitForTimeout(700);
          expect(await where(page)).toEqual({ scrolled: 0, opener: before.opener });
          const top = await page.locator(panel).evaluate((el) => {
            window.scrollTo(0, 500); // nothing behind can be scrolled
            return el.getBoundingClientRect().top;
          });
          expect(top).toBeGreaterThanOrEqual(0);
          expect(top).toBeLessThan(700);
          expect((await where(page)).scrolled).toBe(0);
          await page.keyboard.press('Escape');
          await page.waitForTimeout(700);
          expect(await where(page)).toEqual(before);
        },
        { hash, ready: '.ui-app' },
      );
    });

  it('a command that scrolls the page is not undone when the palette has gone', async () => {
    await open(
      true,
      async (page) => {
        await asIPhone(page);
        await opener(page).tap();
        await page.waitForTimeout(700);
        await page.getByRole('option', { name: 'Go 1', exact: true }).tap();
        expect((await where(page)).scrolled).toBe(2000); // at once, not after the exit
        await page.waitForTimeout(700);
        expect((await where(page)).scrolled).toBe(2000);
      },
      { hash: '#palette', ready: '.ui-app' },
    );
  });

  it('a sheet lets the page go as it starts to close, not when its exit ends', async () => {
    await open(
      true,
      async (page) => {
        await asIPhone(page);
        await opener(page).tap();
        await page.waitForTimeout(700);
        const after = await page.evaluate(async () => {
          [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save')?.click();
          await new Promise((r) => setTimeout(r));
          return { leaving: document.querySelector('.ui-sheet') !== null, y: window.scrollY };
        });
        expect(after).toEqual({ leaving: true, y: 6000 });
      },
      { hash: '#sheet', ready: '.ui-app' },
    );
  });

  it('a drawer lowered to its peek lets the page scroll, and holds it again when raised', async () => {
    await open(
      true,
      async (page) => {
        await asIPhone(page);
        await opener(page).tap();
        await page.waitForTimeout(700);
        const handle = page.getByLabel('Resize the sheet');
        await handle.focus();
        await page.keyboard.press('Home');
        await page.waitForTimeout(700);
        expect((await where(page)).scrolled).toBe(6000);
        await page.evaluate(() => window.scrollTo(0, 5900));
        await page.keyboard.press('End');
        await page.waitForTimeout(700);
        expect((await where(page)).scrolled).toBe(0);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(700);
        expect((await where(page)).scrolled).toBe(5900);
      },
      { hash: '#drawer', ready: '.ui-app' },
    );
  });
});

/* iOS zooms the page in on a focused field whose text is under 16px, and leaves it zoomed. */
describe('the fields that take typing, on a touch screen', () => {
  it('have text of at least 16px', async () => {
    await open(
      true,
      async (page) => {
        const sizes = await page.evaluate(() =>
          [
            ...document.querySelectorAll(
              'input:not([type=range],[type=checkbox],[type=radio],[type=file],[type=hidden]), textarea, select, [role=spinbutton]',
            ),
          ].map((el) => ({
            field: el.getAttribute('aria-label') ?? el.className.toString().slice(0, 60),
            px: Number.parseFloat(getComputedStyle(el).fontSize),
          })),
        );
        expect(sizes.length).toBeGreaterThanOrEqual(15);
        expect(sizes.filter(({ px }) => px < 16)).toEqual([]);
      },
      { hash: '#fields', ready: '.ui-palette' },
    );
  });
});

describe("the phone's menu, opened far down a long page", () => {
  it('holds the page behind it still, and gives it back', async () => {
    await open(
      true,
      async (page) => {
        const y = () => page.evaluate(() => window.scrollY);
        const held = () =>
          page.evaluate(() => document.documentElement.getAttribute('data-ui-scroll-lock'));
        await page.evaluate(() => {
          const supports = CSS.supports.bind(CSS) as (...a: string[]) => boolean;
          CSS.supports = (...a: string[]) => a[0] === '-webkit-touch-callout' || supports(...a);
          window.scrollTo(0, 6000);
        });
        // not tap(): Playwright first scrolls the page to centre what it taps, though the bar is in view
        await page.touchscreen.tap(30, 28);
        await page.waitForTimeout(500);
        expect(await held()).toBe('held');
        const boxes = await page.evaluate(() =>
          ['.ui-sidebar', '.ui-topbar'].map(
            (s) => document.querySelector(s)?.getBoundingClientRect().top,
          ),
        );
        expect(boxes).toEqual([0, 0]); // menu and top bar are where they were
        await page.keyboard.press('Escape');
        await page.waitForTimeout(500);
        expect(await held()).toBeNull();
        expect(await y()).toBe(6000);
      },
      { hash: '#app', ready: '.ui-topbar' },
    );
  });

  it('starts at its top again when it was left scrolled down', async () => {
    await open(
      true,
      async (page) => {
        const top = () =>
          page.evaluate(() => document.querySelector('.ui-sidebar-body')?.scrollTop ?? -1);
        await page.touchscreen.tap(30, 28);
        await page.waitForTimeout(500);
        await page.evaluate(() => document.querySelector('.ui-sidebar-body')?.scrollTo(0, 9999));
        expect(await top()).toBeGreaterThan(300);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(500);
        await page.touchscreen.tap(30, 28);
        await page.waitForTimeout(500);
        expect(await top()).toBe(0); // the first link has the focus: it must be in view
      },
      { hash: '#app', ready: '.ui-topbar' },
    );
  });

  it('lets the wheel carry on from the end of the sidebar to the page on a desktop', async () => {
    await open(
      false,
      async (page) => {
        await page.setViewportSize({ width: 1200, height: 700 });
        await page.evaluate(() => document.querySelector('.ui-sidebar-body')?.scrollTo(0, 9999));
        await page.mouse.move(80, 300);
        await page.waitForTimeout(300);
        await page.mouse.wheel(0, 500);
        await page.waitForTimeout(500);
        expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
      },
      { hash: '#app', ready: '.ui-topbar' },
    );
  });
});

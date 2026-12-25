// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lockPageScroll, pageScrollY } from '../src/lib/scroll-lock';

const root = () => document.documentElement;
const lock = () => root().getAttribute('data-ui-scroll-lock');

describe('lockPageScroll', () => {
  afterEach(() => {
    root().removeAttribute('style');
    root().removeAttribute('data-ui-scroll-lock');
  });

  it('marks the root locked, keeping the scrollbar gutter, and unmarks it on unlock', () => {
    // jsdom's root has no width, so the window counts as wider: a classic scrollbar
    const unlock = lockPageScroll();
    expect(lock()).toBe('gutter');
    unlock();
    expect(lock()).toBeNull();
  });

  it('keeps the lock until the last of two stacked dialogs closes', () => {
    const a = lockPageScroll();
    const b = lockPageScroll();
    a();
    a(); // a second call of the same unlock does nothing
    expect(lock()).not.toBeNull();
    b();
    expect(lock()).toBeNull();
  });

  it('never touches the root inline style, which the UI SDK owns for its own lock', () => {
    root().style.overflow = 'hidden'; // a Sheet that is still closing
    const unlock = lockPageScroll();
    root().style.removeProperty('overflow'); // the Sheet finishes closing
    unlock();
    expect(root().style.overflow).toBe('');
    expect(lock()).toBeNull();
  });

  describe('on an iPhone', () => {
    const scrolled: ScrollToOptions[] = [];
    beforeEach(() => {
      scrolled.length = 0;
      vi.stubGlobal('CSS', { supports: (name: string) => name === '-webkit-touch-callout' });
      vi.stubGlobal('scrollY', 900);
      vi.stubGlobal('scrollTo', (to: ScrollToOptions) => scrolled.push(to));
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      history.replaceState(null, '', '/');
    });

    it('holds the page where it was scrolled to, once for stacked dialogs, and puts it back', () => {
      const a = lockPageScroll();
      const b = lockPageScroll();
      expect(lock()).toBe('held');
      expect(root().style.getPropertyValue('--ui-scroll-held')).toBe('-900px');
      vi.stubGlobal('scrollY', 0); // what the held page reports
      expect(pageScrollY()).toBe(900);
      a();
      expect(scrolled).toEqual([]);
      b();
      expect(lock()).toBeNull();
      expect(root().style.getPropertyValue('--ui-scroll-held')).toBe('');
      expect(scrolled).toEqual([{ left: 0, top: 900, behavior: 'instant' }]);
    });

    it('leaves the scroll alone when the dialog led to another page', () => {
      const unlock = lockPageScroll();
      history.replaceState(null, '', '/elsewhere');
      unlock();
      expect(scrolled).toEqual([]);
    });
  });

  it('is styled by the kit stylesheet: hidden overflow, no overscroll, a kept gutter', () => {
    const css = readFileSync(join(import.meta.dirname, '../src/styles/components.css'), 'utf8');
    expect(css).toMatch(
      /html\[data-ui-scroll-lock\]\s*\{[^}]*overflow:\s*hidden;[^}]*overscroll-behavior:\s*none;/,
    );
    expect(css).toMatch(
      /html\[data-ui-scroll-lock="gutter"\]\s*\{[^}]*scrollbar-gutter:\s*stable;/,
    );
  });
});

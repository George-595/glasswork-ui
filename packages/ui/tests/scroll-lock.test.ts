// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { lockPageScroll } from '../src/lib/scroll-lock';

const root = () => document.documentElement;

describe('lockPageScroll', () => {
  afterEach(() => {
    root().removeAttribute('style');
  });

  it('hides the page overflow and keeps the scrollbar gutter, so the page behind never moves', () => {
    // jsdom's root has no width, so the window counts as wider: a classic scrollbar
    const unlock = lockPageScroll();
    expect(root().style.overflow).toBe('hidden');
    expect(root().style.scrollbarGutter).toBe('stable');
    unlock();
    expect(root().style.overflow).toBe('');
    expect(root().style.scrollbarGutter).toBe('');
  });

  it('keeps the lock until the last of two stacked dialogs closes', () => {
    const a = lockPageScroll();
    const b = lockPageScroll();
    a();
    expect(root().style.overflow).toBe('hidden');
    b();
    expect(root().style.overflow).toBe('');
  });
});

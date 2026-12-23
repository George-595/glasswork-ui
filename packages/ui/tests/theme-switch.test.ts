// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { watchThemeSwitch } from '../src/theme/themeSwitch';

const root = document.documentElement;
const held = () => root.hasAttribute('data-theme-switching');
const frames = () =>
  new Promise<void>((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );

describe('a change of mode', () => {
  it('holds transitions for two frames, and not for the first paint or the same value', async () => {
    const styles = document.head.querySelectorAll('style').length;
    let observed = 0;
    const Real = window.MutationObserver;
    window.MutationObserver = class extends Real {
      constructor(report: MutationCallback) {
        super(report);
        observed++;
      }
    };
    watchThemeSwitch();
    watchThemeSwitch();
    window.MutationObserver = Real;
    expect(observed).toBe(1);

    root.setAttribute('data-theme', 'light');
    await Promise.resolve();
    expect(held()).toBe(false);
    root.setAttribute('data-theme', 'light');
    await Promise.resolve();
    expect(held()).toBe(false);

    root.setAttribute('data-theme', 'dark');
    await Promise.resolve();
    expect(held()).toBe(true);
    await frames();
    expect(held()).toBe(false);
    // no <style> added: a strict content policy would refuse it
    expect(document.head.querySelectorAll('style')).toHaveLength(styles);
  });
});

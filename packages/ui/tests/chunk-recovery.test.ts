// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChunkRecovery, isChunkLoadError } from '../src/lib/chunk-recovery';

const appReload = vi.fn<() => void>();
const { installPreloadRecovery, isLeaving, reloadForNewVersion, resetChunkRecovery } =
  createChunkRecovery({ isInApp: (href) => href.startsWith('/app'), reload: appReload });

afterEach(() => {
  resetChunkRecovery();
});

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    data,
  };
}

describe('isChunkLoadError', () => {
  it.each([
    [
      'Chrome',
      'Failed to fetch dynamically imported module: https://x.test/assets/ToolOnePage-3f2a.js',
    ],
    ['Firefox', 'error loading dynamically imported module: https://x.test/assets/a.js'],
    ['Safari', 'Importing a module script failed.'],
    ['Vite CSS preload', 'Unable to preload CSS for /assets/a-1.css'],
  ])('recognises the %s wording', (_browser, message) => {
    expect(isChunkLoadError(new TypeError(message))).toBe(true);
  });

  it('is false for a fault in a page, and for things that are not errors', () => {
    expect(isChunkLoadError(new Error("Cannot read properties of undefined (reading 'x')"))).toBe(
      false,
    );
    expect(isChunkLoadError(new TypeError('Failed to fetch'))).toBe(false);
    expect(isChunkLoadError('dynamically imported module')).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

describe('reloadForNewVersion', () => {
  it('reloads once and remembers when', () => {
    const reload = vi.fn<() => void>();
    const store = memory();
    expect(
      reloadForNewVersion({ online: () => true, now: () => 1000, storage: () => store, reload }),
    ).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(store.data.get('app-chunk-reload-at')).toBe('1000');
  });

  it('does not loop: a second failure inside a minute is left to show its message', () => {
    const reload = vi.fn<() => void>();
    const store = memory({ 'app-chunk-reload-at': '1000' });
    const deps = { online: () => true, now: () => 1000 + 59_000, storage: () => store, reload };
    expect(reloadForNewVersion(deps)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    // a minute later it is a new deploy, so it may reload again
    expect(reloadForNewVersion({ ...deps, now: () => 1000 + 61_000 })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does nothing offline: a reload with no connection would lose the app', () => {
    const reload = vi.fn<() => void>();
    expect(
      reloadForNewVersion({ online: () => false, now: () => 1, storage: () => memory(), reload }),
    ).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('does nothing when it cannot remember having reloaded (no sessionStorage, or it throws)', () => {
    const reload = vi.fn<() => void>();
    expect(reloadForNewVersion({ online: () => true, storage: () => null, reload })).toBe(false);
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {},
    };
    expect(reloadForNewVersion({ online: () => true, storage: () => throwing, reload })).toBe(
      false,
    );
    expect(reload).not.toHaveBeenCalled();
  });

  it('a reload already under way answers true without a second reload', () => {
    const reload = vi.fn<() => void>();
    const deps = { online: () => true, now: () => 5, storage: () => memory(), reload };
    expect(reloadForNewVersion(deps)).toBe(true);
    expect(reloadForNewVersion({ ...deps, storage: () => memory() })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('installPreloadRecovery', () => {
  it('reloads once on vite:preloadError and swallows the error', () => {
    const reload = vi.fn<() => void>();
    const target = new EventTarget();
    const remove = installPreloadRecovery(target as unknown as Window, {
      online: () => true,
      now: () => 10,
      storage: () => memory(),
      reload,
    });
    const first = new Event('vite:preloadError', { cancelable: true });
    target.dispatchEvent(first);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(first.defaultPrevented).toBe(true);
    remove();
    target.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('leaves the error to throw when no reload is allowed (offline)', () => {
    const reload = vi.fn<() => void>();
    const target = new EventTarget();
    installPreloadRecovery(target as unknown as Window, {
      online: () => false,
      storage: () => memory(),
      reload,
    });
    const event = new Event('vite:preloadError', { cancelable: true });
    target.dispatchEvent(event);
    expect(reload).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});

describe('a page that is being left', () => {
  let remove = () => {};
  /** A page file that failed to load, as Safari reports one it cancelled. */
  const chunkFails = (online = true) => reloadForNewVersion({ online: () => online });

  beforeEach(() => {
    remove = installPreloadRecovery();
    sessionStorage.clear();
    appReload.mockClear();
  });
  afterEach(() => {
    remove();
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Back to a page the browser kept. */
  const back = () => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));

  function tap(html: string, init: MouseEventInit = {}, handled = false): void {
    document.body.innerHTML = html;
    const a = document.querySelector('a');
    if (handled) a?.addEventListener('click', (e) => e.preventDefault());
    a?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
  }

  it.each([
    ['another app on this site', '<a href="/other/">Other</a>'],
    ['a page inside it', '<a href="/other/#/today">Today</a>'],
    ['another site', '<a href="https://other.example.test/">Site</a>'],
  ])('does not reload over a tap on %s', (_name, html) => {
    tap(html);
    expect(isLeaving()).toBe(true);
    expect(chunkFails()).toBe(true); // the screen keeps its skeleton rather than an error
    expect(appReload).not.toHaveBeenCalled();
  });

  it.each([
    ['a page of the app', '<a href="/app/bills">Bills</a>', {}, false],
    ['a place on this page', '<a href="#main">Skip</a>', {}, false],
    ['a new tab', '<a href="/other/" target="_blank">Other</a>', {}, false],
    ['a click with ⌘', '<a href="/other/">Other</a>', { metaKey: true }, false],
    ['a middle click', '<a href="/other/">Other</a>', { button: 1 }, false],
    ['an email', '<a href="mailto:a@example.test">Email</a>', {}, false],
    ['a download', '<a href="/api/files/1" download>File</a>', {}, false],
    ['a click the app handled', '<a href="/other/">Other</a>', {}, true],
  ])('still reloads after %s', (_name, html, init, handled) => {
    tap(html, init, handled);
    expect(isLeaving()).toBe(false);
    expect(chunkFails()).toBe(true);
    expect(appReload).toHaveBeenCalledTimes(1);
  });

  it('holds the reload until Back brings the page back, even just after another reload', () => {
    sessionStorage.setItem('app-chunk-reload-at', String(Date.now()));
    tap('<a href="/other/">Other</a>');
    chunkFails();
    back();
    expect(isLeaving()).toBe(false);
    expect(appReload).toHaveBeenCalledTimes(1);
  });

  it('back with no connection, it reloads once the connection returns', () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    tap('<a href="/other/">Other</a>');
    expect(reloadForNewVersion()).toBe(true);
    onLine.mockReturnValue(false);
    back();
    expect(appReload).not.toHaveBeenCalled();
    onLine.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    expect(appReload).toHaveBeenCalledTimes(1);
  });

  it('a connection that returns during another tap does not reload over that one either', () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    tap('<a href="/other/">Other</a>');
    reloadForNewVersion();
    onLine.mockReturnValue(false);
    back();
    tap('<a href="/other/">Other</a>');
    onLine.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    expect(appReload).not.toHaveBeenCalled();
    back();
    expect(appReload).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('online'));
    expect(appReload).toHaveBeenCalledTimes(1);
  });

  it('a tap before the first load has finished is still being left when it does', () => {
    tap('<a href="/other/">Other</a>');
    chunkFails();
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
    expect(isLeaving()).toBe(true);
    expect(appReload).not.toHaveBeenCalled();
  });

  it('swallows a second report of the file once its own reload has begun', () => {
    chunkFails();
    window.dispatchEvent(new Event('beforeunload')); // the reload itself
    const event = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(appReload).toHaveBeenCalledTimes(1);
  });

  it('offline when the file fails, the error screen shows as usual', () => {
    tap('<a href="/other/">Other</a>');
    expect(chunkFails(false)).toBe(false);
    back();
    expect(appReload).not.toHaveBeenCalled();
  });

  it('reloads after all when the move never happened', () => {
    vi.useFakeTimers();
    tap('<a href="/other/">Other</a>');
    chunkFails();
    vi.advanceTimersByTime(44_000);
    expect(appReload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(appReload).toHaveBeenCalledTimes(1);
  });

  it('comes back without a reload when nothing failed', () => {
    tap('<a href="/other/">Other</a>');
    back();
    expect(appReload).not.toHaveBeenCalled();
  });

  it('counts a move that is not a click, and leaves the failed file to the app to hold', () => {
    window.dispatchEvent(new Event('beforeunload'));
    const event = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(appReload).not.toHaveBeenCalled();
  });
});

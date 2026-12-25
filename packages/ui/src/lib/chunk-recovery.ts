/* Recovering when a page's file cannot be fetched, for apps whose pages are separate files.
   Imported from `@glassyard/ui/chunk-recovery`, not the package root, so an entry file that needs only
   this does not carry the components.

   A new deploy changes every page file's name (content hashes) and the old files go away. An app
   left open for days then asks for a file that is gone, or an offline phone asks for one it never
   fetched: the browser's `import()` rejects. The app reloads once, never in a loop.

   One failure looks the same and is not: Safari cancels the page files still downloading the
   moment a link to another page is tapped. Reloading then cancels the tap, and the person ends up
   back where they were. So a page that is being left holds its reload until it turns out to be
   staying: Back brought it back, or the move never happened. */

/* Chrome: "Failed to fetch dynamically imported module: <url>". Firefox: "error loading
   dynamically imported module". Safari: "Importing a module script failed." Vite's own
   modulepreload helper: "Unable to preload CSS for <url>". */
const CHUNK_MESSAGE =
  /dynamically imported module|importing a module script failed|failed to load module script|unable to preload/i;

/** Whether an error is a page's file that could not be fetched, rather than a fault in the page. */
export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'ChunkLoadError') return true;
  return CHUNK_MESSAGE.test(error.message);
}

/* One automatic reload per minute at most: a second failure inside it is a real fault (a file
   missing from the deploy), so the person gets the plain message and a button, not a loop. */
const LOOP_WINDOW_MS = 60_000;

/** A move that has not happened by then has failed, and the page carries on as before. Long enough
    for a server that is asleep to wake and answer. */
const GIVE_UP_MS = 45_000;

/** The browser, as recovery sees it. A test replaces the parts it needs to. */
export interface RecoveryDeps {
  online: () => boolean;
  now: () => number;
  storage: () => Pick<Storage, 'getItem' | 'setItem'> | null;
  reload: () => void;
}

export interface ChunkRecoveryOptions {
  /** Whether a link's `href` is a page of this app, which its router opens without leaving. */
  isInApp: (href: string) => boolean;
  /** Reloads the page. */
  reload: () => void;
  /** The sessionStorage key that remembers the last automatic reload. */
  storageKey?: string;
}

export interface ChunkRecovery {
  /** Reloads the page once because a new version of the app is out. Returns whether a reload is
      under way or held. It does nothing offline (a reload with no connection loses the app it is
      in), with no sessionStorage (it could not remember having reloaded, so it could loop) or when
      it has already reloaded in the last minute. While the page is being left it waits; that one
      needs no loop guard, because each takes a tap. */
  reloadForNewVersion: (overrides?: Partial<RecoveryDeps>) => boolean;
  /** Call once, in the app's entry. Recovers from Vite's `vite:preloadError`, fired when a page's
      file (or its CSS) cannot be fetched, and watches for the page being left. When no reload is
      allowed the error throws as usual, so the app's error screen shows. Returns the remover. */
  installPreloadRecovery: (
    target?: Pick<Window, 'addEventListener' | 'removeEventListener'>,
    overrides?: Partial<RecoveryDeps>,
  ) => () => void;
  /** Whether the person is on their way to another page. Any other automatic reload asks first. */
  isLeaving: () => boolean;
  /** For tests: forget a reload that was started or held. */
  resetChunkRecovery: () => void;
}

/** Whether this click makes the browser load another page in this tab. */
function leavesPage(event: MouseEvent, isInApp: (href: string) => boolean): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  const anchor = (event.target as Element | null)?.closest?.('a[href]');
  if (!(anchor instanceof HTMLAnchorElement)) return false;
  if (anchor.target && anchor.target !== '_self') return false;
  if (anchor.hasAttribute('download')) return false;
  if (!/^https?:$/.test(anchor.protocol)) return false; // mailto:, tel:
  const href = anchor.getAttribute('href') ?? '';
  return !href.startsWith('#') && !isInApp(href);
}

export function createChunkRecovery({
  isInApp,
  reload,
  storageKey = 'app-chunk-reload-at',
}: ChunkRecoveryOptions): ChunkRecovery {
  const defaults: RecoveryDeps = {
    online: () => navigator.onLine,
    now: () => Date.now(),
    storage: () => {
      try {
        return window.sessionStorage;
      } catch {
        return null;
      }
    },
    reload,
  };

  /* A reload this page has already started. A failed `import()` and `vite:preloadError` report the
     same missing file, one after the other: the second must not show an error screen for the
     moment the first reload takes. */
  let reloading = false;
  let leaving = false;
  let held: RecoveryDeps | null = null;
  let giveUp: ReturnType<typeof setTimeout> | undefined;

  function leave(): void {
    leaving = true;
    clearTimeout(giveUp);
    giveUp = setTimeout(stay, GIVE_UP_MS);
  }

  function stay(): void {
    leaving = false;
    clearTimeout(giveUp);
    runHeld();
  }

  /** Runs the held reload, unless the page is being left again; with no connection, once it is back. */
  function runHeld(): void {
    if (!held || leaving) return;
    if (!held.online()) {
      window.addEventListener('online', runHeld); // the same function, so never added twice
      return;
    }
    const { reload: go } = held;
    dropHeld();
    go();
  }

  function dropHeld(): void {
    held = null;
    window.removeEventListener('online', runHeld);
  }

  /** `pageshow` also fires at the end of a first load, when a tap may already be on its way: only a
      page the browser kept (Back) has come back. */
  function onPageShow(event: PageTransitionEvent): void {
    if (event.persisted) stay();
  }

  function reset(): void {
    reloading = false;
    dropHeld();
    stay();
  }

  function reloadForNewVersion(overrides: Partial<RecoveryDeps> = {}): boolean {
    if (reloading) return true;
    const deps = { ...defaults, ...overrides };
    if (!deps.online()) return false;
    if (leaving) {
      held = deps;
      return true;
    }
    const store = deps.storage();
    if (!store) return false;
    const now = deps.now();
    try {
      const last = Number(store.getItem(storageKey));
      if (Number.isFinite(last) && last > 0 && now - last < LOOP_WINDOW_MS) return false;
      store.setItem(storageKey, String(now));
    } catch {
      return false;
    }
    reloading = true;
    deps.reload();
    return true;
  }

  function installPreloadRecovery(
    target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window,
    overrides: Partial<RecoveryDeps> = {},
  ): () => void {
    const onError = (event: Event) => {
      // swallowed, the import settles with nothing: fine for the moment a reload takes, but a page
      // being left can wait longer, so there the error goes on to the app's own `import()`
      // (`reloading` first: our own reload also fires `beforeunload`)
      const swallow = reloading || !leaving;
      if (reloadForNewVersion(overrides) && swallow) event.preventDefault();
    };
    /* The click is what counts: iOS does not reliably fire `beforeunload`, which is kept for the
       moves that are not a click. On the window, so it hears a click after the app has had its say
       (`defaultPrevented`). */
    const onClick = (event: MouseEvent) => {
      if (leavesPage(event, isInApp)) leave();
    };
    target.addEventListener('vite:preloadError', onError);
    target.addEventListener('click', onClick);
    target.addEventListener('beforeunload', leave);
    target.addEventListener('pagehide', leave);
    target.addEventListener('pageshow', onPageShow);
    return () => {
      dropHeld();
      stay();
      target.removeEventListener('vite:preloadError', onError);
      target.removeEventListener('click', onClick);
      target.removeEventListener('beforeunload', leave);
      target.removeEventListener('pagehide', leave);
      target.removeEventListener('pageshow', onPageShow);
    };
  }

  return {
    reloadForNewVersion,
    installPreloadRecovery,
    isLeaving: () => leaving,
    resetChunkRecovery: reset,
  };
}

import { loadSignedIn } from './loadSignedIn';
import { fetchPage } from './prefetch';
import { resolvePublicRoute, resolveRoute } from './routes';
import { loadScreen } from './screens';

/* The first screen's files. Apart from prefetch.ts, which the signed-in app itself imports: this
   file loads that app, so the two together would import each other. */

/** Fetches what the first screen is drawn from and settles when it has arrived (never rejects): the
    page the address names and, for someone signed in, the signed-in app around it (SignedInGate.tsx).
    A browser that hydrates server HTML awaits this before it hydrates, so the first client render
    finds both ready instead of their loading screens, and matches the server's markup. The server
    awaits it before rendering too, so the page is sent drawn rather than as a fallback and a swap.
    A signed-out viewer is shown the sign-in page, which is not a lazy file, unless the address is a
    public page, and needs neither. */
export function loadInitialRoute(path: string, signedIn: boolean): Promise<unknown> {
  const publicRoute = resolvePublicRoute(path);
  const route = publicRoute ?? (signedIn ? resolveRoute(path) : undefined);
  return Promise.all([
    route ? loadScreen(route).catch(() => undefined) : undefined,
    signedIn && !publicRoute ? loadSignedIn() : undefined,
  ]);
}

/** Starts fetching the page for the first address, in parallel with the session read. */
export function preloadInitialRoute(path: string): void {
  void fetchPage(resolvePublicRoute(path) ?? resolveRoute(path));
}

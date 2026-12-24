import { useEffect, useEffectEvent, useRef, useState } from 'react';

/* One-time secrets in the address, like the `token` of an emailed link: `/reset-password#token=…`.
   They live in the FRAGMENT, which a browser never sends to a server or in a Referer header, so
   the token is never in a server log and a server render never sees it. Reading one and then
   removing it from the address keeps it out of the history entry, the address bar and any
   screenshot. Removal uses replaceState, which fires nothing, so the page that read the token
   stays mounted.

   An old link (`#/reset-password?token=…`) is turned into this form at start-up
   (index.html, then legacy.ts), before any screen reads it. */

/* The parameters in a hash: '#token=x'. A hash with none ('#main', a skip link) gives none. */
function paramsOf(hash: string): URLSearchParams {
  return new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
}

/** The parameter's value in the current fragment, or '' when absent. Reads `window`: call it in an
    effect or an event handler, never while rendering (the server has no fragment). */
export function readHashParam(name: string, hash: string = window.location.hash): string {
  return paramsOf(hash).get(name) ?? '';
}

/** Takes the parameter out of the address, replacing the history entry. Other parameters stay. */
export function removeHashParam(name: string): void {
  const query = paramsOf(window.location.hash);
  if (!query.has(name)) return;
  query.delete(name);
  const rest = query.toString();
  window.history.replaceState(
    window.history.state,
    '',
    `${window.location.pathname}${window.location.search}${rest === '' ? '' : `#${rest}`}`,
  );
}

/** A one-time secret from the fragment, for a screen opened from an emailed link.
    Returns null on the server and for the browser's first (hydrating) render, then the secret
    (or '' when the address has none): a server never sees a fragment, so the first render cannot
    depend on it. The secret is taken out of the address bar and history as soon as it is read, and
    is kept for the life of the screen (it survives React's development double-mount). */
export function useHashSecret(name: string): string | null {
  const read = useRef<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const take = useEffectEvent(() => {
    if (read.current === null) {
      read.current = readHashParam(name);
      removeHashParam(name);
    }
    setSecret(read.current);
  });
  // read once, on mount
  useEffect(() => {
    take();
  }, []);
  return secret;
}

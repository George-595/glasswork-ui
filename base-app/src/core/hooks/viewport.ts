import { createContext } from 'react';

/* The width the server draws for. A server render has no window, so a width question
   (useMediaQuery) used to answer "a phone" there and during hydration, and a desktop then swapped
   the phone layout for its own a moment after the page appeared: every card below moved. The
   browser now keeps its width in the `ui-width` cookie (rememberWidth, main.tsx), the server reads
   it (entry-server.tsx) and both draw the first screen for that width. A first visit, with no
   cookie yet, is still drawn phone first. */

export const WIDTH_COOKIE = 'ui-width';

/** The width the first render is drawn for, or undefined (no cookie: a phone, as before). */
export const ServerWidthContext = createContext<number | undefined>(undefined);

/** The `ui-width` cookie in a Cookie header, or undefined when absent or not a sane width. */
export function widthFromCookie(cookieHeader: string | undefined): number | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const at = part.indexOf('=');
    if (at === -1 || part.slice(0, at).trim() !== WIDTH_COOKIE) continue;
    const width = Number(part.slice(at + 1).trim());
    return Number.isInteger(width) && width >= 200 && width <= 10000 ? width : undefined;
  }
  return undefined;
}

const WIDTH_QUERY = /^\(\s*(min|max)-width:\s*(\d+(?:\.\d+)?)px\s*\)$/;

/** Whether `query` holds at `width`. Only a single min-width or max-width in px is answered; any
    other query is treated as not matching, as before. */
export function matchesWidth(query: string, width: number): boolean {
  const m = WIDTH_QUERY.exec(query.trim());
  if (!m) return false;
  const px = Number(m[2]);
  return m[1] === 'min' ? width >= px : width <= px;
}

/** Keeps the window's width in the `ui-width` cookie, now and whenever it settles after a resize. */
export function rememberWidth(): void {
  if (typeof window === 'undefined') return;
  const write = () => {
    try {
      // biome-ignore lint/suspicious/noDocumentCookie: one plain number, no escaping needed
      document.cookie = `${WIDTH_COOKIE}=${Math.round(window.innerWidth)}; path=/; max-age=31536000; samesite=lax`;
    } catch {
      /* cookies blocked: the server keeps drawing phone first */
    }
  };
  write();
  let timer: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener('resize', () => {
    clearTimeout(timer);
    timer = setTimeout(write, 300);
  });
}

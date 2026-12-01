import type { MouseEvent as ReactMouseEvent } from 'react';
import { isAppHref, navigate } from './path';

/* Is this a plain left click (not a new-tab, new-window or download gesture, and nobody has
   handled it yet)? Anything else keeps the browser's behaviour. */
export function isPlainLeftClick(
  event: Pick<
    ReactMouseEvent,
    'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'defaultPrevented'
  >,
): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/* The page of this app a click on an anchor leads to ('/table?page=2'), or null when the click
   should keep the browser's own behaviour (a modified click, another site, a file, `target`,
   `download`, an in-page '#main'). */
export function appTargetOfClick(event: MouseEvent): string | null {
  if (!isPlainLeftClick(event)) return null;
  const anchor = (event.target as Element | null)?.closest?.('a[href]');
  if (!(anchor instanceof HTMLAnchorElement)) return null;
  if (anchor.target && anchor.target !== '_self') return null;
  if (anchor.hasAttribute('download')) return null;
  const href = anchor.getAttribute('href') ?? '';
  if (!isAppHref(href)) return null;
  return href;
}

/* The kit's navigation (sidebar, menus, tab bars, breadcrumbs) renders plain anchors with real
   hrefs. One listener turns a plain left click on any of them into a move within the app, so no
   screen has to wrap its links. A <Link> handles its own click first (and calls
   preventDefault), so it is not handled twice. Returns the remover. */
export function installLinkInterception(doc: Document = document): () => void {
  const onClick = (event: MouseEvent) => {
    const target = appTargetOfClick(event);
    if (target === null) return;
    event.preventDefault();
    navigate(target);
  };
  doc.addEventListener('click', onClick);
  return () => doc.removeEventListener('click', onClick);
}

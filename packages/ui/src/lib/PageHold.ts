import { useLayoutEffect } from 'react';
import { isIOS, lockPageScroll } from './scroll-lock';

/* PageHold — a Sheet, drawer or palette from the UI SDK stops the page with `overflow: hidden` on
   the root, the lock that made an iPhone draw a dialog at the top of the document, off the screen
   (scroll-lock.ts says how). Placed inside such a panel, this holds the page the kit's way for as
   long as the SDK's own lock is on. It follows that lock rather than `open`: a snap drawer lets
   the page go at its peek height and takes it again above it. With `open`, it lets go as soon as
   the panel starts to close, not when its exit ends: what the panel did last (go to another page,
   scroll to the new row) must find a page that can scroll. Draws nothing; does nothing off iOS. */
const sdkLocked = (root: HTMLElement) => root.style.overflow === 'hidden';

export function PageHold({ open = true }: { open?: boolean }) {
  useLayoutEffect(() => {
    if (!open || !isIOS()) return;
    const root = document.documentElement;
    let release: (() => void) | undefined;
    const follow = () => {
      if (sdkLocked(root)) release ??= lockPageScroll();
      else {
        release?.();
        release = undefined;
      }
    };
    follow();
    // told before the next paint, so the page is never drawn between the two locks
    const watch = new MutationObserver(follow);
    watch.observe(root, { attributes: true, attributeFilter: ['style'] });
    return () => {
      watch.disconnect();
      release?.();
    };
  }, [open]);
  return null;
}

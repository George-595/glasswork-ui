/* lockPageScroll — stops the page behind a modal from scrolling while it is open.
   A modal <dialog> makes the page inert but does not stop it scrolling: on iOS a swipe that
   reaches the end of the dialog's own scroller (or lands on the scrim) scrolls the page
   underneath instead. Hiding the root's overflow stops that without moving the page (its
   scroll position is kept), and the counter lets dialogs stack. Returns the unlock.
   Where the page has a classic scrollbar (Windows, Linux, a Mac with a mouse), hiding the
   overflow removes it and the page behind the dialog widens and jumps sideways: while locked,
   the scrollbar's gutter is kept (`scrollbar-gutter: stable`) so nothing behind moves.

   On an iPhone or iPad hidden overflow is not enough, and it moves things: with the page scrolled
   down, a dialog and its scrim were drawn at the top of the document instead of over the screen,
   and the page still scrolled (25 Dec 2026, a list of cars). There the page is held instead: <body>
   is fixed and shifted up by the scroll position, so the document has nothing to scroll and its top
   IS the top of the screen. Unlocking puts the scroll position back.

   PageHold.ts does the same for the panels whose lock is the UI SDK's.

   The lock is an attribute on <html> (`data-ui-scroll-lock`, styled in components.css), never
   the root's inline style. The kit's Sheet, Drawer and menus come from the UI SDK, which locks
   the page with its own inline `overflow` and puts back what it found. Sharing that property
   broke both: a Sheet closing into a Dialog (People > a person > Suspend) let the Dialog save
   the closing Sheet's "hidden" as the value to restore, so the page stayed locked after both
   had gone (14 Dec 2026). An attribute only this module touches cannot be
   saved or restored by anyone else. */
const ATTR = 'data-ui-scroll-lock';
const HELD_AT = '--ui-scroll-held';
let locks = 0;
let release = () => {};
let heldAt = 0;

/** Every browser on iOS and iPadOS, and no other: only they know this property. */
export const isIOS = () =>
  typeof CSS !== 'undefined' && CSS.supports?.('-webkit-touch-callout', 'none') === true;

function holdPage(root: HTMLElement): () => void {
  const { scrollX: x, scrollY: y } = window;
  const page = location.pathname;
  heldAt = y;
  root.style.setProperty(HELD_AT, `${-y}px`);
  root.setAttribute(ATTR, 'held');
  return () => {
    heldAt = 0;
    root.removeAttribute(ATTR);
    root.style.removeProperty(HELD_AT);
    // a link in the dialog may have opened another page, which starts at its own top
    if (location.pathname === page) window.scrollTo({ left: x, top: y, behavior: 'instant' });
  };
}

function hideOverflow(root: HTMLElement): () => void {
  // a scrollbar that takes space: the window is wider than the root's content box
  root.setAttribute(ATTR, window.innerWidth > root.clientWidth ? 'gutter' : '');
  return () => root.removeAttribute(ATTR);
}

/** How far down the page is scrolled, also while a dialog holds it still (`window.scrollY` is 0 then). */
export const pageScrollY = (): number => window.scrollY + heldAt;

export function lockPageScroll(): () => void {
  if (typeof document === 'undefined') return () => {};
  const root = document.documentElement;
  if (locks === 0) release = isIOS() ? holdPage(root) : hideOverflow(root);
  locks += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    locks -= 1;
    if (locks === 0) release();
  };
}

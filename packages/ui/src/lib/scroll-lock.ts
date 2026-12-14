/* lockPageScroll — stops the page behind a modal from scrolling while it is open.
   A modal <dialog> makes the page inert but does not stop it scrolling: on iOS a swipe that
   reaches the end of the dialog's own scroller (or lands on the scrim) scrolls the page
   underneath instead. Hiding the root's overflow stops that without moving the page (its
   scroll position is kept), and the counter lets dialogs stack. Returns the unlock.
   Where the page has a classic scrollbar (Windows, Linux, a Mac with a mouse), hiding the
   overflow removes it and the page behind the dialog widens and jumps sideways: while locked,
   the scrollbar's gutter is kept (`scrollbar-gutter: stable`) so nothing behind moves.

   The lock is an attribute on <html> (`data-ui-scroll-lock`, styled in components.css), never
   the root's inline style. The kit's Sheet, Drawer and menus come from the UI SDK, which locks
   the page with its own inline `overflow` and puts back what it found. Sharing that property
   broke both: a Sheet closing into a Dialog (People > a person > Suspend) let the Dialog save
   the closing Sheet's "hidden" as the value to restore, so the page stayed locked after both
   had gone (Furniture Friends, 14 Dec 2026). An attribute only this module touches cannot be
   saved or restored by anyone else. */
const ATTR = 'data-ui-scroll-lock';
let locks = 0;

export function lockPageScroll(): () => void {
  if (typeof document === 'undefined') return () => {};
  const root = document.documentElement;
  if (locks === 0) {
    // a scrollbar that takes space: the window is wider than the root's content box
    root.setAttribute(ATTR, window.innerWidth > root.clientWidth ? 'gutter' : '');
  }
  locks += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    locks -= 1;
    if (locks === 0) root.removeAttribute(ATTR);
  };
}

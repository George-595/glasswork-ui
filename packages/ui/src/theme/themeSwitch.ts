/* A change of light/dark mode is instant: while <html> carries data-theme-switching nothing
   transitions (the rule is in styles/components.css). Without it every element with a colour
   transition starts one at once, which on a phone is hundreds of them. An attribute, not an injected
   <style>, so a page with a strict content policy can use it. */
const SWITCHING = 'data-theme-switching';

let watching = false;
let frame = 0;

/** Stops transitions until two frames have been drawn. Call it just before changing data-theme. */
export function holdTransitions(): void {
  const root = document.documentElement;
  root.setAttribute(SWITCHING, '');
  if (typeof requestAnimationFrame !== 'function') {
    root.removeAttribute(SWITCHING);
    return;
  }
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => root.removeAttribute(SWITCHING));
  });
}

/** Holds them for a data-theme change made by anything else too. One observer per page, started by
    the first useTheme; does nothing on the server. */
export function watchThemeSwitch(): void {
  if (watching || typeof document === 'undefined' || typeof MutationObserver !== 'function') return;
  watching = true;
  new MutationObserver((records) => {
    const now = document.documentElement.getAttribute('data-theme');
    // the first paint (no value before) and a write of the same value are not a switch
    if (records.some((r) => r.oldValue !== null && r.oldValue !== now)) holdTransitions();
  }).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
    attributeOldValue: true,
  });
}

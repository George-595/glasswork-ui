import { type HTMLAttributes, useLayoutEffect, useRef } from 'react';
import { cn } from '../../lib/cn';
import { pageScrollY } from '../../lib/scroll-lock';

/* FillHeight — a column at least as tall as the room left on the screen under it, down to the
   phone's tab bar, so the children (`flex-1` ones) split that room between them: a phone Home
   whose two big actions share the screen. It is a phone idea: under 768px AppShell pads <main> by
   the tab bar's height plus 16px, and this stops 16px short of the bar to match, so the page
   ends exactly above the bar and nothing hides under it. From 768px nothing is reserved
   (`--ui-bottom-inset` is unset), so use it only inside a phone layout.

   The room is measured, not guessed, because a banner (offline, "viewing as") or the safe area
   changes it; it is measured again when the window, the visual viewport, the page's height or
   the bar's height changes. Measuring waits for the page to run, so a server-drawn page first shows
   the column at its content's height and it then grows, pushing what is under it down: give
   `estimatedTop` and the first paint already fills the room, the measurement only correcting it. */
export interface FillHeightProps extends HTMLAttributes<HTMLDivElement> {
  /** The gap left under it (AppShell's padding under <main>'s content). Default 16. */
  reserve?: number;
  /** Where the column usually starts on a phone, CSS px from the top of the screen (under the
      safe area): the top bar and whatever the page puts above it. Used for the first paint only,
      before the room can be measured. Unset, the first paint is the content's own height. */
  estimatedTop?: number;
}

export function FillHeight({
  reserve = 16,
  estimatedTop,
  className,
  style,
  ...props
}: FillHeightProps) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const viewport = window.visualViewport?.height ?? window.innerHeight;
      const top = el.getBoundingClientRect().top + pageScrollY();
      const inset =
        Number.parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue('--ui-bottom-inset'),
        ) || 0;
      el.style.minHeight = `${Math.max(0, Math.floor(viewport - top - inset - reserve))}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    window.visualViewport?.addEventListener('resize', fit);
    // the tab bar publishes its height on <html> once it has mounted
    const style = new MutationObserver(fit);
    style.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    // a banner coming or going moves this column up or down
    let resize: ResizeObserver | undefined;
    if (typeof ResizeObserver === 'function') {
      resize = new ResizeObserver(fit);
      if (el.parentElement) resize.observe(el.parentElement);
      resize.observe(document.body);
    }
    return () => {
      window.removeEventListener('resize', fit);
      window.visualViewport?.removeEventListener('resize', fit);
      style.disconnect();
      resize?.disconnect();
    };
  }, [reserve]);
  // the room as CSS can tell it before anything runs: the screen less the top, the tab bar
  // (AppShell's --bottom-nav-h), both safe areas and the reserve
  const first =
    estimatedTop === undefined
      ? style
      : {
          minHeight: `calc(100svh - ${estimatedTop + reserve}px - var(--bottom-nav-h, 0px) - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))`,
          ...style,
        };
  return (
    <div
      {...props}
      ref={ref}
      style={first}
      className={cn('ui-fill-height flex min-w-0 flex-col', className)}
    />
  );
}

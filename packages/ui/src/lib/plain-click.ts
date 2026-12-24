import type { MouseEvent } from 'react';

/** A plain left click on a link, which an app may route itself. Any other (a new tab, a new window, a click
    something else has handled) belongs to the browser. */
export const isPlainClick = (e: MouseEvent) =>
  !e.defaultPrevented && e.button === 0 && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);

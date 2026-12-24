import { useEffect, useState } from 'react';

/** How many takes of a hand-drawn shape a "boil" goes through. */
export const TAKES = 3;

/** The take to draw now. While `on`, it moves to the next one every `ms`, as hand-drawn animation redraws each
    frame; it holds while the tab is hidden. */
export function useBoil(on: boolean, ms: number): number {
  const [take, setTake] = useState(0);
  useEffect(() => {
    if (!on) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') setTake((t) => (t + 1) % TAKES);
    }, ms);
    return () => window.clearInterval(id);
  }, [on, ms]);
  return take;
}

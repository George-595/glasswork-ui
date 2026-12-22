/* Where each callout card goes: above its marker, inside the box; one that would lie on an earlier
   card goes below its marker instead, and failing that is not shown. Pure, px. */
import type { PlanPoint } from './types';

export interface CalloutSize {
  /** Its marker on screen; null when out of view or behind. */
  at: PlanPoint | null;
  width: number;
  height: number;
}

/** From a marker's middle to its card: half a button and a little air. */
export const CALLOUT_GAP = 28;

export function placeCallouts(
  cards: readonly CalloutSize[],
  width: number,
  height: number,
): (PlanPoint | null)[] {
  const taken: { x: number; y: number; width: number; height: number }[] = [];
  return cards.map((card) => {
    const { at } = card;
    if (!at) return null;
    const within = (n: number, length: number, size: number) =>
      Math.round(Math.max(0, Math.min(length - size, n)));
    const x = within(at.x - card.width / 2, width, card.width);
    for (const top of [at.y - CALLOUT_GAP - card.height, at.y + CALLOUT_GAP]) {
      const y = within(top, height, card.height);
      const clear = taken.every(
        (t) =>
          x >= t.x + t.width ||
          t.x >= x + card.width ||
          y >= t.y + t.height ||
          t.y >= y + card.height,
      );
      if (!clear) continue;
      taken.push({ x, y, width: card.width, height: card.height });
      return { x, y };
    }
    return null;
  });
}

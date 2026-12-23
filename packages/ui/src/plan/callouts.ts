/* Where each callout card goes: above its marker, inside the box; one that would lie on an earlier
   card, or on a button or lock, goes below its marker instead; one that only those are in the way
   of may then go off to either side; failing that it is not shown. Pure, px. */
import type { Box } from './cluster';
import type { PlanPoint } from './types';

export interface CalloutSize {
  /** Its marker on screen; null when out of view or behind. */
  at: PlanPoint | null;
  width: number;
  height: number;
}

/** From a marker's middle to its card: half a button and a little air. */
export const CALLOUT_GAP = 28;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const overlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export function placeCallouts(
  cards: readonly CalloutSize[],
  width: number,
  height: number,
  /** What no card may cover, each by its middle: the buttons and locks over the plan. */
  keepClear: readonly Box[] = [],
): (PlanPoint | null)[] {
  const taken: Rect[] = [];
  const solid = keepClear.map((b) => ({ ...b, x: b.x - b.width / 2, y: b.y - b.height / 2 }));
  return cards.map((card) => {
    const { at } = card;
    if (!at) return null;
    const within = (n: number, length: number, size: number) =>
      Math.round(Math.max(0, Math.min(length - size, n)));
    const x = within(at.x - card.width / 2, width, card.width);
    const spot = (left: number, top: number): Rect => ({
      x: left,
      y: within(top, height, card.height),
      width: card.width,
      height: card.height,
    });
    const above = spot(x, at.y - CALLOUT_GAP - card.height);
    const below = spot(x, at.y + CALLOUT_GAP);
    // above or below but off to one side, then beside it
    const off = [at.x - 14, at.x + 14 - card.width].flatMap((left) =>
      [at.y - CALLOUT_GAP - card.height, at.y + CALLOUT_GAP].map((top) =>
        spot(within(left, width, card.width), top),
      ),
    );
    const sides = [at.x + CALLOUT_GAP, at.x - CALLOUT_GAP - card.width]
      .filter((left) => left >= 0 && left + card.width <= width)
      .map((left) => spot(left, at.y - card.height / 2));
    // off to a side only when something other than a card is in the way
    const bySolid = [above, below].some((r) => !taken.some((t) => overlap(r, t)));
    const found = [above, below, ...(bySolid ? [...off, ...sides] : [])].find(
      (r) => !taken.some((t) => overlap(r, t)) && !solid.some((b) => overlap(r, b)),
    );
    if (found) {
      taken.push(found);
      return { x: found.x, y: found.y };
    }
    return null;
  });
}

/* Where an area's name chip goes: inside its own room, clear of the markers, and without its
   second line when that is what will not fit. Screen px. Pure. */
import { boundsOf, pointInPolygon } from './geometry';
import type { PlanPoint } from './types';

/** An estimate of the chip's text: px a letter (generous, so it is never cut short where there
    is room), px a line, and its own padding. */
const LETTER = 8.5;
const LINE = 18;
const PAD = 12;
const WIDEST = 144;
/** A wall is drawn over the edge of its room. */
const INSET = 6;
/** Half a marker's chip. */
const MARKER = 16;

export interface LabelPlace {
  at: PlanPoint;
  /** Whether the second line shows. */
  note: boolean;
  maxWidth: number;
}

const overlap = (at: PlanPoint, width: number, height: number, marker: PlanPoint) =>
  Math.max(0, width / 2 + MARKER - Math.abs(marker.x - at.x)) *
  Math.max(0, height / 2 + MARKER - Math.abs(marker.y - at.y));

const within = (n: number, low: number, high: number) =>
  low > high ? (low + high) / 2 : Math.min(high, Math.max(low, n));

export function placeLabel(
  outline: readonly PlanPoint[],
  anchor: PlanPoint,
  name: string,
  note: string | undefined,
  markers: readonly PlanPoint[],
): LabelPlace {
  const box = boundsOf(outline) ?? {
    minX: anchor.x,
    maxX: anchor.x,
    minY: anchor.y,
    maxY: anchor.y,
  };
  const room = Math.max(0, box.maxX - box.minX - 2 * INSET);
  // the estimate places the chip; its text may run to the room's width before it is cut short
  const most = Math.min(WIDEST, room);
  const tall = Math.max(0, box.maxY - box.minY - 2 * INSET);
  let best: (LabelPlace & { covered: number }) | null = null;
  for (const second of note ? [true, false] : [false]) {
    const text = Math.max(name.length, second ? (note?.length ?? 0) : 0) * LETTER + PAD;
    const width = Math.min(WIDEST, room, text);
    const height = LINE * (second ? 2 : 1) + 4;
    // the second line goes before the room's edge does
    if (second && (height > tall || Math.min(WIDEST, text) > room)) continue;
    const dx = width / 2 + MARKER + 2;
    const dy = height / 2 + MARKER + 2;
    const offsets = [
      [0, 0],
      [0, dy],
      [0, -dy],
      [dx, 0],
      [-dx, 0],
    ] as const;
    for (const [x, y] of offsets) {
      const at = {
        x: within(anchor.x + x, box.minX + INSET + width / 2, box.maxX - INSET - width / 2),
        y: within(anchor.y + y, box.minY + INSET + height / 2, box.maxY - INSET - height / 2),
      };
      // an L-shaped room's box has corners that are another room
      if ((x !== 0 || y !== 0) && !pointInPolygon(at, outline)) continue;
      const covered = markers.reduce((sum, m) => sum + overlap(at, width, height, m), 0);
      const place = { at, note: second, maxWidth: most, covered };
      if (covered === 0) return { at, note: second, maxWidth: most };
      if (!best || covered < best.covered) best = place;
    }
  }
  return best
    ? { at: best.at, note: best.note, maxWidth: best.maxWidth }
    : { at: anchor, note: false, maxWidth: most };
}

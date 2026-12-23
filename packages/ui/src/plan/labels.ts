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
/** Half a marker's drawn disc, with a little air. */
const MARKER = 17;
/** px between the places tried when the near ones are all taken. */
const STEP = 6;

export interface LabelPlace {
  at: PlanPoint;
  /** Whether the second line shows. */
  note: boolean;
  maxWidth: number;
  /** The name is broken between words, for a room with no clear place for it on one line. */
  wrap?: boolean;
}

const overlap = (at: PlanPoint, width: number, height: number, marker: PlanPoint, half: number) =>
  Math.max(0, width / 2 + half - Math.abs(marker.x - at.x)) *
  Math.max(0, height / 2 + half - Math.abs(marker.y - at.y));

/** A clear place anywhere in the room, the nearest to the anchor first. */
function clearSpot(
  outline: readonly PlanPoint[],
  box: { minX: number; minY: number; maxX: number; maxY: number },
  anchor: PlanPoint,
  width: number,
  height: number,
  markers: readonly PlanPoint[],
  half: number,
): PlanPoint | null {
  const found: PlanPoint[] = [];
  for (let y = box.minY + INSET + height / 2; y <= box.maxY - INSET - height / 2; y += STEP)
    for (let x = box.minX + INSET + width / 2; x <= box.maxX - INSET - width / 2; x += STEP)
      if (markers.every((m) => overlap({ x, y }, width, height, m, half) === 0))
        found.push({ x, y });
  const far = (p: PlanPoint) => Math.hypot(p.x - anchor.x, p.y - anchor.y);
  // all four corners in the room: an L-shaped room's box has corners that are another's
  return (
    found
      .toSorted((a, b) => far(a) - far(b))
      .find((p) =>
        [-1, 1].every((i) =>
          [-1, 1].every((j) =>
            pointInPolygon({ x: p.x + (i * width) / 2, y: p.y + (j * height) / 2 }, outline),
          ),
        ),
      ) ?? null
  );
}

const within = (n: number, low: number, high: number) =>
  low > high ? (low + high) / 2 : Math.min(high, Math.max(low, n));

export function placeLabel(
  outline: readonly PlanPoint[],
  anchor: PlanPoint,
  name: string,
  note: string | undefined,
  markers: readonly PlanPoint[],
): LabelPlace {
  const half = MARKER;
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
    const dx = width / 2 + half + 2;
    const dy = height / 2 + half + 2;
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
      const covered = markers.reduce((sum, m) => sum + overlap(at, width, height, m, half), 0);
      const place = { at, note: second, maxWidth: most, covered };
      if (covered === 0) return { at, note: second, maxWidth: most };
      if (!best || covered < best.covered) best = place;
    }
    const clear = clearSpot(outline, box, anchor, width, height, markers, half);
    if (clear) return { at: clear, note: second, maxWidth: width };
  }
  // nowhere for one line: the name's words on two, a narrower chip
  const words = name.split(' ');
  if (words.length > 1) {
    const width = Math.max(...words.map((w) => w.length)) * LETTER + PAD;
    const clear =
      width <= room && clearSpot(outline, box, anchor, width, LINE * 2 + 4, markers, half);
    if (clear) return { at: clear, note: false, maxWidth: width, wrap: true };
  }
  return best
    ? { at: best.at, note: best.note, maxWidth: best.maxWidth }
    : { at: anchor, note: false, maxWidth: most };
}

/** The patch a placed chip takes, from the same estimate that placed it. */
export function labelBox(
  place: LabelPlace,
  name: string,
  note: string | undefined,
): { x: number; y: number; width: number; height: number } {
  const longest = place.wrap
    ? Math.max(...name.split(' ').map((w) => w.length))
    : Math.max(name.length, place.note ? (note?.length ?? 0) : 0);
  return {
    ...place.at,
    width: Math.min(place.maxWidth, longest * LETTER + PAD),
    height: LINE * (place.wrap || place.note ? 2 : 1) + 4,
  };
}

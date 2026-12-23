/* Where each door's lock badge goes. Pure, screen px. On its own opening, where nothing is over it;
   else at the nearest free spot, with a short line back to the opening. Never on a marker's button
   or another badge. */
import { type Box, nearest, type Size } from './cluster';
import { pointAlong } from './geometry';
import { lockWord } from './live';
import type { PlanFloor, PlanOpening, PlanPoint } from './types';

/** A badge's side, px. */
export const BADGE = 20;

export interface LockPlace {
  opening: PlanOpening;
  at: PlanPoint;
  /** The point of its opening it is tied to by a line, when it could not sit on it. */
  from?: PlanPoint;
}

/** The middle first, then further along the door each way. */
const ALONG = [0.5, 0.3, 0.7, 0.15, 0.85, 0, 1];

/** Where each lock belongs, its door's middle, as a patch for the buttons to keep off. */
export function lockDoors(
  floor: PlanFloor,
  locate: (opening: PlanOpening, p: PlanPoint) => PlanPoint | null,
): Box[] {
  return floor.openings.flatMap((opening) => {
    const wall = lockWord(opening) && floor.walls.find((w) => w.id === opening.wallId);
    const at = wall && locate(opening, pointAlong(wall, opening.offset));
    return at ? [{ ...at, width: BADGE, height: BADGE }] : [];
  });
}

export function placeLocks(
  floor: PlanFloor,
  /** Where a point of an opening is on screen; null when it is not to be seen. */
  locate: (opening: PlanOpening, p: PlanPoint) => PlanPoint | null,
  buttons: { at: readonly PlanPoint[]; half: number } = { at: [], half: 0 },
  /** Patches a badge that has to leave its door keeps off if it can: the rooms' names. */
  names: readonly Box[] = [],
  within?: Size,
): LockPlace[] {
  const half = BADGE / 2;
  const places: LockPlace[] = [];
  const far = (p: PlanPoint, q: PlanPoint, least: number) =>
    Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y)) >= least;
  const free = (p: PlanPoint) =>
    buttons.at.every((b) => far(p, b, buttons.half + half)) &&
    places.every((other) => far(p, other.at, BADGE + 2)) &&
    (!within ||
      (p.x >= half && p.y >= half && p.x <= within.width - half && p.y <= within.height - half));
  const offNames = (p: PlanPoint) =>
    names.every(
      (n) =>
        Math.abs(p.x - n.x) >= n.width / 2 + half || Math.abs(p.y - n.y) >= n.height / 2 + half,
    );
  for (const opening of floor.openings) {
    const wall = lockWord(opening) && floor.walls.find((w) => w.id === opening.wallId);
    if (!wall) continue;
    const spots = ALONG.flatMap(
      (part) =>
        locate(opening, pointAlong(wall, opening.offset + (part - 0.5) * opening.width)) ?? [],
    );
    const [middle] = spots;
    if (!middle) continue;
    const on = spots.find(free);
    if (on) {
      places.push({ opening, at: on });
      continue;
    }
    // the line starts where the opening itself can be seen
    const from =
      spots.find((p) => buttons.at.every((b) => Math.hypot(p.x - b.x, p.y - b.y) > buttons.half)) ??
      middle;
    const reach = buttons.half * 8 + BADGE;
    const at =
      nearest(from, reach, (p) => free(p) && offNames(p)) ?? nearest(from, reach, free) ?? null;
    // out of the box altogether: left on its door, clipped with it
    places.push(at ? { opening, at, from } : { opening, at: middle });
  }
  return places;
}

/** The buttons and badges over a plan, as patches for the cards to keep off. */
export function solidOver(
  buttons: { at: readonly PlanPoint[]; half: number } | undefined,
  locks: readonly LockPlace[],
): Box[] {
  return [
    ...(buttons?.at ?? []).map((p) => ({
      ...p,
      width: buttons?.half ? buttons.half * 2 : 0,
      height: buttons?.half ? buttons.half * 2 : 0,
    })),
    ...locks.map((l) => ({ ...l.at, width: BADGE, height: BADGE })),
  ];
}

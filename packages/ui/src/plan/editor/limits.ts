/* What an edit may not leave behind, whichever way it was made: a tool, an arrow key or a typed
   number. Only what the edit changed is judged, so old data never blocks other work. */
import { wallLength } from '../geometry';
import type { PlanFloor, PlanPoint } from '../types';
import { same } from './history';
import { MIN_OPENING, MIN_WALL } from './tools';

export const MAX_COORD = 100_000;
const THICKNESS = [50, 600] as const;

export const inReach = (p: PlanPoint) => Math.abs(p.x) <= MAX_COORD && Math.abs(p.y) <= MAX_COORD;
export const TOO_FAR = 'Too far away: the limit is 100 m each way.';

const cross = (a: PlanPoint, b: PlanPoint, c: PlanPoint) =>
  Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));

/** Do any two edges of the outline cross? */
export function crossesItself(outline: readonly PlanPoint[]): boolean {
  const n = outline.length;
  const at = (i: number) => outline[i % n] as PlanPoint;
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [a, b, c, d] = [at(i), at(i + 1), at(j), at(j + 1)];
      if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return true;
    }
  return false;
}

const area = (outline: readonly PlanPoint[]) =>
  Math.abs(
    outline.reduce((sum, p, i) => {
      const q = outline[(i + 1) % outline.length] as PlanPoint;
      return sum + p.x * q.y - q.x * p.y;
    }, 0) / 2,
  );

/** Doors and windows whose wall is not there. */
export const orphans = (floor: PlanFloor) =>
  floor.openings.filter((o) => !floor.walls.some((w) => w.id === o.wallId)).length;

/** Why `after` may not replace `before`, in plain words; null when it may. */
export function limitProblem(before: PlanFloor, after: PlanFloor): string | null {
  const walls = new Map(before.walls.map((w) => [w.id, w]));
  for (const w of after.walls) {
    const was = walls.get(w.id);
    if (same(w, was)) continue;
    for (const end of ['a', 'b'] as const)
      if (!same(w[end], was?.[end]) && !inReach(w[end])) return TOO_FAR;
    if ((!was || wallLength(w) !== wallLength(was)) && !(wallLength(w) >= MIN_WALL))
      return `A wall must be at least ${MIN_WALL} mm long.`;
    if (w.thickness !== was?.thickness)
      if (!(w.thickness >= THICKNESS[0] && w.thickness <= THICKNESS[1]))
        return `Thickness must be ${THICKNESS[0]} to ${THICKNESS[1]} mm.`;
    if (w.height !== was?.height && w.height !== null)
      if (!(w.height >= MIN_OPENING && w.height <= after.height))
        return `Height must be ${MIN_OPENING} to ${after.height} mm, or blank for the ceiling.`;
  }
  const openings = new Map(before.openings.map((o) => [o.id, o]));
  for (const o of after.openings) {
    const was = openings.get(o.id);
    const wall = after.walls.find((w) => w.id === o.wallId);
    if (!wall) continue;
    const held = walls.get(wall.id);
    if (o.sill !== was?.sill && !(o.sill >= 0)) return 'A sill cannot be below the floor.';
    if (o.height !== was?.height && !(o.height >= MIN_OPENING))
      return `An opening must be at least ${MIN_OPENING} mm high.`;
    if ((!was || !held || wallLength(wall) !== wallLength(held)) && wallLength(wall) < MIN_OPENING)
      return 'A door or window would no longer fit its wall.';
    const taller = o.sill + o.height > (wall.height ?? after.height);
    if (
      taller &&
      (o.sill !== was?.sill || o.height !== was?.height || wall.height !== held?.height)
    )
      return 'A door or window would be taller than its wall.';
  }
  const outlines = new Map(before.areas.map((a) => [a.id, a.outline]));
  for (const a of after.areas) {
    const was = outlines.get(a.id);
    if (same(a.outline, was)) continue;
    if (!a.outline.every((p, i) => same(p, was?.[i]) || inReach(p))) return TOO_FAR;
    if (crossesItself(a.outline) && !(was && crossesItself(was)))
      return 'That would make a room cross itself.';
    if (area(a.outline) < MIN_WALL ** 2 && !(was && area(was) < MIN_WALL ** 2))
      return 'That would leave a room with no space in it.';
  }
  return null;
}

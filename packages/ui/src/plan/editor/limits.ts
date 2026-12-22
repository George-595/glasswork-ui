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

/** Why `after` may not replace `before`, in plain words; null when it may. */
export function limitProblem(before: PlanFloor, after: PlanFloor): string | null {
  const changed = <T extends { id: string }>(now: readonly T[], was: readonly T[]) => {
    const old = new Map(was.map((i) => [i.id, i]));
    return now.filter((i) => !same(i, old.get(i.id)));
  };
  const walls = changed(after.walls, before.walls);
  for (const w of walls) {
    if (!inReach(w.a) || !inReach(w.b)) return TOO_FAR;
    if (!(wallLength(w) >= MIN_WALL)) return `A wall must be at least ${MIN_WALL} mm long.`;
    if (!(w.thickness >= THICKNESS[0] && w.thickness <= THICKNESS[1]))
      return `Thickness must be ${THICKNESS[0]} to ${THICKNESS[1]} mm.`;
    if (w.height !== null && !(w.height >= MIN_OPENING && w.height <= after.height))
      return `Height must be ${MIN_OPENING} to ${after.height} mm, or blank for the ceiling.`;
  }
  const touched = new Set(walls.map((w) => w.id));
  const edited = new Set(changed(after.openings, before.openings).map((o) => o.id));
  for (const o of after.openings) {
    if (!edited.has(o.id) && !touched.has(o.wallId)) continue;
    const wall = after.walls.find((w) => w.id === o.wallId);
    if (!wall) continue;
    if (!(o.sill >= 0)) return 'A sill cannot be below the floor.';
    if (!(o.height >= MIN_OPENING)) return `An opening must be at least ${MIN_OPENING} mm high.`;
    if (wallLength(wall) < MIN_OPENING) return 'A door or window would no longer fit its wall.';
    if (o.sill + o.height > (wall.height ?? after.height))
      return 'A door or window would be taller than its wall.';
  }
  const outlines = new Map(before.areas.map((a) => [a.id, a.outline]));
  for (const a of after.areas) {
    if (same(a.outline, outlines.get(a.id))) continue;
    if (!a.outline.every(inReach)) return TOO_FAR;
    if (crossesItself(a.outline)) return 'That would make a room cross itself.';
    if (area(a.outline) < MIN_WALL ** 2) return 'That would leave a room with no space in it.';
  }
  return null;
}

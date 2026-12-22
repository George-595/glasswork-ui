/* Where a tap lands while drawing: on a wall's end if one is close, else on 0, 45 or 90 degrees
   from the last point if nearly so, else on the grid. */
import type { PlanPoint, PlanWall } from '../types';

export const END_SNAP_PX = 12;
export const ANGLE_SNAP_DEG = 7;

export interface SnapContext {
  walls: readonly PlanWall[];
  /** px per mm, so the end snap is the same size under the finger at any zoom. */
  scale: number;
  grid: number;
  from?: PlanPoint | null;
}

export function snapPoint(p: PlanPoint, { walls, scale, grid, from }: SnapContext): PlanPoint {
  let best: PlanPoint | null = null;
  let distance = END_SNAP_PX / scale;
  for (const wall of walls)
    for (const end of [wall.a, wall.b]) {
      const d = Math.hypot(end.x - p.x, end.y - p.y);
      if (d <= distance) {
        best = end;
        distance = d;
      }
    }
  if (best) return { x: best.x, y: best.y };
  const round = (n: number) => Math.round(n / grid) * grid || 0;
  if (from) {
    const dx = p.x - from.x;
    const dy = p.y - from.y;
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    const octant = Math.round(angle / 45);
    if (Math.abs(angle - octant * 45) <= ANGLE_SNAP_DEG) {
      const length = Math.hypot(dx, dy);
      const sx = Math.round(Math.cos((octant * Math.PI) / 4));
      const sy = Math.round(Math.sin((octant * Math.PI) / 4));
      // a diagonal keeps both legs equal, each on the grid
      const leg = round(sx && sy ? length / Math.SQRT2 : length);
      return { x: from.x + sx * leg, y: from.y + sy * leg };
    }
  }
  return { x: round(p.x), y: round(p.y) };
}

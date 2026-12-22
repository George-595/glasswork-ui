/* A view cone's arc, for the 2D plan and the 3D scene alike. Its size is bounded whatever the
   numbers say: a field of view that is not a number would otherwise be an endless loop. */
import type { PlanMarker, PlanPoint } from './types';

/** One point for each ten degrees, at most a full circle. */
const MAX_STEPS = 36;

/** The points along a marker's cone, or null when it has none that can be drawn. */
export function coneArc(m: PlanMarker): PlanPoint[] | null {
  const { cone, heading } = m;
  if (!cone || heading === undefined) return null;
  if (![cone.fov, cone.range, heading, m.x, m.y].every(Number.isFinite)) return null;
  const fov = Math.min(360, Math.max(0, cone.fov));
  const steps = Math.min(MAX_STEPS, Math.max(2, Math.ceil(fov / 10)));
  // headings are clockwise from plan +y
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = ((heading - fov / 2 + (fov * i) / steps) * Math.PI) / 180;
    return { x: m.x + Math.sin(a) * cone.range, y: m.y + Math.cos(a) * cone.range };
  });
}

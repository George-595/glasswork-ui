/* Where the button of a marker that is out of view waits. Left where it is, far outside the box,
   focusing it makes the browser scroll the whole page after it (and a 3D scene scrolled away
   gives its context up), so it is parked just inside, unseen, until focus pans to it. */
import type { PlanPoint } from './types';

export interface MarkerSpot extends PlanPoint {
  /** Out of view: PlanMarkers draws it unseen, unpressable and out of the others' way. */
  outside?: boolean;
}

/** Half a marker's button, px. */
const PARKED = 16;

/** `at` is null for a marker with no place on screen at all (behind a camera). */
export function parkOutside(at: PlanPoint | null, width: number, height: number): MarkerSpot {
  if (!at) return { x: width / 2, y: height - PARKED, outside: true };
  if (at.x >= 0 && at.x <= width && at.y >= 0 && at.y <= height) return at;
  const within = (n: number, length: number) => Math.min(length - PARKED, Math.max(PARKED, n));
  return { x: within(at.x, width), y: within(at.y, height), outside: true };
}

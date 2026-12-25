/* Which colour role paints what on a plan, for the 2D drawing and the 3D scene alike. The floor
   is calm paper; `plan-ground` is the line round it (3:1 against the page, so a room with no
   walls still has an edge) and the shaded side of a wall in 3D, whose cut top is `plan-wall`.
   tests/plan-contrast.test.ts holds each pair that is drawn on top of another to 3:1. */
import type { Role } from '@glassyard/colors';

export const PLAN_PAINT = {
  floor: 'sunken',
  /** What a see-through floor lies on in 3D, as the 2D plan's lies on its card. */
  under: 'surface-solid',
  outline: 'plan-ground',
  wall: 'plan-wall',
  wallSide: 'plan-ground',
  wallTop: 'plan-wall',
  doorLeaf: 'plan-wall',
  glass: 'plan-glass',
  /** The pane is pale, so it is framed. */
  glassEdge: 'plan-wall',
  /** Terrace dots, stair lines and a door's swing. */
  detail: 'plan-ground',
  tread: 'plan-ground',
  nosing: 'plan-wall',
  cone: 'plan-ground',
  /** A highlight's wash and an outlined area's edge. */
  live: 'info',
} as const satisfies Record<string, Role>;

/** A view cone's wash over the floor, under its one solid edge. */
export const CONE_WASH = 0.12;

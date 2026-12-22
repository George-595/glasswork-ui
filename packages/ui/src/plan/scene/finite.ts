/* What the 3D plan can draw of a model. A number that is not one (or an outline with no inside)
   would poison the camera and blank the picture, so whatever carries it is left out and the rest
   is drawn. Pure, and small: PlanScene asks before it fetches the engine. */
import { finiteFloor } from '../geometry';
import type { PlanFloor, PlanModel } from '../types';

const all = (...numbers: number[]) => numbers.every(Number.isFinite);
/* the plan's own rule for positions and widths, then what only 3D reads: heights and sills, and
   an outline with enough corners to fill */
function cleanFloor(floor: PlanFloor): PlanFloor {
  const flat = finiteFloor(floor);
  return {
    ...flat,
    walls: flat.walls.filter((w) => all(w.height ?? floor.height)),
    openings: flat.openings.filter((o) => all(o.sill, o.height)),
    areas: flat.areas.filter((a) => a.outline.length >= 3),
  };
}

export function drawableModel(model: PlanModel): PlanModel {
  return {
    floors: model.floors.filter((f) => all(f.elevation, f.height)).map(cleanFloor),
    markers: model.markers.filter((m) => all(m.x, m.y, m.z)),
  };
}

/** Whether a view has anything to show: a wall or an area on a floor it draws. */
export function hasSomething(model: PlanModel, floorId: string, stack: 'focus' | 'all'): boolean {
  const focus =
    model.floors.find((f) => f.id === floorId) ??
    model.floors.toSorted((a, b) => a.elevation - b.elevation)[0];
  return model.floors.some(
    (f) =>
      (stack === 'all' || f.elevation <= (focus?.elevation ?? 0)) &&
      (f.walls.length > 0 || f.areas.length > 0),
  );
}

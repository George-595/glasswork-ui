/* What the 3D plan can draw of a model. A number that is not one (or an outline with no inside)
   would poison the camera and blank the picture, so whatever carries it is left out and the rest
   is drawn. Pure, and small: PlanScene asks before it fetches the engine. */
import type { PlanFloor, PlanModel, PlanPoint } from '../types';

const all = (...numbers: number[]) => numbers.every(Number.isFinite);
const point = (p: PlanPoint) => all(p.x, p.y);

function cleanFloor(floor: PlanFloor): PlanFloor {
  return {
    ...floor,
    walls: floor.walls.filter(
      (w) => point(w.a) && point(w.b) && all(w.thickness, w.height ?? floor.height),
    ),
    openings: floor.openings.filter((o) => all(o.offset, o.width, o.sill, o.height)),
    areas: floor.areas.filter((a) => a.outline.length >= 3 && a.outline.every(point)),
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

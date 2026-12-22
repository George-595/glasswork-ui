/* What the editor's tools do to a floor, as pure functions: each takes a floor and gives a new
   one. Lengths are whole millimetres. */
import {
  pointAlong,
  pointInPolygon,
  polygonArea,
  projectOnSegment,
  wallDirection,
  wallLength,
} from '../geometry';
import type {
  PlanArea,
  PlanFloor,
  PlanOpening,
  PlanOpeningKind,
  PlanPoint,
  PlanWall,
} from '../types';

export type PlanSelection =
  | { kind: 'wall'; id: string }
  | { kind: 'end'; id: string; end: 'a' | 'b' }
  | { kind: 'opening'; id: string }
  | { kind: 'area'; id: string }
  | { kind: 'corner'; id: string; index: number }
  | { kind: 'marker'; id: string };

export const MIN_WALL = 100;
export const MIN_OPENING = 300;
export const OPENING_DEFAULTS: Record<
  PlanOpeningKind,
  { width: number; sill: number; height: number }
> = {
  door: { width: 900, sill: 0, height: 2040 },
  window: { width: 1200, sill: 900, height: 1200 },
  opening: { width: 1200, sill: 0, height: 2100 },
};

/** A fresh id: not one of `items`, and not one in `retired` (ids already deleted). */
export function newId(
  prefix: string,
  items: readonly { id: string }[],
  retired: ReadonlySet<string> = new Set(),
): string {
  const used = new Set([...items.map((i) => i.id), ...retired]);
  let n = items.length + 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

const whole = (p: PlanPoint): PlanPoint => ({ x: Math.round(p.x), y: Math.round(p.y) });
const shift = (p: PlanPoint, dx: number, dy: number) => whole({ x: p.x + dx, y: p.y + dy });
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** Keep an opening inside its wall: narrowed if the wall is shorter, then slid off the ends. */
export function fitOpening(o: PlanOpening, wall: PlanWall): PlanOpening {
  const length = wallLength(wall);
  const width = Math.round(clamp(o.width, MIN_OPENING, Math.max(MIN_OPENING, length)));
  const offset = Math.round(clamp(o.offset, width / 2, Math.max(width / 2, length - width / 2)));
  return { ...o, width, offset };
}

/* openings stay inside walls that changed length */
function refit(floor: PlanFloor): PlanFloor {
  const walls = new Map(floor.walls.map((w) => [w.id, w]));
  return {
    ...floor,
    openings: floor.openings.map((o) => {
      const wall = walls.get(o.wallId);
      return wall ? fitOpening(o, wall) : o;
    }),
  };
}

const mapWall = (floor: PlanFloor, id: string, to: (w: PlanWall) => PlanWall): PlanFloor =>
  refit({ ...floor, walls: floor.walls.map((w) => (w.id === id ? to(w) : w)) });
const mapArea = (floor: PlanFloor, id: string, to: (a: PlanArea) => PlanArea): PlanFloor => ({
  ...floor,
  areas: floor.areas.map((a) => (a.id === id ? to(a) : a)),
});

/** Move a whole wall with everything that meets it: other walls' ends on it, and the corners of
    areas drawn along it, so the rooms either side resize. */
function moveWall(floor: PlanFloor, wall: PlanWall, dx: number, dy: number): PlanFloor {
  const on = (p: PlanPoint, within: number) =>
    projectOnSegment(p, wall.a, wall.b).distance <= within;
  const end = (p: PlanPoint) => (on(p, 1) ? shift(p, dx, dy) : p);
  return refit({
    ...floor,
    walls: floor.walls.map((w) =>
      w.id === wall.id
        ? { ...w, a: shift(w.a, dx, dy), b: shift(w.b, dx, dy) }
        : { ...w, a: end(w.a), b: end(w.b) },
    ),
    areas: floor.areas.map((a) => ({
      ...a,
      outline: a.outline.map((p) => (on(p, wall.thickness / 2 + 1) ? shift(p, dx, dy) : p)),
    })),
  });
}

/** Move the selection by (dx, dy) mm. A marker is the app's to move, not the floor's. */
export function moveSelection(
  floor: PlanFloor,
  selection: PlanSelection,
  dx: number,
  dy: number,
): PlanFloor {
  switch (selection.kind) {
    case 'wall': {
      const wall = floor.walls.find((w) => w.id === selection.id);
      return wall ? moveWall(floor, wall, dx, dy) : floor;
    }
    case 'end':
      return mapWall(floor, selection.id, (w) => {
        const moved = { ...w, [selection.end]: shift(w[selection.end], dx, dy) };
        return wallLength(moved) >= MIN_WALL ? moved : w;
      });
    case 'opening': {
      const opening = floor.openings.find((o) => o.id === selection.id);
      const wall = floor.walls.find((w) => w.id === opening?.wallId);
      if (!opening || !wall) return floor;
      const d = wallDirection(wall);
      return setOpening(floor, opening.id, { offset: opening.offset + dx * d.x + dy * d.y });
    }
    case 'area':
      return mapArea(floor, selection.id, (a) => ({
        ...a,
        outline: a.outline.map((p) => shift(p, dx, dy)),
      }));
    case 'corner':
      return mapArea(floor, selection.id, (a) => ({
        ...a,
        outline: a.outline.map((p, i) => (i === selection.index ? shift(p, dx, dy) : p)),
      }));
    default:
      return floor;
  }
}

/* Walls, doors and windows are numbered by their place in the list. */
export function wallName(floor: PlanFloor, wall: PlanWall): string {
  return `Wall ${floor.walls.indexOf(wall) + 1}`;
}

export function openingName(floor: PlanFloor, o: PlanOpening): string {
  if (o.label) return o.label;
  const same = floor.openings.filter((p) => p.kind === o.kind);
  const kind = o.kind === 'door' ? 'Door' : o.kind === 'window' ? 'Window' : 'Opening';
  return `${kind} ${same.indexOf(o) + 1}`;
}

export function removeSelection(
  floor: PlanFloor,
  selection: PlanSelection,
): { floor: PlanFloor; message: string } {
  switch (selection.kind) {
    case 'wall':
    case 'end': {
      const wall = floor.walls.find((w) => w.id === selection.id);
      if (!wall) return { floor, message: '' };
      const openings = floor.openings.filter((o) => o.wallId !== selection.id);
      const lost = floor.openings.length - openings.length;
      return {
        floor: { ...floor, walls: floor.walls.filter((w) => w.id !== selection.id), openings },
        message: lost
          ? `${wallName(floor, wall)} deleted, with its ${lost === 1 ? 'opening' : `${lost} openings`}.`
          : `${wallName(floor, wall)} deleted.`,
      };
    }
    case 'opening': {
      const opening = floor.openings.find((o) => o.id === selection.id);
      if (!opening) return { floor, message: '' };
      return {
        floor: { ...floor, openings: floor.openings.filter((o) => o.id !== selection.id) },
        message: `${openingName(floor, opening)} deleted.`,
      };
    }
    case 'area': {
      const gone = floor.areas.find((a) => a.id === selection.id);
      if (!gone) return { floor, message: '' };
      return {
        floor: { ...floor, areas: floor.areas.filter((a) => a.id !== selection.id) },
        message: `${gone.label || 'Room'} deleted.`,
      };
    }
    case 'corner': {
      const area = floor.areas.find((a) => a.id === selection.id);
      if (!area || area.outline.length <= 3)
        return { floor, message: 'A room needs three corners.' };
      return {
        floor: mapArea(floor, selection.id, (a) => ({
          ...a,
          outline: a.outline.filter((_, i) => i !== selection.index),
        })),
        message: 'Corner deleted.',
      };
    }
    default:
      return { floor, message: '' };
  }
}

export function addWall(
  floor: PlanFloor,
  a: PlanPoint,
  b: PlanPoint,
  thickness = 100,
  retired?: ReadonlySet<string>,
): { floor: PlanFloor; id: string } | null {
  if (Math.hypot(b.x - a.x, b.y - a.y) < MIN_WALL) return null;
  const id = newId('wall-', floor.walls, retired);
  const wall: PlanWall = {
    id,
    a: whole(a),
    b: whole(b),
    thickness,
    height: null,
    exterior: false,
  };
  return { floor: { ...floor, walls: [...floor.walls, wall] }, id };
}

/** The wall nearest `p`, if within `tolerance` mm of its face. */
export function wallAt(floor: PlanFloor, p: PlanPoint, tolerance: number): PlanWall | null {
  let best: PlanWall | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (const wall of floor.walls) {
    const d = projectOnSegment(p, wall.a, wall.b).distance - wall.thickness / 2;
    if (d <= tolerance && d < distance) {
      best = wall;
      distance = d;
    }
  }
  return best;
}

/** A door or window where the wall was tapped, clamped inside it; null off a wall. */
export function addOpening(
  floor: PlanFloor,
  kind: PlanOpeningKind,
  at: PlanPoint,
  tolerance: number,
  retired?: ReadonlySet<string>,
): { floor: PlanFloor; id: string } | null {
  const wall = wallAt(floor, at, tolerance);
  if (!wall || wallLength(wall) < MIN_OPENING) return null;
  const id = newId(`${kind}-`, floor.openings, retired);
  const size = OPENING_DEFAULTS[kind];
  const ceiling = wall.height ?? floor.height;
  const sill = Math.min(size.sill, Math.max(0, ceiling - MIN_OPENING));
  const opening = fitOpening(
    {
      id,
      wallId: wall.id,
      kind,
      offset: projectOnSegment(at, wall.a, wall.b).offset,
      width: size.width,
      sill,
      height: Math.min(size.height, ceiling - sill),
    },
    wall,
  );
  return { floor: { ...floor, openings: [...floor.openings, opening] }, id };
}

export function addArea(
  floor: PlanFloor,
  outline: readonly PlanPoint[],
  retired?: ReadonlySet<string>,
): { floor: PlanFloor; id: string } | null {
  if (outline.length < 3 || Math.abs(polygonArea(outline)) < MIN_WALL ** 2) return null;
  const id = newId('area-', floor.areas, retired);
  const points = outline.map(whole);
  const area: PlanArea = {
    id,
    label: `Room ${floor.areas.length + 1}`,
    kind: 'room',
    link: null,
    outline: polygonArea(points) < 0 ? points.toReversed() : points,
  };
  return { floor: { ...floor, areas: [...floor.areas, area] }, id };
}

export function setWall(floor: PlanFloor, id: string, patch: Partial<PlanWall>): PlanFloor {
  return mapWall(floor, id, (w) => ({ ...w, ...patch }));
}

export function setOpening(floor: PlanFloor, id: string, patch: Partial<PlanOpening>): PlanFloor {
  return refit({
    ...floor,
    openings: floor.openings.map((o) => (o.id === id ? { ...o, ...patch } : o)),
  });
}

export function setArea(floor: PlanFloor, id: string, patch: Partial<PlanArea>): PlanFloor {
  return mapArea(floor, id, (a) => ({ ...a, ...patch }));
}

/** What is under `p`: a wall's end, an opening, a wall, an area's corner, then the smallest area. */
export function hitTest(floor: PlanFloor, p: PlanPoint, tolerance: number): PlanSelection | null {
  const near = (q: PlanPoint) => Math.hypot(q.x - p.x, q.y - p.y) <= tolerance;
  for (const wall of floor.walls)
    for (const end of ['a', 'b'] as const)
      if (near(wall[end])) return { kind: 'end', id: wall.id, end };
  const wall = wallAt(floor, p, tolerance);
  if (wall) {
    const { offset } = projectOnSegment(p, wall.a, wall.b);
    const opening = floor.openings.find(
      (o) => o.wallId === wall.id && Math.abs(o.offset - offset) <= o.width / 2,
    );
    return opening ? { kind: 'opening', id: opening.id } : { kind: 'wall', id: wall.id };
  }
  for (const area of floor.areas) {
    const index = area.outline.findIndex(near);
    if (index >= 0) return { kind: 'corner', id: area.id, index };
  }
  const inside = floor.areas
    .filter((a) => pointInPolygon(p, a.outline))
    .toSorted((a, b) => Math.abs(polygonArea(a.outline)) - Math.abs(polygonArea(b.outline)))[0];
  return inside ? { kind: 'area', id: inside.id } : null;
}

/** The middle of an opening, in plan space. */
export function openingCentre(floor: PlanFloor, o: PlanOpening): PlanPoint | null {
  const wall = floor.walls.find((w) => w.id === o.wallId);
  return wall ? pointAlong(wall, o.offset) : null;
}

/** Is the selected item itself under `p`? Only it may then be dragged by a finger. */
export function underPoint(
  floor: PlanFloor,
  selection: PlanSelection,
  p: PlanPoint,
  tolerance: number,
): boolean {
  const near = (q: PlanPoint | undefined) =>
    q !== undefined && Math.hypot(q.x - p.x, q.y - p.y) <= tolerance;
  switch (selection.kind) {
    case 'wall':
    case 'end': {
      const wall = floor.walls.find((w) => w.id === selection.id);
      if (!wall) return false;
      if (selection.kind === 'end') return near(wall[selection.end]);
      return projectOnSegment(p, wall.a, wall.b).distance <= wall.thickness / 2 + tolerance;
    }
    case 'opening': {
      const o = floor.openings.find((q) => q.id === selection.id);
      const wall = floor.walls.find((w) => w.id === o?.wallId);
      if (!o || !wall) return false;
      const on = projectOnSegment(p, wall.a, wall.b);
      return (
        on.distance <= wall.thickness / 2 + tolerance &&
        Math.abs(on.offset - o.offset) <= o.width / 2 + tolerance
      );
    }
    case 'area':
    case 'corner': {
      const area = floor.areas.find((a) => a.id === selection.id);
      if (!area) return false;
      if (selection.kind === 'corner') return near(area.outline[selection.index]);
      return pointInPolygon(p, area.outline);
    }
    default:
      return false;
  }
}

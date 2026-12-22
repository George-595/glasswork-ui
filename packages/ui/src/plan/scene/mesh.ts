/* The plan as triangles: wall boxes between openings, area slabs, window panes, stairs as eight
   steps, view cones as fans. Pure. A vertex carries a palette slot, never a colour. Opaque
   triangles come first; what is see-through follows in ranges, each with its opacity. */
import { floorBounds, wallLength, wallQuad, wallSegments } from '../geometry';
import { CONE_WASH, PLAN_PAINT } from '../paint';
import type { PlanArea, PlanFloor, PlanMarker, PlanModel, PlanPoint, PlanTone } from '../types';
import { type Bounds3, toWorld, type Vec3 } from './math';
import { type PaletteRole, slot } from './palette';
import { triangulate } from './triangulate';

export interface SceneView {
  floorId: string;
  /** 'focus': the floor and those below it. 'all': every floor, drawn further apart. */
  stack: 'focus' | 'all';
  /** Walls stop at CUT_HEIGHT, so rooms can be seen into. */
  cut: boolean;
}

export interface MeshRange {
  start: number;
  count: number;
  alpha: number;
}

export interface Mesh {
  positions: Float32Array;
  normals: Float32Array;
  colours: Uint8Array;
  /** Vertices, from the start, that hide what is behind them. */
  opaqueCount: number;
  transparentRanges: MeshRange[];
}

export const CUT_HEIGHT = 1500;
export const STACK_GAP = 1500;
export const STEPS = 8;
const FADED = 0.45;
const PANE = 0.35;
/** Lines on the floor and the window frames, mm across. */
const LINE = 40;

const TONE_SLOTS: Record<PlanTone, PaletteRole> = {
  neutral: PLAN_PAINT.floor,
  brand: 'brand-soft',
  info: 'info-soft',
  success: 'success-soft',
  warning: 'warning-soft',
  danger: 'danger-soft',
};

export interface ShownFloor {
  floor: PlanFloor;
  /** Metres its ground is drawn above zero. */
  lift: number;
  faded: boolean;
}

/** The floors a view draws, lowest first. An unknown floor id shows the lowest. */
export function shownFloors(model: PlanModel, view: SceneView): ShownFloor[] {
  const floors = model.floors.toSorted((a, b) => a.elevation - b.elevation);
  const focus = floors.find((f) => f.id === view.floorId) ?? floors[0];
  if (!focus) return [];
  return floors.flatMap((floor, index) => {
    if (view.stack === 'focus' && floor.elevation > focus.elevation) return [];
    const spread = view.stack === 'all' ? index * STACK_GAP : 0;
    return [
      {
        floor,
        lift: (floor.elevation + spread) / 1000,
        faded: floor.elevation < focus.elevation,
      },
    ];
  });
}

/** The box the camera fits: the floor looked at, or every floor when all are shown. */
export function viewBounds(model: PlanModel, view: SceneView): Bounds3 {
  const shown = shownFloors(model, view);
  const focus = shown.find((s) => s.floor.id === view.floorId) ?? shown[0];
  const fitted = view.stack === 'all' ? shown : focus ? [focus] : [];
  const boxes = fitted.map(({ floor, lift }) => {
    const b = floorBounds(floor) ?? { minX: -5000, minY: -3500, maxX: 5000, maxY: 3500 };
    const height = view.cut ? Math.min(floor.height, CUT_HEIGHT) : floor.height;
    return { min: toWorld(b.minX, b.maxY, 0, lift), max: toWorld(b.maxX, b.minY, height, lift) };
  });
  if (boxes.length === 0) return { min: [-5, 0, -3.5], max: [5, 1.5, 3.5] };
  const edge = (pick: (...n: number[]) => number, side: 'min' | 'max'): Vec3 => [
    pick(...boxes.map((b) => b[side][0])),
    pick(...boxes.map((b) => b[side][1])),
    pick(...boxes.map((b) => b[side][2])),
  ];
  return { min: edge(Math.min, 'min'), max: edge(Math.max, 'max') };
}

/** Triangles being gathered. */
class Builder {
  positions: number[] = [];
  normals: number[] = [];
  colours: number[] = [];

  get count() {
    return this.colours.length;
  }

  triangle(a: Vec3, b: Vec3, c: Vec3, normal: Vec3, colour: number) {
    for (const point of [a, b, c]) {
      this.positions.push(...point);
      this.normals.push(...normal);
      this.colours.push(colour);
    }
  }

  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, normal: Vec3, colour: number) {
    this.triangle(a, b, c, normal, colour);
    this.triangle(a, c, d, normal, colour);
  }

  /** An upright prism on a four-cornered footprint, from `bottom` to `top` mm above the floor. */
  box(
    corners: readonly PlanPoint[],
    bottom: number,
    top: number,
    lift: number,
    side: number,
    cap: number,
  ) {
    const at = (p: PlanPoint, z: number) => toWorld(p.x, p.y, z, lift);
    const mx = corners.reduce((sum, p) => sum + p.x, 0) / corners.length;
    const my = corners.reduce((sum, p) => sum + p.y, 0) / corners.length;
    corners.forEach((p, i) => {
      const q = corners[(i + 1) % corners.length] as PlanPoint;
      // the face's normal, turned to point away from the middle
      let nx = q.y - p.y;
      let ny = p.x - q.x;
      if (nx * ((p.x + q.x) / 2 - mx) + ny * ((p.y + q.y) / 2 - my) < 0) {
        nx = -nx;
        ny = -ny;
      }
      const length = Math.hypot(nx, ny) || 1;
      const normal: Vec3 = [nx / length, 0, -ny / length];
      this.quad(at(p, bottom), at(q, bottom), at(q, top), at(p, top), normal, side);
    });
    const [a, b, c, d] = corners as [PlanPoint, PlanPoint, PlanPoint, PlanPoint];
    this.quad(at(a, top), at(b, top), at(c, top), at(d, top), [0, 1, 0], cap);
    if (bottom > 0) {
      this.quad(at(a, bottom), at(b, bottom), at(c, bottom), at(d, bottom), [0, -1, 0], side);
    }
  }
}

/** A flat line on the floor, `z` mm above it. */
function stroke(
  out: Builder,
  a: PlanPoint,
  b: PlanPoint,
  z: number,
  lift: number,
  role: PaletteRole,
) {
  const wall = { id: '', a, b, thickness: LINE, height: null, exterior: false };
  const [p, q, r, s] = wallQuad(wall).map((c) => toWorld(c.x, c.y, z, lift)) as Vec3[];
  out.quad(p as Vec3, q as Vec3, r as Vec3, s as Vec3, [0, 1, 0], slot(role));
}

/** A floor area and the line round it. Floor roles may be see-through, so each goes over an
    opaque base, in its own layer. */
function slab(out: Builder, washes: Builder, area: PlanArea, lift: number) {
  // stairs lie inside another area: a hair higher, so the two do not fight
  const z = area.kind === 'stairs' ? 4 : 0;
  const tone = slot(TONE_SLOTS[area.tone ?? 'neutral']);
  const indices = triangulate(area.outline);
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.slice(i, i + 3).map((index) => {
      const p = area.outline[index] as PlanPoint;
      return toWorld(p.x, p.y, z, lift);
    }) as [Vec3, Vec3, Vec3];
    out.triangle(a, b, c, [0, 1, 0], slot(PLAN_PAINT.under));
    // the very same triangle: equal depth passes, so the wash lands on its base
    washes.triangle(a, b, c, [0, 1, 0], tone);
  }
  area.outline.forEach((p, i) => {
    const next = area.outline[(i + 1) % area.outline.length] as PlanPoint;
    stroke(out, p, next, z + 6, lift, PLAN_PAINT.outline);
  });
}

/** Eight steps filling the area's box, rising along its longer side. */
function stairs(out: Builder, area: PlanArea, rise: number, lift: number) {
  const xs = area.outline.map((p) => p.x);
  const ys = area.outline.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const alongY = maxY - minY >= maxX - minX;
  const run = (alongY ? maxY - minY : maxX - minX) / STEPS;
  for (let i = 0; i < STEPS; i++) {
    const from = (alongY ? minY : minX) + i * run;
    const to = from + run;
    const [left, right, near, far] = alongY ? [minX, maxX, from, to] : [from, to, minY, maxY];
    const corners = [
      { x: left, y: near },
      { x: right, y: near },
      { x: right, y: far },
      { x: left, y: far },
    ];
    const top = ((i + 1) * rise) / STEPS;
    const tread = slot(PLAN_PAINT.tread);
    out.box(corners, 0, top, lift, tread, tread);
    // the step's front edge, in ink: it tells one tread from the next and from the floor
    const edge = (alongY ? corners[1] : corners[3]) as PlanPoint;
    stroke(out, corners[0] as PlanPoint, edge, top + 4, lift, PLAN_PAINT.nosing);
  }
}

function walls(out: Builder, panes: Builder, floor: PlanFloor, lift: number, cut: boolean) {
  const limit = cut ? CUT_HEIGHT : Number.POSITIVE_INFINITY;
  for (const wall of floor.walls) {
    const length = wallLength(wall);
    for (const part of wallSegments(wall, floor.openings, floor.height)) {
      const top = Math.min(part.top, limit);
      if (top <= part.bottom) continue;
      // past its ends by half its thickness, so corners close
      const from = part.from <= 0.5 ? -wall.thickness / 2 : part.from;
      const to = part.to >= length - 0.5 ? length + wall.thickness / 2 : part.to;
      const side = slot(PLAN_PAINT.wallSide);
      const cap = slot(PLAN_PAINT.wallTop);
      out.box(wallQuad(wall, from, to), part.bottom, top, lift, side, cap);
    }
    for (const opening of floor.openings) {
      if (opening.wallId !== wall.id || opening.kind !== 'window') continue;
      const from = Math.max(0, opening.offset - opening.width / 2);
      const to = Math.min(length, opening.offset + opening.width / 2);
      const top = Math.min(opening.sill + opening.height, wall.height ?? floor.height, limit);
      if (to <= from || top <= opening.sill) continue;
      // a single sheet down the middle of the wall
      const [a, b] = wallQuad({ ...wall, thickness: 0 }, from, to);
      panes.quad(
        toWorld(a.x, a.y, opening.sill, lift),
        toWorld(b.x, b.y, opening.sill, lift),
        toWorld(b.x, b.y, top, lift),
        toWorld(a.x, a.y, top, lift),
        [0, 1, 0],
        slot(PLAN_PAINT.glass),
      );
      // a frame round the pale glass: head, sill and both jambs
      const frame = slot(PLAN_PAINT.glassEdge);
      const rail = (x0: number, x1: number, z0: number, z1: number) =>
        out.box(wallQuad({ ...wall, thickness: LINE }, x0, x1), z0, z1, lift, frame, frame);
      rail(from, to, opening.sill, opening.sill + LINE);
      rail(from, to, top - LINE, top);
      rail(from, from + LINE, opening.sill, top);
      rail(to - LINE, to, opening.sill, top);
    }
  }
}

/** A view cone lying just above the floor: a light wash and one solid edge. Headings are
    clockwise from plan +y. */
function cone(out: Builder, edges: Builder, marker: PlanMarker, lift: number) {
  if (!marker.cone || marker.heading === undefined) return;
  const { fov, range } = marker.cone;
  const start = marker.heading - fov / 2;
  const steps = Math.max(2, Math.ceil(fov / 10));
  const rim = (i: number): PlanPoint => {
    const angle = (start + (fov * i) / steps) * (Math.PI / 180);
    return { x: marker.x + Math.sin(angle) * range, y: marker.y + Math.cos(angle) * range };
  };
  const flat = (p: PlanPoint) => toWorld(p.x, p.y, 30, lift);
  for (let i = 0; i < steps; i++) {
    const [from, to] = [rim(i), rim(i + 1)];
    out.triangle(flat(marker), flat(from), flat(to), [0, 1, 0], slot(PLAN_PAINT.cone));
    stroke(edges, from, to, 31, lift, PLAN_PAINT.cone);
  }
  stroke(edges, marker, rim(0), 31, lift, PLAN_PAINT.cone);
  stroke(edges, rim(steps), marker, 31, lift, PLAN_PAINT.cone);
}

export function buildMesh(model: PlanModel, view: SceneView): Mesh {
  const solid = new Builder();
  const faded = new Builder();
  const fadedWashes = new Builder();
  const fadedPanes = new Builder();
  const washes = new Builder();
  const panes = new Builder();
  const cones = new Builder();
  const edges = new Builder();
  const highest = Math.max(...model.floors.map((f) => f.elevation));

  for (const { floor, lift, faded: below } of shownFloors(model, view)) {
    const out = below ? faded : solid;
    for (const area of floor.areas) {
      slab(out, below ? fadedWashes : washes, area, lift);
      // steps go somewhere: none rise from the top floor of several
      if (area.kind === 'stairs' && (floor.elevation < highest || model.floors.length === 1)) {
        stairs(out, area, view.cut ? Math.min(floor.height, CUT_HEIGHT) : floor.height, lift);
      }
    }
    walls(out, below ? fadedPanes : panes, floor, lift, view.cut);
    if (below) continue;
    for (const marker of model.markers) {
      if (marker.floorId === floor.id && floor.id === view.floorId)
        cone(cones, edges, marker, lift);
    }
  }

  const layers: [Builder, number][] = [
    [faded, FADED],
    [fadedWashes, FADED],
    [fadedPanes, PANE * FADED],
    [washes, 1],
    [panes, PANE],
    [cones, CONE_WASH],
    [edges, 1],
  ];
  const transparentRanges: MeshRange[] = [];
  let start = solid.count;
  for (const [layer, alpha] of layers) {
    if (layer.count > 0) transparentRanges.push({ start, count: layer.count, alpha });
    start += layer.count;
  }
  const all = [solid, ...layers.map(([layer]) => layer)];
  return {
    positions: new Float32Array(all.flatMap((b) => b.positions)),
    normals: new Float32Array(all.flatMap((b) => b.normals)),
    colours: new Uint8Array(all.flatMap((b) => b.colours)),
    opaqueCount: solid.count,
    transparentRanges,
  };
}

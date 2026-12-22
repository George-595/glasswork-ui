/* Plan geometry: pure functions shared by the 2D plan, the editor and the 3D scene.
   Plan space is millimetres, x right and y up; screen space is CSS px, y down. */
import type { PlanFloor, PlanOpening, PlanPoint, PlanWall } from './types';

export interface PlanBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function wallLength(wall: PlanWall): number {
  return Math.hypot(wall.b.x - wall.a.x, wall.b.y - wall.a.y);
}

/** Unit vector from a to b (along x for a wall of no length). */
export function wallDirection(wall: PlanWall): PlanPoint {
  const len = wallLength(wall);
  if (len === 0) return { x: 1, y: 0 };
  return { x: (wall.b.x - wall.a.x) / len, y: (wall.b.y - wall.a.y) / len };
}

/** The point on the wall's centre line `offset` mm from a. */
export function pointAlong(wall: PlanWall, offset: number): PlanPoint {
  const d = wallDirection(wall);
  return { x: wall.a.x + d.x * offset, y: wall.a.y + d.y * offset };
}

/** The nearest point on segment a-b: how far along (mm from a) and how far away. */
export function projectOnSegment(
  p: PlanPoint,
  a: PlanPoint,
  b: PlanPoint,
): { offset: number; distance: number; point: PlanPoint } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  const t =
    len === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len ** 2));
  const point = { x: a.x + dx * t, y: a.y + dy * t };
  return { offset: t * len, distance: Math.hypot(p.x - point.x, p.y - point.y), point };
}

/** A stretch of wall to draw: `from` to `to` along the wall, `bottom` to `top` above the floor. */
export interface WallSegment {
  from: number;
  to: number;
  bottom: number;
  top: number;
  /** Runs the wall's whole height: the 2D plan draws only these, so openings show as gaps. */
  solid: boolean;
}

/** A wall cut by its openings: full-height runs between them, plus what is left below a sill and
    above a head. Openings on other walls are ignored; ones past an end are clipped. */
export function wallSegments(
  wall: PlanWall,
  openings: readonly PlanOpening[],
  floorHeight = 2400,
): WallSegment[] {
  const length = wallLength(wall);
  const height = wall.height ?? floorHeight;
  const out: WallSegment[] = [];
  let cursor = 0;
  const run = (to: number) => {
    if (to - cursor > 0.5) out.push({ from: cursor, to, bottom: 0, top: height, solid: true });
  };
  const mine = openings.filter((o) => o.wallId === wall.id).toSorted((p, q) => p.offset - q.offset);
  for (const o of mine) {
    const from = Math.max(cursor, o.offset - o.width / 2, 0);
    const to = Math.min(length, o.offset + o.width / 2);
    if (to <= from) continue;
    run(from);
    const sill = Math.min(o.sill, height);
    const head = Math.min(o.sill + o.height, height);
    if (sill > 0) out.push({ from, to, bottom: 0, top: sill, solid: false });
    if (head < height) out.push({ from, to, bottom: head, top: height, solid: false });
    cursor = to;
  }
  run(length);
  return out;
}

/** The four corners of a stretch of wall at its thickness: left of from, left of to, right of to,
    right of from (left and right as seen walking from a to b). `from` and `to` may pass the ends. */
export function wallQuad(
  wall: PlanWall,
  from = 0,
  to = wallLength(wall),
): [PlanPoint, PlanPoint, PlanPoint, PlanPoint] {
  const d = wallDirection(wall);
  const n = { x: (-d.y * wall.thickness) / 2, y: (d.x * wall.thickness) / 2 };
  const p = pointAlong(wall, from);
  const q = pointAlong(wall, to);
  return [
    { x: p.x + n.x, y: p.y + n.y },
    { x: q.x + n.x, y: q.y + n.y },
    { x: q.x - n.x, y: q.y - n.y },
    { x: p.x - n.x, y: p.y - n.y },
  ];
}

export function pointInPolygon(p: PlanPoint, outline: readonly PlanPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[i] as PlanPoint;
    const b = outline[j] as PlanPoint;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
      inside = !inside;
  }
  return inside;
}

/** Signed area: positive for an anticlockwise outline. */
export function polygonArea(outline: readonly PlanPoint[]): number {
  let sum = 0;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[j] as PlanPoint;
    const b = outline[i] as PlanPoint;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

/* distance from p to the outline: positive inside, negative outside */
function insideDistance(p: PlanPoint, outline: readonly PlanPoint[]): number {
  let min = Number.POSITIVE_INFINITY;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++)
    min = Math.min(
      min,
      projectOnSegment(p, outline[j] as PlanPoint, outline[i] as PlanPoint).distance,
    );
  return pointInPolygon(p, outline) ? min : -min;
}

/** Where to put an area's label: the point inside the outline furthest from every edge (a pole of
    inaccessibility), found by splitting square cells and keeping those that could still do better. */
export function labelPoint(outline: readonly PlanPoint[]): PlanPoint {
  const bounds = boundsOf(outline);
  if (!bounds) return { x: 0, y: 0 };
  const { minX, minY, maxX, maxY } = bounds;
  const width = maxX - minX;
  const height = maxY - minY;
  const centre = { x: minX + width / 2, y: minY + height / 2 };
  const size = Math.min(width, height);
  if (size <= 0) return centre;
  const precision = Math.max(width, height) / 200;
  const cell = (x: number, y: number, half: number) => {
    const d = insideDistance({ x, y }, outline);
    return { x, y, half, d, max: d + half * Math.SQRT2 };
  };
  let best = cell(centre.x, centre.y, 0);
  const queue: (typeof best)[] = [];
  for (let x = minX; x < maxX; x += size)
    for (let y = minY; y < maxY; y += size) queue.push(cell(x + size / 2, y + size / 2, size / 2));
  for (let steps = 0; queue.length > 0 && steps < 4000; steps++) {
    let top = 0;
    for (let i = 1; i < queue.length; i++)
      if ((queue[i] as typeof best).max > (queue[top] as typeof best).max) top = i;
    const next = queue.splice(top, 1)[0] as typeof best;
    if (next.d > best.d) best = next;
    if (next.max - best.d <= precision) continue;
    const half = next.half / 2;
    for (const dx of [-half, half])
      for (const dy of [-half, half]) queue.push(cell(next.x + dx, next.y + dy, half));
  }
  return { x: best.x, y: best.y };
}

export function boundsOf(points: Iterable<PlanPoint>): PlanBounds | null {
  let out: PlanBounds | null = null;
  for (const p of points) {
    out ??= { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
    out.minX = Math.min(out.minX, p.x);
    out.minY = Math.min(out.minY, p.y);
    out.maxX = Math.max(out.maxX, p.x);
    out.maxY = Math.max(out.maxY, p.y);
  }
  return out;
}

/** Everything a floor draws (walls and areas) plus any extra points; null for an empty floor. */
export function floorBounds(floor: PlanFloor, extra: readonly PlanPoint[] = []): PlanBounds | null {
  return boundsOf([
    ...floor.walls.flatMap((w) => [w.a, w.b]),
    ...floor.areas.flatMap((a) => a.outline),
    ...extra,
  ]);
}

/** screen.x = x + plan.x * scale; screen.y = y - plan.y * scale. `scale` is px per mm. */
export interface PlanTransform {
  scale: number;
  x: number;
  y: number;
}

/** The transform that shows `bounds` whole and centred in a `width` by `height` px box. An empty
    floor shows 10 m by 7 m around the origin. */
export function fitTransform(
  bounds: PlanBounds | null,
  width: number,
  height: number,
  padding = 32,
): PlanTransform {
  const b = bounds ?? { minX: -5000, minY: -3500, maxX: 5000, maxY: 3500 };
  const scale = Math.min(
    Math.max(1, width - 2 * padding) / Math.max(1000, b.maxX - b.minX),
    Math.max(1, height - 2 * padding) / Math.max(1000, b.maxY - b.minY),
  );
  return {
    scale,
    x: width / 2 - ((b.minX + b.maxX) / 2) * scale,
    y: height / 2 + ((b.minY + b.maxY) / 2) * scale,
  };
}

export function planToScreen(t: PlanTransform, p: PlanPoint): PlanPoint {
  return { x: t.x + p.x * t.scale, y: t.y - p.y * t.scale };
}

export function screenToPlan(t: PlanTransform, s: PlanPoint): PlanPoint {
  return { x: (s.x - t.x) / t.scale, y: (t.y - s.y) / t.scale };
}

/** Move apart screen points closer than `near` px: each crowd is set evenly around a circle at its
    centre, at least `radius` px out and wide enough to keep neighbours `near` apart. Returns the
    points in the order given; a point with no neighbour is returned unmoved. */
export function spreadMarkers(points: readonly PlanPoint[], near = 40, radius = 24): PlanPoint[] {
  let out: PlanPoint[] = points.map((p) => ({ ...p }));
  let groups = points.map((_, i) => [i]);
  // spreading one crowd can push it into a neighbour: merge and lay out again until nothing moves
  for (let pass = 0; pass < points.length; pass++) {
    let merged = false;
    for (let i = 0; i < groups.length; i++)
      for (let j = groups.length - 1; j > i; j--) {
        const a = groups[i] as number[];
        const b = groups[j] as number[];
        const touching = a.some((p) =>
          b.some((q) => {
            const m = out[p] as PlanPoint;
            const n = out[q] as PlanPoint;
            return Math.hypot(m.x - n.x, m.y - n.y) < near - 0.01;
          }),
        );
        if (!touching) continue;
        a.push(...b);
        groups.splice(j, 1);
        merged = true;
      }
    if (!merged) break;
    out = points.map((p) => ({ ...p }));
    for (const group of groups) {
      if (group.length < 2) continue;
      group.sort((p, q) => p - q);
      const centre = group.reduce(
        (c, i) => ({
          x: c.x + (points[i] as PlanPoint).x / group.length,
          y: c.y + (points[i] as PlanPoint).y / group.length,
        }),
        { x: 0, y: 0 },
      );
      const r = Math.max(radius, near / (2 * Math.sin(Math.PI / group.length)));
      group.forEach((i, k) => {
        const angle = Math.PI + (2 * Math.PI * k) / group.length;
        // rounded: a server and a browser may differ in the last digits of a sine
        out[i] = {
          x: Math.round((centre.x + r * Math.cos(angle)) * 100) / 100,
          y: Math.round((centre.y + r * Math.sin(angle)) * 100) / 100,
        };
      });
    }
    groups = [...groups];
  }
  return out;
}

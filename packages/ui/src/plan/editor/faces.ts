/* "Fill from walls": the smallest closed loop of walls around a point. The walls are cut where
   they cross or meet, dead ends are dropped, and each face of what is left is walked once. */
import { pointInPolygon, polygonArea, projectOnSegment } from '../geometry';
import type { PlanPoint, PlanWall } from '../types';

/* ends closer than this are the same corner */
const JOIN = 20;

function crossing(a: PlanWall, b: PlanWall): PlanPoint | null {
  const rx = a.b.x - a.a.x;
  const ry = a.b.y - a.a.y;
  const sx = b.b.x - b.a.x;
  const sy = b.b.y - b.a.y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-6) return null;
  const t = ((b.a.x - a.a.x) * sy - (b.a.y - a.a.y) * sx) / den;
  const u = ((b.a.x - a.a.x) * ry - (b.a.y - a.a.y) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { x: a.a.x + rx * t, y: a.a.y + ry * t } : null;
}

/** The corners of the face holding `at`, anticlockwise, on the walls' centre lines; null when no
    loop of walls goes round it. */
export function faceAt(walls: readonly PlanWall[], at: PlanPoint): PlanPoint[] | null {
  const nodes: PlanPoint[] = [];
  const node = (p: PlanPoint) => {
    const found = nodes.findIndex((n) => Math.hypot(n.x - p.x, n.y - p.y) <= JOIN);
    return found >= 0 ? found : nodes.push({ x: p.x, y: p.y }) - 1;
  };
  const links = new Map<number, Set<number>>();
  const link = (a: number, b: number) => {
    if (a === b) return;
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const)
      links.set(from, (links.get(from) ?? new Set<number>()).add(to));
  };
  for (const wall of walls) {
    const cuts: PlanPoint[] = [wall.a, wall.b];
    for (const other of walls) {
      if (other === wall) continue;
      const x = crossing(wall, other);
      if (x) cuts.push(x);
      for (const end of [other.a, other.b]) {
        const near = projectOnSegment(end, wall.a, wall.b);
        if (near.distance <= JOIN) cuts.push(near.point);
      }
    }
    const along = cuts
      .map((p) => ({ p, t: projectOnSegment(p, wall.a, wall.b).offset }))
      .toSorted((p, q) => p.t - q.t)
      .map((c) => node(c.p));
    for (let i = 1; i < along.length; i++) link(along[i - 1] as number, along[i] as number);
  }
  // a wall that leads nowhere bounds no room
  for (let pruned = true; pruned; ) {
    pruned = false;
    for (const [n, to] of links) {
      if (to.size > 1) continue;
      for (const m of to) links.get(m)?.delete(n);
      links.delete(n);
      pruned = true;
    }
  }
  const angle = (from: number, to: number) => {
    const a = nodes[from] as PlanPoint;
    const b = nodes[to] as PlanPoint;
    return Math.atan2(b.y - a.y, b.x - a.x);
  };
  const seen = new Set<string>();
  let best: PlanPoint[] | null = null;
  for (const [start, to] of links)
    for (const second of to) {
      const loop: number[] = [];
      let a = start;
      let b = second;
      while (!seen.has(`${a}>${b}`)) {
        seen.add(`${a}>${b}`);
        loop.push(a);
        // turn as far left as the walls allow: the next edge clockwise from the way back
        const back = angle(b, a);
        const turn = (n: number) =>
          (back - angle(b, n) + 4 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
        const next = [...(links.get(b) ?? [])].toSorted((p, q) => turn(p) - turn(q))[0];
        if (next === undefined) break;
        a = b;
        b = next;
      }
      const outline = loop.map((n) => nodes[n] as PlanPoint);
      const area = polygonArea(outline);
      if (area > 0 && pointInPolygon(at, outline) && (!best || area < polygonArea(best)))
        best = outline;
    }
  // corners in the middle of a straight run say nothing
  return (
    best?.filter((p, i, all) => {
      const before = all[(i + all.length - 1) % all.length] as PlanPoint;
      const after = all[(i + 1) % all.length] as PlanPoint;
      return projectOnSegment(p, before, after).distance > 1;
    }) ?? null
  );
}

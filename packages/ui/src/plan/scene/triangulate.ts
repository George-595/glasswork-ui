/* Ear clipping for a simple polygon (the plan's areas: up to 64 corners, either winding). Pure. */

export interface Point2 {
  x: number;
  y: number;
}

/** Twice the signed area of a triangle: positive when a, b, c turn anticlockwise. */
const turn = (a: Point2, b: Point2, c: Point2) =>
  (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

/** Inside or on the edge of the anticlockwise triangle. */
const within = (p: Point2, a: Point2, b: Point2, c: Point2) =>
  turn(a, b, p) >= 0 && turn(b, c, p) >= 0 && turn(c, a, p) >= 0;

const same = (a: Point2, b: Point2) => a.x === b.x && a.y === b.y;

/** Twice the polygon's signed area (positive: anticlockwise). */
export function signedArea2(points: readonly Point2[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i] as Point2;
    const b = points[(i + 1) % points.length] as Point2;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum;
}

/** The index of an ear in the ring of corners still to cut, or of a corner that adds no area. */
function findEar(points: readonly Point2[], ring: readonly number[]): number {
  const corner = (i: number) => points[ring[(i + ring.length) % ring.length] as number] as Point2;
  for (let i = 0; i < ring.length; i++) {
    const a = corner(i - 1);
    const b = corner(i);
    const c = corner(i + 1);
    const bend = turn(a, b, c);
    if (bend === 0) return i;
    if (bend < 0) continue;
    const blocked = ring.some((index) => {
      const p = points[index] as Point2;
      return !same(p, a) && !same(p, b) && !same(p, c) && within(p, a, b, c);
    });
    if (!blocked) return i;
  }
  return -1;
}

/** Triangles as index triples into `points`, each anticlockwise. A polygon that crosses itself
    gives what can be cut from it and never loops. */
export function triangulate(points: readonly Point2[]): number[] {
  if (points.length < 3) return [];
  const ring = points.map((_, i) => i);
  if (signedArea2(points) < 0) ring.reverse();
  const out: number[] = [];
  while (ring.length >= 3) {
    const i = findEar(points, ring);
    if (i < 0) break;
    const a = ring[(i + ring.length - 1) % ring.length] as number;
    const b = ring[i] as number;
    const c = ring[(i + 1) % ring.length] as number;
    if (turn(points[a] as Point2, points[b] as Point2, points[c] as Point2) !== 0)
      out.push(a, b, c);
    ring.splice(i, 1);
  }
  return out;
}

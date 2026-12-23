/* Back-to-front order of the splats for a view: a 16-bit counting sort on depth. Depth along
   the view is linear in a splat's packed position, so it is a weighted sum of the three numbers
   as they are stored, and nothing needs unpacking. Pure. */

/** How much each packed coordinate adds to depth. */
export type Weights = readonly [number, number, number];

/** The weights for looking along `forward` (world), where `model` (4×4, column-major) takes
    scan coordinates to the world and the packed 0 to 65535 spans `min` to `max`. */
export function depthWeights(
  forward: readonly [number, number, number],
  model: Float32Array,
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): Weights {
  const along = (axis: 0 | 1 | 2) =>
    (forward[0] * (model[axis * 4] as number) +
      forward[1] * (model[axis * 4 + 1] as number) +
      forward[2] * (model[axis * 4 + 2] as number)) *
    ((max[axis] - min[axis]) / 65535);
  return [along(0), along(1), along(2)];
}

/** A sorter for one scan. It keeps its scratch space; each call returns a new order, farthest
    first, equal depths as stored. */
export function createSorter(positions: Uint16Array) {
  const count = positions.length / 3;
  const depths = new Float32Array(count);
  const keys = new Uint16Array(count);
  const starts = new Uint32Array(65536);
  return ([a, b, c]: Weights): Uint32Array<ArrayBuffer> => {
    let near = Number.POSITIVE_INFINITY;
    let far = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < count; i++) {
      const depth =
        a * (positions[i * 3] as number) +
        b * (positions[i * 3 + 1] as number) +
        c * (positions[i * 3 + 2] as number);
      depths[i] = depth;
      const kept = depths[i] as number;
      if (kept < near) near = kept;
      if (kept > far) far = kept;
    }
    const step = far > near ? 65535 / (far - near) : 0;
    starts.fill(0);
    for (let i = 0; i < count; i++) {
      const key = ((far - (depths[i] as number)) * step) | 0;
      keys[i] = key;
      starts[key] = (starts[key] as number) + 1;
    }
    let at = 0;
    for (let key = 0; key < 65536; key++) {
      const held = starts[key] as number;
      starts[key] = at;
      at += held;
    }
    const order = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      const key = keys[i] as number;
      order[starts[key] as number] = i;
      starts[key] = (starts[key] as number) + 1;
    }
    return order;
  };
}

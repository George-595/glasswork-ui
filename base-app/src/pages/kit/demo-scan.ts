/* A made-up splat scan of the demo building's ground floor, from a fixed seed: floor, walls and a
   few pieces of furniture as splats, in the packed format PlanScene reads. Nothing is measured. */
import type { PlanScan } from '~/core/ui';

type Three = [number, number, number];
type Box = [from: Three, to: Three, colour: Three];

/* metres, z up: flat slabs for floors and walls, solid boxes for furniture */
const BOXES: Box[] = [
  // floors of the four rooms and the terrace
  [
    [0, 0, 0],
    [5.5, 3.5, 0],
    [150, 110, 75],
  ],
  [
    [5.5, 0, 0],
    [10, 3.5, 0],
    [90, 120, 140],
  ],
  [
    [0, 3.5, 0],
    [7.5, 7, 0],
    [125, 125, 115],
  ],
  [
    [7.5, 3.5, 0],
    [10, 7, 0],
    [110, 90, 130],
  ],
  [
    [1, -2, 0],
    [5, -0.15, 0],
    [100, 140, 90],
  ],
  // walls
  [
    [0, 0, 0],
    [10, 0, 2.7],
    [225, 215, 200],
  ],
  [
    [0, 7, 0],
    [10, 7, 2.7],
    [225, 215, 200],
  ],
  [
    [0, 0, 0],
    [0, 7, 2.7],
    [210, 200, 185],
  ],
  [
    [10, 0, 0],
    [10, 7, 2.7],
    [210, 200, 185],
  ],
  [
    [0, 3.5, 0],
    [10, 3.5, 2.7],
    [215, 210, 205],
  ],
  // a table, a bench, a counter and a plant
  [
    [1.6, 1.2, 0.72],
    [3.6, 2.4, 0.76],
    [120, 70, 40],
  ],
  [
    [0.3, 6.1, 0],
    [3.5, 6.7, 0.9],
    [60, 90, 110],
  ],
  [
    [8.6, 0.3, 0],
    [9.6, 1, 1.1],
    [180, 80, 60],
  ],
  [
    [6.6, 2.6, 0],
    [7, 3, 1.3],
    [50, 120, 60],
  ],
];

const MIN: Three = [-0.5, -2.5, -0.2];
const MAX: Three = [10.5, 7.5, 3];
const LOG: [number, number] = [Math.log(0.005), Math.log(0.5)];

const area = ([from, to]: Box) => {
  const [x, y, z] = [0, 1, 2].map((i) => Math.max(0.05, (to[i] as number) - (from[i] as number)));
  return (
    (x as number) * (y as number) + (y as number) * (z as number) + (x as number) * (z as number)
  );
};

export function demoScan(count: number): PlanScan {
  let seed = 7;
  const random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const data = new ArrayBuffer(48 + count * 16);
  const view = new DataView(data);
  const bytes = new Uint8Array(data);
  // "SPLT", version 1
  view.setUint32(0, 0x53504c54);
  view.setUint32(4, 1, true);
  view.setUint32(8, count, true);
  [...MIN, ...MAX, ...LOG].forEach((n, i) => {
    view.setFloat32(12 + i * 4, n, true);
  });
  const total = BOXES.reduce((sum, box) => sum + area(box), 0);
  // splats as wide as the gaps between them, so the surfaces close
  const size = 0.7 * Math.sqrt(total / count);
  const packed = (n: number) => Math.round((255 * (Math.log(n) - LOG[0])) / (LOG[1] - LOG[0]));
  let i = 0;
  let passed = 0;
  for (const box of BOXES) {
    const [from, to, colour] = box;
    passed += area(box);
    const end = Math.round((count * passed) / total);
    for (; i < end; i++) {
      const start = 48 + i * 16;
      for (const axis of [0, 1, 2] as const) {
        const at = from[axis] + random() * (to[axis] - from[axis]);
        const share = (at - MIN[axis]) / (MAX[axis] - MIN[axis]);
        view.setUint16(start + axis * 2, Math.round(share * 65535), true);
        // flat across a face with no depth
        bytes[start + 6 + axis] = packed(to[axis] === from[axis] ? 0.006 : size);
      }
      const shade = 0.85 + random() * 0.3;
      bytes.set([...colour.map((c) => Math.min(255, Math.round(c * shade))), 235], start + 12);
    }
  }
  return {
    floorId: 'ground',
    data,
    matrix: new Float32Array([1000, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 1]),
  };
}

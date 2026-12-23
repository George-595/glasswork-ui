import { describe, expect, it } from 'vitest';
import { createSorter, depthWeights, type Weights } from '../src/plan/scene/splat-sort';

const random = (seed: number) => () => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};

describe('the depth sort', () => {
  it.each([1, 2, 3, 4, 5])(
    'is a plain sort of the same depths, farthest first (seed %i)',
    (seed) => {
      const next = random(seed);
      const positions = new Uint16Array(3 * 5000).map(() => Math.floor(next() * 65536));
      const w: Weights = [next() - 0.5, next() - 0.5, next() - 0.5];
      const depths = Array.from({ length: 5000 }, (_, i) =>
        Math.fround(
          w[0] * (positions[i * 3] as number) +
            w[1] * (positions[i * 3 + 1] as number) +
            w[2] * (positions[i * 3 + 2] as number),
        ),
      );
      const near = Math.min(...depths);
      const far = Math.max(...depths);
      const key = (i: number) => Math.floor((far - (depths[i] as number)) * (65535 / (far - near)));
      const plain = Array.from({ length: 5000 }, (_, i) => i).sort(
        (a, b) => key(a) - key(b) || a - b,
      );
      const order = createSorter(positions)(w);
      expect([...order]).toEqual(plain);
      // back to front: never nearer by more than one key's width before farther
      const width = (far - near) / 65535;
      for (let i = 1; i < order.length; i++)
        expect(
          (depths[order[i] as number] as number) - (depths[order[i - 1] as number] as number),
        ).toBeLessThanOrEqual(width);
    },
  );

  it('keeps every splat when all are at one depth', () => {
    const order = createSorter(new Uint16Array(9))([1, 1, 1]);
    expect([...order]).toEqual([0, 1, 2]);
  });

  it('weighs packed numbers as the matrix places them', () => {
    // scan y is the world's depth, doubled
    const model = new Float32Array([1, 0, 0, 0, 0, 0, 2, 0, 0, 1, 0, 0, 5, 5, 5, 1]);
    const [a, b, c] = depthWeights([0, 0, 1], model, [0, 0, 0], [65535, 65535, 65535]);
    expect([a, b, c]).toEqual([0, 2, 0]);
  });
});

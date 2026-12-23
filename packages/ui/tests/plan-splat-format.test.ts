import { describe, expect, it } from 'vitest';
import {
  maxSplats,
  positionsOf,
  readScan,
  type Splats,
  thin,
} from '../src/plan/scene/splat-format';
import { packSplats } from './splat-fixture';

/* two splats, byte for byte */
const VECTOR = [
  '53504c540100000002000000000080bf00000000000000c0000040400000204000000040000000c100000000',
  '000000000000000000000080ff000000ff0000ffffffffffffff8080805a00a610204080',
].join('');

const bytes = (hex: string) =>
  new Uint8Array((hex.match(/../g) as string[]).map((h) => Number.parseInt(h, 16))).buffer;
const altered = (change: (view: DataView) => void) => {
  const data = bytes(VECTOR);
  change(new DataView(data));
  return readScan(data);
};

describe('the packed format', () => {
  it('reads the vector back', () => {
    const read = readScan(bytes(VECTOR)) as Splats;
    expect(read).toMatchObject({
      count: 2,
      min: [-1, 0, -2],
      max: [3, 2.5, 2],
      logMin: -8,
      logMax: 0,
    });
    expect([...positionsOf(read)]).toEqual([0, 0, 0, 65535, 65535, 65535]);
    const rest = (splat: number) => [
      ...new Uint8Array(read.words.buffer, read.words.byteOffset + splat * 16 + 6, 10),
    ];
    // scales, rotation bytes, colour: the first is not turned and opaque red
    expect(rest(0)).toEqual([0, 128, 255, 0, 0, 0, 255, 0, 0, 255]);
    expect(rest(1)).toEqual([128, 128, 128, 90, 0, 166, 16, 32, 64, 128]);
  });

  it.each([
    ['short', () => readScan(bytes(VECTOR.slice(0, -2)))],
    ['long', () => readScan(bytes(`${VECTOR}00`))],
    ['less than a header', () => readScan(bytes(VECTOR.slice(0, 40)))],
    ['the wrong magic', () => altered((v) => v.setUint8(0, 0x58))],
    ['version 2', () => altered((v) => v.setUint32(4, 2, true))],
    ['no splats', () => readScan(bytes(`${VECTOR.slice(0, 16)}00000000${VECTOR.slice(24, 96)}`))],
    ['a NaN', () => altered((v) => v.setFloat32(12, Number.NaN, true))],
    ['an infinite scale', () => altered((v) => v.setFloat32(40, Number.POSITIVE_INFINITY, true))],
    ['a splat the size of a town', () => altered((v) => v.setFloat32(40, 40, true))],
    ['a splat too small to be one', () => altered((v) => v.setFloat32(36, -90, true))],
    ['min not under max', () => altered((v) => v.setFloat32(12, 3, true))],
  ])('refuses %s', (_name, read) => {
    expect(read()).toBe('bad_data');
  });

  it('will not read more than two million', () => {
    expect(altered((v) => v.setUint32(8, 2_000_001, true))).toBe('too_big');
  });

  it('draws a big scan thinned, always the same splats', () => {
    const scan = packSplats(Array.from({ length: 1000 }, (_, i) => ({ at: [i / 100, 0, 0] })));
    const read = readScan(scan) as Splats;
    expect(thin(read, 1000)).toBe(read);
    const some = thin(read, 100);
    expect(some.count).toBe(100);
    expect(thin(read, 100).words).toEqual(some.words);
    const xs = [...positionsOf(some)].filter((_, i) => i % 3 === 0);
    expect(new Set(xs).size).toBe(100);
    // spread over the whole scan, not its first tenth
    expect(Math.max(...xs)).toBeGreaterThan(60000);
    expect([maxSplats(false, false), maxSplats(true, false), maxSplats(true, true)]).toEqual([
      600_000, 400_000, 200_000,
    ]);
  });
});

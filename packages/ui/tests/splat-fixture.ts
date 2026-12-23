/* Writes the packed splat format, for tests. */
export interface Splat {
  at: readonly [number, number, number];
  size?: number;
  rgba?: readonly [number, number, number, number];
}

export function packSplats(
  splats: readonly Splat[],
  min: readonly [number, number, number] = [0, 0, 0],
  max: readonly [number, number, number] = [10, 10, 3],
): ArrayBuffer {
  const data = new ArrayBuffer(48 + splats.length * 16);
  const view = new DataView(data);
  const bytes = new Uint8Array(data);
  bytes.set([0x53, 0x50, 0x4c, 0x54]);
  view.setUint32(4, 1, true);
  view.setUint32(8, splats.length, true);
  [...min, ...max, Math.log(0.01), Math.log(1)].forEach((n, i) => {
    view.setFloat32(12 + i * 4, n, true);
  });
  splats.forEach(({ at, size = 0.1, rgba = [255, 0, 0, 255] }, i) => {
    const start = 48 + i * 16;
    at.forEach((n, axis) => {
      const low = min[axis] as number;
      const share = (n - low) / ((max[axis] as number) - low);
      view.setUint16(start + axis * 2, Math.round(share * 65535), true);
    });
    const scale = Math.round((Math.log(size / 0.01) / Math.log(100)) * 255);
    bytes.set([scale, scale, scale, 0, 0, 0, ...rgba], start + 6);
  });
  return data;
}

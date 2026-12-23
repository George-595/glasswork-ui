/* A packed splat scan, version 1: a 48-byte header, then 16 bytes a splat, little-endian. One
   splat is four 32-bit words, which the shader reads as one texel:

     word 0  x (u16), y (u16)         position, across the header's min to max
     word 1  z (u16), sx (u8), sy (u8)
     word 2  sz (u8), qx, qy, qz (i8) log-scale across logMin to logMax; rotation ÷ 127, w ≥ 0
     word 3  r, g, b, a (u8)          sRGB, straight alpha

   Header: "SPLT", u32 version, u32 count, f32×3 min, f32×3 max, f32 logMin, f32 logMax, u32 0.
   Pure; no drawing. */

export const HEADER_BYTES = 48;
export const SPLAT_BYTES = 16;
/** The natural logs of the smallest and largest splat a scan may hold, in its own units: from
    two billionths to some twenty thousand. Beyond them a file is broken, or made to choke the GPU. */
const SANE_LOG = [-20, 10] as const;
/** More splats than this in one file are not read. */
export const MOST_IN_A_FILE = 2_000_000;

type Three = readonly [number, number, number];

export interface Splats {
  count: number;
  min: Three;
  max: Three;
  logMin: number;
  logMax: number;
  /** Four words a splat. */
  words: Uint32Array;
}

/** The most splats drawn, by device. Guesses until measured on real ones. */
export const maxSplats = (coarse: boolean, lowPower: boolean): number =>
  lowPower ? 200_000 : coarse ? 400_000 : 600_000;

export function readScan(data: ArrayBuffer): Splats | 'bad_data' | 'too_big' {
  if (data.byteLength < HEADER_BYTES) return 'bad_data';
  const view = new DataView(data);
  // "SPLT"
  if (view.getUint32(0) !== 0x53504c54 || view.getUint32(4, true) !== 1) return 'bad_data';
  const count = view.getUint32(8, true);
  if (count > MOST_IN_A_FILE) return 'too_big';
  if (count === 0 || data.byteLength !== HEADER_BYTES + count * SPLAT_BYTES) return 'bad_data';
  const f = (at: number) => view.getFloat32(at, true);
  const min: Three = [f(12), f(16), f(20)];
  const max: Three = [f(24), f(28), f(32)];
  const [logMin, logMax] = [f(36), f(40)];
  if (![...min, ...max, logMin, logMax].every(Number.isFinite)) return 'bad_data';
  if (min.some((low, i) => !(low < (max[i] as number))) || !(logMin < logMax)) return 'bad_data';
  if (logMin < SANE_LOG[0] || logMax > SANE_LOG[1]) return 'bad_data';
  return {
    count,
    min,
    max,
    logMin,
    logMax,
    words: new Uint32Array(data, HEADER_BYTES, count * 4),
  };
}

/** At most `most` of the splats: the first of a fixed shuffled order, so the same ones go every
    time and they are spread over the whole scan. */
export function thin(splats: Splats, most: number): Splats {
  const { count, words } = splats;
  if (count <= most) return splats;
  const order = new Uint32Array(count);
  for (let i = 0; i < count; i++) order[i] = i;
  const out = new Uint32Array(most * 4);
  // xorshift32 from a fixed seed; the first `most` steps of a Fisher-Yates shuffle
  let seed = 0x2545f491;
  for (let i = 0; i < most; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    const j = i + ((seed >>> 0) % (count - i));
    const taken = order[j] as number;
    order[j] = order[i] as number;
    out.set(words.subarray(taken * 4, taken * 4 + 4), i * 4);
  }
  return { ...splats, count: most, words: out };
}

/** The packed positions alone, three a splat: all the sort needs. A copy. */
export function positionsOf({ count, words }: Splats): Uint16Array<ArrayBuffer> {
  const out = new Uint16Array(count * 3);
  for (let i = 0; i < count; i++) {
    const first = words[i * 4] as number;
    out[i * 3] = first & 0xffff;
    out[i * 3 + 1] = first >>> 16;
    out[i * 3 + 2] = (words[i * 4 + 1] as number) & 0xffff;
  }
  return out;
}

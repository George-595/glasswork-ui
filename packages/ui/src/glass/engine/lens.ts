/* The lens: what one piece of glass does to the light under it, worked out once per size.

   The glass is a slab with a rounded rim. Seen from the side, its rim rises from the edge along a
   squircle, y = (1 - (1 - t)^4)^(1/4), t going 0 -> 1 across the rim band, flat after that. A ray
   coming straight down meets that surface at an angle; glass (index 1.5) bends it by Snell's law,
   so what the eye sees at a point on the rim comes from a little further in. That offset, per
   pixel, is the displacement map an SVG feDisplacementMap reads: red holds the x shift, green the
   y shift, 128 is none.

   The same pass also paints two alpha maps:
   - rim:  the light the rim catches. A thin line all round plus two highlights where the rim
           faces the light (top left) and, fainter, the opposite corner, as glass under a soft
           top light reads;
   - fill: how much of the surface's own fill shows: all of it inside the rim band (so text keeps
           the AA fill), thinning towards the edge so the bend shows there.

   Pure maths, no DOM: tests run it as is. Interior pixels are never visited: each row only walks
   the rim band, so a large surface costs about as much as its outline. */

export interface LensShape {
  /** CSS px. */
  width: number;
  height: number;
  /** Corner radius, CSS px (what border-radius draws). */
  radius: number;
  /** Width of the rim band that bends, CSS px. */
  bezel: number;
}

export interface LensPixels {
  width: number;
  height: number;
  /** RGBA: R = x shift, G = y shift (128 = none), B = 128, A = 255. */
  displacement: Uint8ClampedArray;
  /** RGBA, white with the rim light in alpha. */
  rim: Uint8ClampedArray;
  /** RGBA, white with the fill's opacity in alpha. */
  fill: Uint8ClampedArray;
}

const INDEX = 1.5;
const SAMPLES = 128;

/** Height of the rim at t (0 at the edge, 1 where the flat top starts). */
export function rimHeight(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  return (1 - (1 - u) ** 4) ** 0.25;
}

let profile: Float32Array | null = null;
/** How far a ray is moved sideways across the rim, 0..1 of the most, sampled from edge (0) to the flat top (1). */
export function bendProfile(): Float32Array {
  if (profile) return profile;
  const out = new Float32Array(SAMPLES + 1);
  const step = 1 / SAMPLES;
  let most = 0;
  for (let i = 0; i <= SAMPLES; i++) {
    const t = i * step;
    // slope of the surface, from a central difference (one-sided at the ends)
    const a = Math.max(0, t - step / 2);
    const b = Math.min(1, t + step / 2);
    const slope = (rimHeight(b) - rimHeight(a)) / (b - a || 1);
    const incidence = Math.atan(Math.min(slope, 40));
    const refracted = Math.asin(Math.sin(incidence) / INDEX);
    // the ray leaves the surface tilted by (incidence - refracted) and travels down through the
    // glass under it: the thicker the glass there, the further it lands from where it entered
    const shift = Math.tan(incidence - refracted) * rimHeight(t);
    out[i] = shift;
    if (shift > most) most = shift;
  }
  for (let i = 0; i <= SAMPLES; i++) out[i] = most ? (out[i] ?? 0) / most : 0;
  profile = out;
  return out;
}

/** Signed distance from a point to a rounded rectangle centred at 0 (negative inside), and the outward normal there. */
export function roundedBox(
  x: number,
  y: number,
  halfW: number,
  halfH: number,
  radius: number,
): { distance: number; nx: number; ny: number } {
  const qx = Math.abs(x) - (halfW - radius);
  const qy = Math.abs(y) - (halfH - radius);
  const sx = x < 0 ? -1 : 1;
  const sy = y < 0 ? -1 : 1;
  if (qx > 0 && qy > 0) {
    const length = Math.hypot(qx, qy);
    return { distance: length - radius, nx: (sx * qx) / length, ny: (sy * qy) / length };
  }
  if (qx > qy) return { distance: qx - radius, nx: sx, ny: 0 };
  return { distance: qy - radius, nx: 0, ny: sy };
}

// The light comes from the top left, a little more from above.
const LIGHT_X = -0.6;
const LIGHT_Y = -0.8;

/**
 * Renders the three maps for a shape at `scale` pixels per CSS px. `rimFill` is how much fill is
 * left at the very edge (0..1); `band` is how far in, CSS px, the fill reaches its full strength.
 */
export function renderLens(shape: LensShape, scale: number, rimFill = 0.35, band = 12): LensPixels {
  const width = Math.max(1, Math.round(shape.width * scale));
  const height = Math.max(1, Math.round(shape.height * scale));
  const size = width * height * 4;
  const displacement = new Uint8ClampedArray(size);
  const rim = new Uint8ClampedArray(size);
  const fill = new Uint8ClampedArray(size);
  // neutral everywhere first: no shift, no rim, full fill
  for (let i = 0; i < size; i += 4) {
    displacement[i] = 128;
    displacement[i + 1] = 128;
    displacement[i + 2] = 128;
    displacement[i + 3] = 255;
    rim[i] = 255;
    rim[i + 1] = 255;
    rim[i + 2] = 255;
    fill[i] = 255;
    fill[i + 1] = 255;
    fill[i + 2] = 255;
    fill[i + 3] = 255;
  }
  const halfW = shape.width / 2;
  const halfH = shape.height / 2;
  const radius = Math.min(shape.radius, halfW, halfH);
  const bezel = Math.max(1, Math.min(shape.bezel, halfW, halfH));
  const reach = Math.max(bezel, band, 3);
  const bend = bendProfile();
  const edge = Math.ceil(Math.max(reach, radius) * scale) + 1;
  const line = 1.2; // CSS px of the bright line along the edge
  for (let py = 0; py < height; py++) {
    const nearRow = py < edge || py >= height - edge;
    for (let px = 0; px < width; px++) {
      // rows away from the top and bottom only need their two ends
      if (!nearRow && px === edge && width - edge > edge) px = width - edge;
      const x = (px + 0.5) / scale - halfW;
      const y = (py + 0.5) / scale - halfH;
      const { distance, nx, ny } = roundedBox(x, y, halfW, halfH, radius);
      const depth = -distance; // px in from the edge
      if (depth >= reach) continue;
      const i = (py * width + px) * 4;
      if (depth < 0) {
        // outside the rounded corner: nothing of the glass, nothing of the fill
        fill[i + 3] = 0;
        continue;
      }
      if (depth < bezel) {
        const t = depth / bezel;
        const at = t * SAMPLES;
        const lo = Math.floor(at);
        const amount = (bend[lo] ?? 0) + ((bend[lo + 1] ?? 0) - (bend[lo] ?? 0)) * (at - lo);
        // sample from further in: the rim shows what lies under the glass, compressed
        displacement[i] = 128 - nx * amount * 127;
        displacement[i + 1] = 128 - ny * amount * 127;
      }
      const facing = nx * LIGHT_X + ny * LIGHT_Y;
      const lit = Math.max(0, facing) ** 2 + 0.55 * Math.max(0, -facing) ** 2;
      const glow = Math.exp(-depth / (bezel * 0.35)) * lit;
      const thin = depth < line ? 0.35 + 0.4 * lit : 0;
      rim[i + 3] = Math.min(255, (glow * 0.9 + thin) * 255);
      if (depth < band) {
        const k = depth / band;
        fill[i + 3] = (rimFill + (1 - rimFill) * k * k * (3 - 2 * k)) * 255;
      }
    }
  }
  return { width, height, displacement, rim, fill };
}

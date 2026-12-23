/* The 3D plan's matrices and its orbiting camera. Pure.

   World space is metres with y up: a plan point (x, y) at height z, all millimetres, is
   (x, z, -y) / 1000. Matrices are column-major, as WebGL reads them. */

export type Vec3 = readonly [number, number, number];
export type Mat4 = Float32Array;

export interface Bounds3 {
  min: Vec3;
  max: Vec3;
}

export interface Orbit {
  /** Degrees round the vertical. 0 looks from plan -y towards +y. */
  yaw: number;
  /** Degrees above the ground, 15 to 89. */
  pitch: number;
  /** Metres from the target, 2 to 60. */
  distance: number;
  target: Vec3;
}

export const FOV_Y = 40;
export const PITCH_RANGE = [15, 89] as const;
export const DISTANCE_RANGE = [2, 60] as const;
export const DEFAULT_YAW = 30;
export const DEFAULT_PITCH = 50;
/** The most pixels a scene canvas holds. */
export const MAX_SCENE_PIXELS = 2_400_000;

const rad = (deg: number) => (deg * Math.PI) / 180;
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));

export function perspective(fovY: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(rad(fovY) / 2);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) / (near - far);
  out[11] = -1;
  out[14] = (2 * far * near) / (near - far);
  return out;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
  const length = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};

export function lookAt(eye: Vec3, target: Vec3, up: Vec3): Mat4 {
  const z = unit(sub(eye, target));
  const x = unit(cross(up, z));
  const y = cross(z, x);
  return new Float32Array([
    x[0],
    y[0],
    z[0],
    0,
    x[1],
    y[1],
    z[1],
    0,
    x[2],
    y[2],
    z[2],
    0,
    -dot(x, eye),
    -dot(y, eye),
    -dot(z, eye),
    1,
  ]);
}

/** a × b: b applies first. */
export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += (a[k * 4 + row] ?? 0) * (b[col * 4 + k] ?? 0);
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

/** Where a world point lands on a viewport of `width` by `height`, or null behind the camera. */
export function project(
  matrix: Mat4,
  point: Vec3,
  width: number,
  height: number,
): { x: number; y: number; depth: number } | null {
  const [px, py, pz] = point;
  const at = (row: number) =>
    (matrix[row] ?? 0) * px +
    (matrix[row + 4] ?? 0) * py +
    (matrix[row + 8] ?? 0) * pz +
    (matrix[row + 12] ?? 0);
  const w = at(3);
  if (w <= 0.01) return null;
  return {
    x: ((at(0) / w + 1) / 2) * width,
    y: ((1 - at(1) / w) / 2) * height,
    depth: at(2) / w,
  };
}

/** Plan millimetres (z above the floor, the floor `lift` metres up) in world metres. */
export const toWorld = (x: number, y: number, z: number, lift = 0): Vec3 => [
  x / 1000,
  lift + z / 1000,
  -y / 1000,
];

export function clampOrbit(orbit: Orbit, limits?: Bounds3): Orbit {
  const yaw = ((((orbit.yaw + 180) % 360) + 360) % 360) - 180;
  // the target stays near the building, so a long pan can never lose it
  const target: Vec3 = limits
    ? [
        clamp(orbit.target[0], limits.min[0], limits.max[0]),
        clamp(orbit.target[1], limits.min[1], limits.max[1]),
        clamp(orbit.target[2], limits.min[2], limits.max[2]),
      ]
    : orbit.target;
  return {
    yaw,
    pitch: clamp(orbit.pitch, PITCH_RANGE[0], PITCH_RANGE[1]),
    distance: clamp(orbit.distance, DISTANCE_RANGE[0], DISTANCE_RANGE[1]),
    target,
  };
}

export function eyeOf({ yaw, pitch, distance, target }: Orbit): Vec3 {
  const flat = Math.cos(rad(pitch)) * distance;
  return [
    target[0] + Math.sin(rad(yaw)) * flat,
    target[1] + Math.sin(rad(pitch)) * distance,
    target[2] + Math.cos(rad(yaw)) * flat,
  ];
}

/** The camera's lens for a box of this shape. */
export const perspectiveOf = (width: number, height: number): Mat4 =>
  perspective(FOV_Y, width / Math.max(1, height), 0.1, 500);

export function viewProjection(orbit: Orbit, width: number, height: number): Mat4 {
  return multiply(perspectiveOf(width, height), lookAt(eyeOf(orbit), orbit.target, [0, 1, 0]));
}

/** The default view of a box: looking at its centre from just far enough that every corner is
    on a viewport of this shape. */
export function fitOrbit(bounds: Bounds3, aspect = 1): Orbit {
  const { min, max } = bounds;
  const target: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const orbit = { yaw: DEFAULT_YAW, pitch: DEFAULT_PITCH, distance: 1, target };
  const back = unit(sub(eyeOf(orbit), target));
  const right = unit(cross([0, 1, 0], back));
  const up = cross(back, right);
  const tall = Math.tan(rad(FOV_Y) / 2);
  let distance = 0;
  for (let corner = 0; corner < 8; corner++) {
    const from = sub(
      [corner & 1 ? max[0] : min[0], corner & 2 ? max[1] : min[1], corner & 4 ? max[2] : min[2]],
      target,
    );
    const needed = Math.max(
      Math.abs(dot(right, from)) / (tall * aspect),
      Math.abs(dot(up, from)) / tall,
    );
    distance = Math.max(distance, dot(back, from) + needed);
  }
  // a little air round the building, for the markers on its edge
  return clampOrbit({ ...orbit, distance: distance * 1.08 });
}

/** `t` (0 to 1) of the way from one view to another, the short way round. */
export function mixOrbit(from: Orbit, to: Orbit, t: number): Orbit {
  const mix = (a: number, b: number) => a + (b - a) * t;
  const turn = ((((to.yaw - from.yaw + 180) % 360) + 360) % 360) - 180;
  return clampOrbit({
    yaw: from.yaw + turn * t,
    pitch: mix(from.pitch, to.pitch),
    distance: mix(from.distance, to.distance),
    target: [
      mix(from.target[0], to.target[0]),
      mix(from.target[1], to.target[1]),
      mix(from.target[2], to.target[2]),
    ],
  });
}

/** The canvas size for a box of CSS pixels: a capped device-pixel ratio and pixel count. */
export function pixelSize(
  width: number,
  height: number,
  dpr: number,
  device: { coarse: boolean; lowPower: boolean },
): { width: number; height: number } {
  const cap = device.lowPower ? 1 : device.coarse ? 1.25 : 1.5;
  const area = Math.max(1, width * height);
  const scale = Math.min(dpr || 1, cap, Math.sqrt(MAX_SCENE_PIXELS / area));
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
}

/** While a scan is being turned: fewer pixels, so it keeps up. */
export function turningPixels(
  width: number,
  height: number,
  dpr: number,
  lowPower: boolean,
): { width: number; height: number } {
  const area = Math.max(1, width * height);
  const scale = Math.min(dpr || 1, lowPower ? 0.75 : 1, Math.sqrt(1_300_000 / area));
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
}

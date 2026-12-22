import { describe, expect, it } from 'vitest';
import {
  applyChange,
  applyCommand,
  type Gesture,
  pointerDown,
  pointerMove,
  pointerUp,
  wheelChange,
} from '../src/plan/scene/controls';
import {
  clampOrbit,
  eyeOf,
  fitOrbit,
  lookAt,
  mixOrbit,
  multiply,
  type Orbit,
  perspective,
  pixelSize,
  project,
  toWorld,
  viewProjection,
} from '../src/plan/scene/math';
import { signedArea2, triangulate } from '../src/plan/scene/triangulate';

const orbit: Orbit = { yaw: 0, pitch: 45, distance: 10, target: [0, 0, 0] };

describe('the camera', () => {
  it('puts plan millimetres in world metres, y up and plan north towards -z', () => {
    expect(toWorld(2000, 3000, 1000, 2.5)).toEqual([2, 3.5, -3]);
  });

  it.each([
    // eye at (0,0,10) looking at the origin, 90 degrees high, 200 x 100: by hand
    ['the target', [0, 0, 0], { x: 100, y: 50 }],
    ['ten up', [0, 10, 0], { x: 100, y: 0 }],
    ['ten right', [10, 0, 0], { x: 150, y: 50 }],
    ['twice as far', [20, 0, -10], { x: 150, y: 50 }],
  ] as const)('projects %s to a known pixel', (_name, point, pixel) => {
    const matrix = multiply(perspective(90, 2, 0.1, 100), lookAt([0, 0, 10], [0, 0, 0], [0, 1, 0]));
    const at = project(matrix, point, 200, 100);
    expect(at?.x).toBeCloseTo(pixel.x, 4);
    expect(at?.y).toBeCloseTo(pixel.y, 4);
  });

  it('gives nothing for a point behind the camera', () => {
    const matrix = viewProjection(orbit, 100, 100);
    const [x, y, z] = eyeOf(orbit);
    expect(project(matrix, [x * 2, y * 2, z * 2], 100, 100)).toBeNull();
  });

  it.each([
    ['pitch too low', { pitch: 0 }, { pitch: 15 }],
    ['pitch too high', { pitch: 120 }, { pitch: 89 }],
    ['too near', { distance: 0.1 }, { distance: 2 }],
    ['too far', { distance: 900 }, { distance: 60 }],
    ['past half a turn', { yaw: 190 }, { yaw: -170 }],
    ['a whole turn back', { yaw: -330 }, { yaw: 30 }],
  ])('clamps %s', (_name, given, wanted) => {
    expect(clampOrbit({ ...orbit, ...given })).toMatchObject(wanted);
  });

  it('keeps the target within its limits', () => {
    const limits = { min: [-1, 0, -1], max: [1, 1, 1] } as const;
    expect(clampOrbit({ ...orbit, target: [5, -5, 0.5] }, limits).target).toEqual([1, 0, 0.5]);
  });

  it('fits a box at yaw 30, pitch 50, all its corners on screen, on wide and tall screens', () => {
    const bounds = { min: [0, 0, -8], max: [9, 1.5, 0] } as const;
    for (const [width, height] of [
      [800, 600],
      [390, 600],
    ] as const) {
      const fit = fitOrbit(bounds, width / height);
      expect(fit).toMatchObject({ yaw: 30, pitch: 50, target: [4.5, 0.75, -4] });
      const matrix = viewProjection(fit, width, height);
      for (const x of [0, 9])
        for (const y of [0, 1.5])
          for (const z of [-8, 0]) {
            const at = project(matrix, [x, y, z], width, height);
            expect(at && at.x >= 0 && at.x <= width && at.y >= 0 && at.y <= height).toBe(true);
          }
    }
  });

  it('turns the short way between two views', () => {
    const from = { ...orbit, yaw: 170 };
    expect(Math.abs(mixOrbit(from, { ...orbit, yaw: -170 }, 0.5).yaw)).toBe(180);
  });

  it.each([
    ['a desktop at 2x', 2, false, false, 1200, 900],
    ['a touch screen at 3x', 3, true, false, 1000, 750],
    ['low power', 3, true, true, 800, 600],
  ])('caps the pixels of %s', (_name, dpr, coarse, lowPower, width, height) => {
    expect(pixelSize(800, 600, dpr, { coarse, lowPower })).toEqual({ width, height });
  });

  it('never holds more than 2.4 million pixels', () => {
    const { width, height } = pixelSize(3000, 2000, 2, { coarse: false, lowPower: false });
    expect(width * height).toBeLessThanOrEqual(2_400_000);
    expect(width * height).toBeGreaterThan(2_390_000);
  });
});

const area = (points: { x: number; y: number }[], indices: number[]) => {
  let sum = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const corners = indices.slice(i, i + 3).map((n) => points[n] as { x: number; y: number });
    const twice = signedArea2(corners);
    expect(twice).toBeGreaterThan(0);
    sum += twice / 2;
  }
  return sum;
};

describe('ear clipping', () => {
  const square = [
    { x: 0, y: 0 },
    { x: 4, y: 0 },
    { x: 4, y: 4 },
    { x: 0, y: 4 },
  ];
  const ell = [
    { x: 0, y: 0 },
    { x: 6, y: 0 },
    { x: 6, y: 2 },
    { x: 2, y: 2 },
    { x: 2, y: 6 },
    { x: 0, y: 6 },
  ];
  // a saw: 32 teeth along the bottom would be 64 corners
  const saw = Array.from({ length: 64 }, (_, i) =>
    i < 62 ? { x: i, y: i % 2 } : { x: i === 62 ? 61 : 0, y: 10 },
  );
  const straight = [
    { x: 0, y: 0 },
    { x: 2, y: 0 },
    { x: 4, y: 0 },
    { x: 4, y: 4 },
    { x: 0, y: 4 },
  ];

  it.each([
    ['a square', square],
    ['a concave L', ell],
    ['64 corners', saw],
    ['a corner on a straight edge', straight],
  ])('covers %s exactly, either way round', (_name, points) => {
    for (const outline of [points, points.toReversed()]) {
      expect(area(outline, triangulate(outline))).toBeCloseTo(
        Math.abs(signedArea2(outline)) / 2,
        6,
      );
    }
  });

  it('gives nothing for a line, and ends on a crossed outline', () => {
    expect(triangulate(square.slice(0, 2))).toEqual([]);
    const bow = [square[0], square[2], square[1], square[3]] as typeof square;
    expect(triangulate(bow).length).toBeLessThanOrEqual(6);
  });
});

const finger = (id: number, x: number, y: number, pan = false) => ({ id, x, y, pan });

describe('gestures', () => {
  it('turns with one finger and pans with the right button or Shift', () => {
    const turn = pointerMove(pointerDown([], finger(1, 0, 0)), 1, 10, 5);
    expect(turn.changes).toEqual([{ type: 'turn', dx: 10, dy: 5 }]);
    const pan = pointerMove(pointerDown([], finger(1, 0, 0, true)), 1, 10, 5);
    expect(pan.changes).toEqual([{ type: 'pan', dx: 10, dy: 5 }]);
  });

  it('pans and pinches with two fingers and ignores a third', () => {
    let gesture: Gesture = pointerDown(pointerDown([], finger(1, 0, 0)), finger(2, 100, 0));
    gesture = pointerDown(gesture, finger(3, 50, 50));
    expect(gesture).toHaveLength(2);
    const moved = pointerMove(gesture, 2, 200, 0);
    expect(moved.changes).toEqual([
      { type: 'pan', dx: 50, dy: 0 },
      { type: 'zoom', factor: 0.5 },
    ]);
    expect(pointerUp(moved.gesture, 1)).toHaveLength(1);
    expect(pointerMove(gesture, 9, 0, 0).changes).toEqual([]);
  });

  it('zooms with the wheel, away for a scroll down', () => {
    expect(wheelChange(100, 0)).toMatchObject({ type: 'zoom' });
    const out = applyChange(orbit, wheelChange(100, 0), 300);
    const closer = applyChange(orbit, wheelChange(-3, 1), 300);
    expect(out.distance).toBeGreaterThan(10);
    expect(closer.distance).toBeLessThan(10);
  });

  it('drags the ground with the finger', () => {
    const after = applyChange(orbit, { type: 'pan', dx: 30, dy: 0 }, 300);
    // at yaw 0 the screen's right is +x, so a drag right moves the target left
    expect(after.target[0]).toBeLessThan(0);
    expect(after.target[2]).toBeCloseTo(0, 6);
    const down = applyChange(orbit, { type: 'pan', dx: 0, dy: 30 }, 300);
    expect(down.target[2]).toBeLessThan(0);
  });

  it.each([
    ['turn-left', { yaw: -15 }],
    ['turn-right', { yaw: 15 }],
    ['tilt-up', { pitch: 55 }],
    ['tilt-down', { pitch: 35 }],
    ['zoom-in', { distance: 8 }],
    ['zoom-out', { distance: 12.5 }],
  ] as const)('does %s from a button', (command, wanted) => {
    expect(applyCommand(orbit, command)).toMatchObject(wanted);
  });
});

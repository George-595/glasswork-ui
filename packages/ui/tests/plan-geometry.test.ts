import { describe, expect, it } from 'vitest';
import {
  finiteFloor,
  fitTransform,
  floorBounds,
  labelPoint,
  planToScreen,
  pointInPolygon,
  polygonArea,
  screenToPlan,
  spreadMarkers,
  wallQuad,
  wallSegments,
} from '../src/plan/geometry';
import type { PlanOpening, PlanPoint, PlanWall } from '../src/plan/types';

const wall: PlanWall = {
  id: 'w',
  a: { x: 0, y: 0 },
  b: { x: 4000, y: 0 },
  thickness: 200,
  height: null,
  exterior: true,
};
const opening = (o: Partial<PlanOpening>): PlanOpening => ({
  id: 'o',
  wallId: 'w',
  kind: 'door',
  offset: 1000,
  width: 900,
  sill: 0,
  height: 2000,
  ...o,
});

describe('wallSegments', () => {
  const row = (s: ReturnType<typeof wallSegments>) =>
    s.map((p) => `${p.from}-${p.to}@${p.bottom}-${p.top}${p.solid ? ' solid' : ''}`);
  it.each([
    ['a plain wall', [], ['0-4000@0-2400 solid']],
    [
      'a door',
      [opening({})],
      ['0-550@0-2400 solid', '550-1450@2000-2400', '1450-4000@0-2400 solid'],
    ],
    [
      'a window',
      [opening({ kind: 'window', sill: 900, height: 1200 })],
      ['0-550@0-2400 solid', '550-1450@0-900', '550-1450@2100-2400', '1450-4000@0-2400 solid'],
    ],
    [
      'a full-height gap past the end',
      [opening({ offset: 3900, height: 2400 })],
      ['0-3450@0-2400 solid'],
    ],
    ["another wall's door", [opening({ wallId: 'x' })], ['0-4000@0-2400 solid']],
    [
      'overlapping openings',
      [opening({ height: 2400 }), opening({ offset: 1400, height: 2400 })],
      ['0-550@0-2400 solid', '1850-4000@0-2400 solid'],
    ],
  ])('%s', (_name, openings, expected) => {
    expect(row(wallSegments(wall, openings, 2400))).toEqual(expected);
  });
  it("uses the wall's own height when it has one", () => {
    expect(wallSegments({ ...wall, height: 1000 }, [], 2400)[0]?.top).toBe(1000);
  });
});

describe('wallQuad', () => {
  it('is the centre line widened by half the thickness each side', () => {
    expect(wallQuad(wall)).toEqual([
      { x: 0, y: 100 },
      { x: 4000, y: 100 },
      { x: 4000, y: -100 },
      { x: 0, y: -100 },
    ]);
    expect(wallQuad(wall, 500, 600)[1]).toEqual({ x: 600, y: 100 });
  });
});

describe('labelPoint', () => {
  const square: PlanPoint[] = [
    { x: 0, y: 0 },
    { x: 4000, y: 0 },
    { x: 4000, y: 4000 },
    { x: 0, y: 4000 },
  ];
  // an L: the centre of its bounding box is outside it
  const ell: PlanPoint[] = [
    { x: 0, y: 0 },
    { x: 6000, y: 0 },
    { x: 6000, y: 1500 },
    { x: 1500, y: 1500 },
    { x: 1500, y: 6000 },
    { x: 0, y: 6000 },
  ];
  it('is the middle of a square', () => {
    expect(labelPoint(square)).toEqual({ x: 2000, y: 2000 });
  });
  it('stays well inside an L', () => {
    const p = labelPoint(ell);
    expect(pointInPolygon(p, ell)).toBe(true);
    expect(Math.min(p.x, p.y)).toBeGreaterThan(600);
  });
  it('copes with nothing and with a flat outline', () => {
    expect(labelPoint([])).toEqual({ x: 0, y: 0 });
    expect(
      labelPoint([
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ]),
    ).toEqual({ x: 50, y: 0 });
  });
  it('signs the area by direction', () => {
    expect(polygonArea(square)).toBe(16_000_000);
    expect(polygonArea([...square].reverse())).toBe(-16_000_000);
  });
});

describe('fitTransform', () => {
  const t = fitTransform({ minX: 0, minY: 0, maxX: 10_000, maxY: 5000 }, 564, 400);
  it.each([
    [
      { x: 0, y: 0 },
      { x: 32, y: 325 },
    ],
    [
      { x: 10_000, y: 5000 },
      { x: 532, y: 75 },
    ],
  ])('puts %o at %o, y up', (plan, screen) => {
    expect(planToScreen(t, plan)).toEqual(screen);
    expect(screenToPlan(t, screen)).toEqual(plan);
  });
  it('shows something for an empty floor', () => {
    const empty = {
      id: 'f',
      label: 'F',
      elevation: 0,
      height: 2400,
      walls: [],
      openings: [],
      areas: [],
    };
    expect(floorBounds(empty)).toBeNull();
    expect(planToScreen(fitTransform(null, 400, 300), { x: 0, y: 0 })).toEqual({ x: 200, y: 150 });
  });
});

describe('spreadMarkers', () => {
  const gap = (a: PlanPoint, b: PlanPoint) => Math.hypot(a.x - b.x, a.y - b.y);
  it('leaves points that are far enough apart', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
    ];
    expect(spreadMarkers(points)).toEqual(points);
  });
  it.each([2, 3, 6])('spreads %i on one spot so none are closer than 40 px', (n) => {
    const out = spreadMarkers(Array.from({ length: n }, () => ({ x: 100, y: 100 })));
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++)
        expect(gap(out[i] as PlanPoint, out[j] as PlanPoint)).toBeGreaterThanOrEqual(39.9);
    expect(gap(out[0] as PlanPoint, { x: 100, y: 100 })).toBeGreaterThanOrEqual(24);
  });
  it('keeps crowds apart from each other too', () => {
    const out = spreadMarkers([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 50, y: 0 },
    ]);
    for (let i = 0; i < 3; i++)
      for (let j = i + 1; j < 3; j++)
        expect(gap(out[i] as PlanPoint, out[j] as PlanPoint)).toBeGreaterThanOrEqual(39.9);
  });
});

describe('bad numbers and huge shapes', () => {
  const outline = (w: number) => [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: 4000, y: 3000 },
    { x: 0, y: 3000 },
  ];
  it('labels a 1000 km typo quickly, once', () => {
    const huge = outline(1e9);
    const start = performance.now();
    const point = labelPoint(huge);
    expect(performance.now() - start).toBeLessThan(500);
    expect(pointInPolygon(point, huge)).toBe(true);
    expect(labelPoint(huge)).toBe(point);
  });
  it('drops what is not a number', () => {
    expect(labelPoint([{ x: Number.NaN, y: 0 }, ...outline(4000)])).toEqual({ x: 2000, y: 1500 });
    const floor = {
      id: 'f',
      label: 'F',
      elevation: 0,
      height: 2400,
      walls: [wall, { ...wall, id: 'bad', b: { x: Number.POSITIVE_INFINITY, y: 0 } }],
      openings: [opening({ width: Number.NaN })],
      areas: [{ id: 'a', label: 'A', outline: [{ x: Number.NaN, y: 0 }] }],
    };
    expect(finiteFloor(floor)).toMatchObject({ walls: [wall], openings: [], areas: [] });
    const clean = { ...floor, walls: [wall], openings: [], areas: [] };
    expect(finiteFloor(clean)).toBe(clean);
    expect(floorBounds(floor)).toEqual({ minX: 0, minY: 0, maxX: 4000, maxY: 0 });
    expect(wallSegments({ ...wall, a: { x: Number.NaN, y: 0 } }, [])).toEqual([]);
  });
});

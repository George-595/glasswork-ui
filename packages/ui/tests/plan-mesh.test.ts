import { describe, expect, it } from 'vitest';
import { buildMesh, type Mesh, type SceneView, viewBounds } from '../src/plan/scene/mesh';
import { slot } from '../src/plan/scene/palette';
import type { PlanFloor, PlanModel, PlanOpeningKind } from '../src/plan/types';

const floor = (over: Partial<PlanFloor> = {}): PlanFloor => ({
  id: 'ground',
  label: 'Ground floor',
  elevation: 0,
  height: 2600,
  walls: [],
  openings: [],
  areas: [],
  ...over,
});

const wall = (id: string, ax: number, ay: number, bx: number, by: number) => ({
  id,
  a: { x: ax, y: ay },
  b: { x: bx, y: by },
  thickness: 200,
  height: null,
  exterior: true,
});

const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

const triangles = (mesh: Mesh) => mesh.colours.length / 3;
const view = (over: Partial<SceneView> = {}): SceneView => ({
  floorId: 'ground',
  stack: 'focus',
  cut: false,
  ...over,
});
const one = (f: PlanFloor) => ({ floors: [f], markers: [] });

const opened = (kind: PlanOpeningKind, sill: number, height: number) =>
  one(
    floor({
      walls: [wall('w', 0, 0, 4000, 0)],
      openings: [{ id: 'o', wallId: 'w', kind, offset: 2000, width: 1000, sill, height }],
    }),
  );

/** The highest corner, in metres. */
const top = (mesh: Mesh) => Math.max(...mesh.positions.filter((_, i) => i % 3 === 1));

/** A floor of rooms: walls each with a door and a window, eight areas. */
const rooms = (id: string, elevation: number) => {
  const walls = [
    wall('s', 0, 0, 12000, 0),
    wall('e', 12000, 0, 12000, 9000),
    wall('n', 12000, 9000, 0, 9000),
    wall('w', 0, 9000, 0, 0),
    ...[3000, 6000, 9000].map((x) => wall(`x${x}`, x, 0, x, 9000)),
    wall('mid', 0, 4500, 12000, 4500),
  ];
  return floor({
    id,
    elevation,
    walls,
    openings: walls.flatMap((w) =>
      [1500, 6500].map((offset, i) => ({
        id: `${w.id}-${i}`,
        wallId: w.id,
        kind: i ? ('window' as const) : ('door' as const),
        offset,
        width: 900,
        sill: i ? 900 : 0,
        height: i ? 1200 : 2100,
      })),
    ),
    areas: Array.from({ length: 8 }, (_, i) => ({
      id: `r${i}`,
      label: `Room ${i}`,
      outline: rect((i % 4) * 3000, i < 4 ? 0 : 4500, (i % 4) * 3000 + 3000, i < 4 ? 4500 : 9000),
      ...(i === 0 ? { kind: 'stairs' as const } : {}),
    })),
  });
};

describe('the plan as triangles', () => {
  // a box is 10 triangles standing on the floor, 12 with an underside
  it('draws a plain wall as one box', () => {
    const mesh = buildMesh(one(floor({ walls: [wall('w', 0, 0, 4000, 0)] })), view());
    expect(triangles(mesh)).toBe(10);
    expect(mesh.opaqueCount).toBe(30);
    expect(mesh.transparentRanges).toEqual([]);
    expect(mesh.positions).toHaveLength(mesh.colours.length * 3);
    expect(mesh.normals).toHaveLength(mesh.colours.length * 3);
    expect(top(mesh)).toBeCloseTo(2.6, 5);
  });

  it.each([
    // kind, sill, height, opaque triangles, see-through triangles
    ['door', 0, 2100, 10 + 10 + 12, 0],
    ['opening', 0, 2600, 10 + 10, 0],
    ['window', 900, 1200, 10 + 10 + 10 + 12, 2],
  ] as const)('cuts a %s out of its wall', (kind, sill, height, opaque, clear) => {
    const mesh = buildMesh(opened(kind, sill, height), view());
    expect(mesh.opaqueCount / 3).toBe(opaque);
    expect(triangles(mesh) - opaque).toBe(clear);
  });

  it('stops walls and panes at 1.5 m when cut', () => {
    const mesh = buildMesh(opened('window', 900, 1200), view({ cut: true }));
    expect(top(mesh)).toBeCloseTo(1.5, 5);
    // two runs and the sill: no lintel
    expect(mesh.opaqueCount / 3).toBe(30);
    expect(mesh.transparentRanges).toEqual([{ start: 90, count: 6, alpha: 0.35 }]);
  });

  it('colours sides, tops and floors by slot, an area by its tone', () => {
    const mesh = buildMesh(
      one(
        floor({
          walls: [wall('w', 0, 0, 4000, 0)],
          areas: [
            { id: 'a', label: 'A', outline: rect(0, 0, 4000, 3000) },
            { id: 'b', label: 'B', outline: rect(0, 3000, 4000, 5000), tone: 'warning' },
          ],
        }),
      ),
      view(),
    );
    const solid = new Set(mesh.colours.slice(0, mesh.opaqueCount));
    for (const role of ['plan-wall', 'plan-wall-top', 'plan-ground', 'surface-solid'] as const) {
      expect(solid.has(slot(role))).toBe(true);
    }
    // the tone is a wash, so it lies over its base in the see-through part
    const [wash] = mesh.transparentRanges;
    expect(wash).toEqual({ start: mesh.opaqueCount, count: 6, alpha: 1 });
    expect([...new Set(mesh.colours.slice(mesh.opaqueCount))]).toEqual([slot('warning-soft')]);
  });

  const stairs = { id: 's', label: 'Stairs', kind: 'stairs', outline: rect(0, 0, 1000, 2400) };
  const house: PlanModel = {
    floors: [
      floor({ areas: [stairs as PlanFloor['areas'][number]] }),
      floor({ id: 'upper', elevation: 2800, walls: [wall('u', 0, 0, 4000, 0)] }),
    ],
    markers: [],
  };

  it('builds stairs as eight steps up to the floor above, and none from the top floor', () => {
    const mesh = buildMesh(house, view());
    expect(triangles(mesh)).toBe(2 + 8 * 10);
    expect(top(mesh)).toBeCloseTo(2.6, 5);
    const only = buildMesh(one(house.floors[0] as PlanFloor), view());
    expect(triangles(only)).toBe(2);
  });

  it('hides floors above, fades floors below, and spreads them when all are shown', () => {
    const upper = buildMesh(house, view({ floorId: 'upper' }));
    expect(upper.opaqueCount / 3).toBe(10);
    expect(upper.transparentRanges).toEqual([{ start: 30, count: 246, alpha: 0.45 }]);
    const all = buildMesh(house, view({ stack: 'all' }));
    expect(triangles(all)).toBe(82 + 10);
    expect(all.transparentRanges).toEqual([]);
    expect(top(all)).toBeCloseTo(2.8 + 1.5 + 2.6, 5);
    expect(viewBounds(house, view({ stack: 'all' })).max[1]).toBeCloseTo(6.9, 5);
    expect(viewBounds(house, view()).max[1]).toBeCloseTo(2.6, 5);
  });

  it('fits an empty model and an unknown floor without breaking', () => {
    const empty = { floors: [], markers: [] };
    expect(triangles(buildMesh(empty, view()))).toBe(0);
    expect(viewBounds(empty, view()).max).toEqual([5, 1.5, 3.5]);
    expect(triangles(buildMesh(house, view({ floorId: 'nowhere' })))).toBe(82);
  });

  it('fans a view cone on the focus floor only, clockwise from plan +y', () => {
    const marker = { id: 'c', x: 0, y: 0, z: 2000, label: 'Camera', icon: 'camera' as const };
    const cone = { heading: 90, cone: { fov: 60, range: 3000 } };
    const mesh = buildMesh(
      {
        floors: house.floors,
        markers: [
          { ...marker, ...cone, floorId: 'ground' },
          { ...marker, ...cone, id: 'd', floorId: 'upper' },
          { ...marker, id: 'e', floorId: 'ground' },
        ],
      },
      view(),
    );
    const [range, edge] = mesh.transparentRanges.slice(-2);
    expect(range).toMatchObject({ count: 18, alpha: 0.15 });
    // six rim lines and the two sides
    expect(edge).toMatchObject({ count: 48, alpha: 0.6 });
    const xs = mesh.positions
      .slice((range?.start ?? 0) * 3, (edge?.start ?? 0) * 3)
      .filter((_, i) => i % 3 === 0);
    // heading 90 points along +x
    expect(Math.max(...xs)).toBeCloseTo(3, 5);
    expect(Math.min(...xs)).toBe(0);
  });

  it('keeps a two-floor building of rooms, doors and windows under 5 000 triangles', () => {
    const mesh = buildMesh(
      { floors: [rooms('ground', 0), rooms('upper', 2800)], markers: [] },
      view({ stack: 'all' }),
    );
    expect(triangles(mesh)).toBeGreaterThan(500);
    expect(triangles(mesh)).toBeLessThan(5000);
  });
});

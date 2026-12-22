import { describe, expect, it } from 'vitest';
import { faceAt } from '../src/plan/editor/faces';
import {
  emptyHistory,
  HISTORY_LIMIT,
  push,
  rebase,
  redo,
  type Step,
  same,
  undo,
} from '../src/plan/editor/history';
import { crossesItself, limitProblem } from '../src/plan/editor/limits';
import { snapPoint } from '../src/plan/editor/snap';
import {
  addArea,
  addOpening,
  addWall,
  hitTest,
  moveSelection,
  newId,
  removeSelection,
  setArea,
  setOpening,
  setWall,
  underPoint,
} from '../src/plan/editor/tools';
import { polygonArea } from '../src/plan/geometry';
import type { PlanFloor, PlanPoint } from '../src/plan/types';
import { twoRooms } from './plan-fixture';

const wallOf = (floor: PlanFloor, id: string) => floor.walls.find((w) => w.id === id);
const xs = (floor: PlanFloor, id: string) =>
  floor.areas.find((a) => a.id === id)?.outline.map((p) => p.x);

describe('move', () => {
  it('a whole wall takes the corners it shares, so the rooms either side resize', () => {
    const floor = moveSelection(twoRooms(), { kind: 'wall', id: 'mid' }, 500, 0);
    expect([wallOf(floor, 'mid')?.a.x, wallOf(floor, 'mid')?.b.x]).toEqual([4500, 4500]);
    expect(xs(floor, 'left')).toEqual([0, 4500, 4500, 0]);
    expect(xs(floor, 'right')).toEqual([4500, 8000, 8000, 4500]);
    const east = moveSelection(twoRooms(), { kind: 'wall', id: 'east' }, 1000, 0);
    expect(wallOf(east, 'south')?.b).toEqual({ x: 9000, y: 0 });
    expect(wallOf(east, 'north')?.a).toEqual({ x: 9000, y: 4000 });
    expect(xs(east, 'right')).toEqual([4000, 9000, 9000, 4000]);
  });
  it("a wall's end moves alone", () => {
    const floor = moveSelection(twoRooms(), { kind: 'end', id: 'south', end: 'b' }, 0, -300);
    expect(wallOf(floor, 'south')?.b).toEqual({ x: 8000, y: -300 });
    expect(wallOf(floor, 'east')?.a).toEqual({ x: 8000, y: 0 });
  });
  it('an end cannot be pulled onto the other', () => {
    const floor = moveSelection(twoRooms(), { kind: 'end', id: 'mid', end: 'b' }, 0, -3950);
    expect(wallOf(floor, 'mid')?.b).toEqual({ x: 4000, y: 4000 });
  });
  it.each([
    ['along its wall', 0, 500, 2500],
    ['to the end, clamped', 0, 9000, 3550],
    ['across its wall, not at all', 500, 0, 2000],
  ])('a door moves %s', (_name, dx, dy, offset) => {
    const floor = moveSelection(twoRooms(), { kind: 'opening', id: 'door-1' }, dx, dy);
    expect(floor.openings[0]?.offset).toBe(offset);
  });
  it('a room or one corner of it', () => {
    expect(xs(moveSelection(twoRooms(), { kind: 'area', id: 'left' }, 50, 0), 'left')).toEqual([
      50, 4050, 4050, 50,
    ]);
    expect(
      xs(moveSelection(twoRooms(), { kind: 'corner', id: 'left', index: 1 }, 50, 0), 'left'),
    ).toEqual([0, 4050, 4000, 0]);
  });
});

describe('openings', () => {
  it.each([
    ['near the start', { x: 4000, y: 60 }, 450],
    ['near the far end', { x: 4000, y: 3990 }, 3550],
    ['in the middle', { x: 4010, y: 1500 }, 1500],
  ])('a door tapped %s stays inside the wall', (_name, at, offset) => {
    const added = addOpening(twoRooms(), 'door', at, 100);
    const door = added?.floor.openings.find((o) => o.id === added.id);
    expect([door?.wallId, door?.offset, door?.width]).toEqual(['mid', offset, 900]);
  });
  it('a window has a sill and a tap off any wall adds nothing', () => {
    const added = addOpening(twoRooms(), 'window', { x: 2000, y: 0 }, 100);
    expect(added?.floor.openings.at(-1)).toMatchObject({ wallId: 'south', sill: 900, width: 1200 });
    expect(addOpening(twoRooms(), 'window', { x: 2000, y: 2000 }, 100)).toBeNull();
  });
  it('typed numbers are clamped too, and a short wall narrows the opening', () => {
    expect(setOpening(twoRooms(), 'door-1', { width: 9000 }).openings[0]).toMatchObject({
      width: 4000,
      offset: 2000,
    });
    const short = moveSelection(twoRooms(), { kind: 'end', id: 'mid', end: 'b' }, 0, -3400);
    expect(short.openings[0]).toMatchObject({ width: 600, offset: 300 });
  });
});

describe('adding and removing', () => {
  it('walls need some length, areas enclose something and turn anticlockwise', () => {
    expect(addWall(twoRooms(), { x: 0, y: 0 }, { x: 40, y: 0 })).toBeNull();
    expect(addWall(twoRooms(), { x: 0, y: 0 }, { x: 0, y: -1000 })?.id).toBe('wall-6');
    const clockwise = [
      { x: 0, y: 0 },
      { x: 0, y: 1000 },
      { x: 1000, y: 0 },
    ];
    const added = addArea(twoRooms(), clockwise);
    expect(polygonArea(added?.floor.areas.at(-1)?.outline ?? [])).toBeGreaterThan(0);
    expect(addArea(twoRooms(), clockwise.slice(0, 2))).toBeNull();
    expect(newId('a', [{ id: 'a2' }])).toBe('a3');
  });
  it('a wall goes with its openings and says so', () => {
    const { floor, message } = removeSelection(twoRooms(), { kind: 'wall', id: 'mid' });
    expect([floor.walls.length, floor.openings.length, message]).toEqual([
      4,
      0,
      'Wall 5 deleted, with its opening.',
    ]);
  });
  it('a room keeps at least three corners', () => {
    let floor = removeSelection(twoRooms(), { kind: 'corner', id: 'left', index: 0 }).floor;
    expect(floor.areas[0]?.outline).toHaveLength(3);
    floor = removeSelection(floor, { kind: 'corner', id: 'left', index: 0 }).floor;
    expect(floor.areas[0]?.outline).toHaveLength(3);
  });
});

describe('hitTest', () => {
  it.each([
    ['a wall end', { x: 30, y: 20 }, { kind: 'end', id: 'south', end: 'a' }],
    ['an opening', { x: 4020, y: 2100 }, { kind: 'opening', id: 'door-1' }],
    ['a wall', { x: 2000, y: 40 }, { kind: 'wall', id: 'south' }],
    ['a room', { x: 6000, y: 2000 }, { kind: 'area', id: 'right' }],
    ['nothing', { x: 12_000, y: 0 }, null],
  ])('finds %s', (_name, at, expected) => {
    expect(hitTest(twoRooms(), at, 100)).toEqual(expected);
  });
});

describe('snapPoint', () => {
  const walls = twoRooms().walls;
  const ctx = { walls, scale: 0.1, grid: 50 };
  const from = { x: 10_000, y: 10_000 };
  const at = (degrees: number): PlanPoint => ({
    x: from.x + 3000 * Math.cos((degrees * Math.PI) / 180),
    y: from.y + 3000 * Math.sin((degrees * Math.PI) / 180),
  });
  it('to a wall end within 12 px, not beyond', () => {
    expect(snapPoint({ x: 8100, y: 40 }, ctx)).toEqual({ x: 8000, y: 0 });
    expect(snapPoint({ x: 8140, y: 40 }, ctx)).toEqual({ x: 8150, y: 50 });
  });
  it('to the angle at 6 degrees and not at 8', () => {
    expect(snapPoint(at(6), { ...ctx, from })).toEqual({ x: 13_000, y: 10_000 });
    expect(snapPoint(at(96), { ...ctx, from })).toEqual({ x: 10_000, y: 13_000 });
    expect(snapPoint(at(8), { ...ctx, from })).toEqual({ x: 12_950, y: 10_400 });
  });
  it('to 45 degrees with equal legs', () => {
    expect(snapPoint(at(48), { ...ctx, from })).toEqual({ x: 12_100, y: 12_100 });
  });
});

describe('fill from walls', () => {
  const corners = (p: PlanPoint[] | null) =>
    p
      ?.map((q) => `${q.x},${q.y}`)
      .toSorted()
      .join(' ') ?? null;
  it.each([
    ['the left room', { x: 1000, y: 1000 }, '0,0 0,4000 4000,0 4000,4000'],
    ['the right room', { x: 7000, y: 3000 }, '4000,0 4000,4000 8000,0 8000,4000'],
  ])('finds %s of two', (_name, at, expected) => {
    const outline = faceAt(twoRooms().walls, at);
    expect(corners(outline)).toBe(expected);
    expect(polygonArea(outline ?? [])).toBe(16_000_000);
  });
  it('finds nothing outside, or where the loop is open; a dead end is ignored', () => {
    expect(faceAt(twoRooms().walls, { x: 9000, y: 0 })).toBeNull();
    const open = twoRooms().walls.filter((w) => w.id !== 'north');
    expect(faceAt(open, { x: 1000, y: 1000 })).toBeNull();
    const spur = addWall(twoRooms(), { x: 0, y: 2000 }, { x: 1500, y: 2000 });
    expect(faceAt(spur?.floor.walls ?? [], { x: 1000, y: 1000 })).toHaveLength(4);
  });
});

describe('history', () => {
  const step = (before: PlanFloor, after: PlanFloor): Step => ({ kind: 'floor', before, after });
  it('undoes a delete and redoes it, in the same places', () => {
    const before = twoRooms();
    const after = removeSelection(before, { kind: 'wall', id: 'mid' }).floor;
    const back = undo(push(emptyHistory, step(before, after)));
    expect(back?.step).toEqual(step(before, after));
    expect(redo(back?.history ?? emptyHistory)?.step).toBe(back?.step);
    expect(same(rebase(after, after, before), before)).toBe(true);
    expect(same(rebase(before, before, after), after)).toBe(true);
    expect(undo(emptyHistory)).toBeNull();
    expect(redo(emptyHistory)).toBeNull();
  });
  it('leaves alone what changed from elsewhere since', () => {
    const before = twoRooms();
    const after = moveSelection(before, { kind: 'area', id: 'left' }, 0, 50);
    const elsewhere = setArea(setArea(after, 'right', { label: 'Theirs' }), 'left', {
      label: 'Mine no more',
    });
    const undone = rebase(elsewhere, after, before);
    expect(undone.areas.map((a) => [a.label, a.outline[0]?.y])).toEqual([
      ['Mine no more', 0],
      ['Theirs', 0],
    ]);
    const again = moveSelection(after, { kind: 'area', id: 'left' }, 0, 7);
    expect(same(rebase(again, after, before), again)).toBe(true);
  });
  it(`keeps ${HISTORY_LIMIT} steps`, () => {
    let h = emptyHistory;
    for (let i = 0; i < 60; i++) h = push(h, step({ ...twoRooms(), elevation: i }, twoRooms()));
    const first = h.past[0];
    expect([h.past.length, first?.kind === 'floor' && first.before.elevation]).toEqual([50, 10]);
  });
});

describe('limits', () => {
  const floor = twoRooms();
  it.each([
    [
      'a wall flattened',
      moveSelection(floor, { kind: 'wall', id: 'north' }, 0, -4000),
      /100 mm long/,
    ],
    ['a zero-length wall', setWall(floor, 'south', { b: { x: 0, y: 0 } }), /100 mm long/],
    ['too thick', setWall(floor, 'south', { thickness: 900 }), /Thickness/],
    ['a negative height', setWall(floor, 'south', { height: -5 }), /Height must be/],
    ['below a door', setWall(floor, 'mid', { height: 1000 }), /taller than its wall/],
    ['a sunk sill', setOpening(floor, 'door-1', { sill: -1 }), /below the floor/],
    ['a low opening', setOpening(floor, 'door-1', { height: 0 }), /at least 300 mm high/],
    ['too far away', setWall(floor, 'south', { b: { x: 2e9, y: 0 } }), /100 m/],
    [
      'a bow tie',
      moveSelection(floor, { kind: 'corner', id: 'left', index: 1 }, -2000, 5000),
      /cross itself/,
    ],
  ])('refuses %s', (_name, after, why) => {
    expect(limitProblem(floor, after)).toMatch(why);
  });
  it('judges only what changed', () => {
    const odd = setWall(floor, 'south', { thickness: 5 });
    expect(limitProblem(odd, moveSelection(odd, { kind: 'area', id: 'left' }, 50, 0))).toBeNull();
    expect(crossesItself(floor.areas[0]?.outline ?? [])).toBe(false);
  });
});

describe('ids and the selection', () => {
  it('a deleted id is not used again', () => {
    expect(newId('wall-', [{ id: 'wall-1' }], new Set(['wall-2', 'wall-3']))).toBe('wall-4');
  });
  it.each([
    [{ kind: 'wall', id: 'south' }, { x: 2000, y: 90 }, true],
    [{ kind: 'wall', id: 'south' }, { x: 2000, y: 900 }, false],
    [{ kind: 'end', id: 'south', end: 'b' }, { x: 7950, y: 0 }, true],
    [{ kind: 'opening', id: 'door-1' }, { x: 4000, y: 2300 }, true],
    [{ kind: 'area', id: 'left' }, { x: 6000, y: 2000 }, false],
    [{ kind: 'corner', id: 'left', index: 2 }, { x: 4000, y: 3950 }, true],
  ] as const)('%o under %o: %s', (selection, at, is) => {
    expect(underPoint(twoRooms(), selection, at, 100)).toBe(is);
  });
});

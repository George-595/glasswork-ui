import { describe, expect, it } from 'vitest';
import { placeCallouts } from '../src/plan/callouts';
import { BADGE, placeLocks } from '../src/plan/locks';
import type { PlanFloor, PlanPoint } from '../src/plan/types';
import { twoRooms } from './plan-fixture';

/** One door, 100 px wide on screen, its middle at (200, 100). */
const floor: PlanFloor = {
  ...twoRooms(),
  walls: [
    {
      id: 'w',
      a: { x: 0, y: 100 },
      b: { x: 400, y: 100 },
      thickness: 4,
      height: 2400,
      exterior: false,
    },
  ],
  openings: [
    {
      id: 'door',
      wallId: 'w',
      kind: 'door',
      offset: 200,
      width: 100,
      sill: 0,
      height: 2100,
      locked: true,
    },
  ],
};
const place = (at: PlanPoint[], half = 24) =>
  placeLocks(floor, (_, p) => p, { at, half })[0] as ReturnType<typeof placeLocks>[number];
const clearOf = (p: PlanPoint, b: PlanPoint, half: number) =>
  Math.max(Math.abs(p.x - b.x), Math.abs(p.y - b.y)) >= half + BADGE / 2;

describe('where a lock sits', () => {
  it('sits on the middle of its door, with no line, when nothing is there', () => {
    expect(place([])).toMatchObject({ at: { x: 200, y: 100 } });
    expect(place([]).from).toBeUndefined();
  });

  it('moves along its own door off a button, still with no line', () => {
    const button = { x: 185, y: 100 };
    const lock = place([button]);
    expect(lock.from).toBeUndefined();
    expect(lock.at.y).toBe(100);
    expect(lock.at.x).toBeGreaterThan(200);
    expect(lock.at.x).toBeLessThanOrEqual(250);
    expect(clearOf(lock.at, button, 24)).toBe(true);
  });

  it('leaves a covered door for a free spot, tied back to it by a line, on no button', () => {
    const buttons = [160, 200, 240].map((x) => ({ x, y: 100 }));
    const lock = place(buttons);
    expect(lock.from?.y).toBe(100);
    for (const b of buttons) expect(clearOf(lock.at, b, 24)).toBe(true);
    expect(Math.hypot(lock.at.x - 200, lock.at.y - 100)).toBeLessThan(120);
  });

  it('keeps cards off it', () => {
    const [card] = placeCallouts([{ at: { x: 100, y: 100 }, width: 80, height: 40 }], 400, 300, [
      { x: 100, y: 52, width: BADGE, height: BADGE },
    ]);
    expect(card?.y).toBeGreaterThan(100);
  });
});

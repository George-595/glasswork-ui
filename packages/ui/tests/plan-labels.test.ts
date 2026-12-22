import { describe, expect, it } from 'vitest';
import { placeLabel } from '../src/plan/labels';

const room = (width: number, height: number) => [
  { x: 0, y: 0 },
  { x: width, y: 0 },
  { x: width, y: height },
  { x: 0, y: height },
];

describe('where a room’s name goes', () => {
  it('sits on its spot with both lines when the room is big enough', () => {
    const place = placeLabel(room(300, 200), { x: 150, y: 100 }, 'Workshop', 'Benches', []);
    expect(place).toEqual({ at: { x: 150, y: 100 }, note: true, maxWidth: 144 });
  });

  it('stays inside the walls, however near one its spot is', () => {
    const place = placeLabel(room(150, 100), { x: 75, y: 99 }, 'Meeting room', undefined, []);
    // a one-line chip is 22 px, and the wall takes 6
    expect(place.at.y).toBe(100 - 6 - 11);
    expect(place.maxWidth).toBe(138);
  });

  it('gives up the second line before it leaves a low room', () => {
    const place = placeLabel(room(200, 40), { x: 100, y: 20 }, 'Hall', 'Coats', []);
    expect(place.note).toBe(false);
  });

  it('steps off a marker', () => {
    const place = placeLabel(room(300, 200), { x: 150, y: 100 }, 'Office', undefined, [
      { x: 150, y: 100 },
    ]);
    expect(Math.abs(place.at.y - 100)).toBeGreaterThan(16);
    expect(place.at.x).toBe(150);
  });

  it('keeps to the spot of a shape it cannot measure', () => {
    expect(placeLabel([], { x: 5, y: 5 }, 'x', undefined, []).at).toEqual({ x: 5, y: 5 });
  });
});

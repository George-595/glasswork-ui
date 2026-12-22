// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { applyCommand, bindControls, type Change } from '../src/plan/scene/controls';
import type { Orbit } from '../src/plan/scene/math';

let stop: (() => void) | undefined;
afterEach(() => stop?.());

function bound(used = true) {
  const element = document.createElement('div');
  const seen: Change[] = [];
  stop = bindControls(element, (change) => {
    seen.push(change);
    return used;
  });
  const send = (type: string, over: Record<string, unknown> = {}) => {
    const event = new Event(type, { cancelable: true });
    Object.assign(event, { pointerId: 1, clientX: 0, clientY: 0, button: 0, ...over });
    element.dispatchEvent(event);
    return event;
  };
  return { element, seen, send };
}

describe('the pointer, finger and wheel on the scene', () => {
  it('turns with one finger, and stops at its release', () => {
    const { seen, send } = bound();
    expect(send('pointerdown').defaultPrevented).toBe(true);
    send('pointermove', { clientX: 10, clientY: 4 });
    send('pointerup');
    send('pointermove', { clientX: 90 });
    expect(seen).toEqual([{ type: 'turn', dx: 10, dy: 4 }]);
  });

  it.each([{ button: 2 }, { shiftKey: true }])('pans with %o', (how) => {
    const { seen, send } = bound();
    send('pointerdown', how);
    send('pointermove', { clientX: 5 });
    expect(seen).toEqual([{ type: 'pan', dx: 5, dy: 0 }]);
  });

  it('pans and pinches with two fingers, and forgets a cancelled one', () => {
    const { seen, send } = bound();
    send('pointerdown');
    send('pointerdown', { pointerId: 2, clientX: 100 });
    send('pointermove', { pointerId: 2, clientX: 200 });
    expect(seen.map((c) => c.type)).toEqual(['pan', 'zoom']);
    send('pointercancel', { pointerId: 2 });
    seen.length = 0;
    send('pointermove', { clientX: 1 });
    expect(seen.map((c) => c.type)).toEqual(['turn']);
  });

  it('holds the page still for a wheel it uses, and lets it scroll at the limit', () => {
    const used = bound(true);
    expect(used.send('wheel', { deltaY: 100, deltaMode: 0 }).defaultPrevented).toBe(true);
    stop?.();
    const spent = bound(false);
    expect(spent.send('wheel', { deltaY: 100, deltaMode: 0 }).defaultPrevented).toBe(false);
    expect(spent.seen).toHaveLength(1);
  });

  it('keeps the menu off a right drag, and listens to nothing once stopped', () => {
    const { seen, send } = bound();
    expect(send('contextmenu').defaultPrevented).toBe(true);
    stop?.();
    send('pointerdown');
    send('pointermove', { clientX: 10 });
    expect(send('wheel', { deltaY: 1, deltaMode: 0 }).defaultPrevented).toBe(false);
    expect(seen).toEqual([]);
  });
});

describe('the pan buttons', () => {
  const start: Orbit = { yaw: 0, pitch: 50, distance: 10, target: [0, 0, 0] };
  it.each([
    // yaw 0 looks from plan -y: world +x is right, -z is away
    ['pan-left', 0, -1],
    ['pan-right', 0, 1],
    ['pan-up', 2, -1],
    ['pan-down', 2, 1],
  ] as const)('%s moves what is looked at', (command, axis, sign) => {
    const next = applyCommand(start, command);
    expect(Math.sign(next.target[axis])).toBe(sign);
    expect(next.distance).toBe(10);
  });
});

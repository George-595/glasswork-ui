// @vitest-environment jsdom
/* The editor driven as a person would: by keyboard alone, and by single taps. jsdom has no layout,
   so the plan is drawn at its default 640 by 480 px and taps are given in those pixels. */
import axe from 'axe-core';
import { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fitTransform, floorBounds, planToScreen } from '../src/plan/geometry';
import { PlanEditor, type PlanEditorProps } from '../src/plan/PlanEditor';
import type { PlanFloor, PlanMarker, PlanPoint } from '../src/plan/types';
import { twoRooms } from './plan-fixture';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
let now: PlanFloor;
beforeEach(() => {
  host = document.createElement('main');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.documentElement.removeAttribute('data-skin');
  document.documentElement.removeAttribute('data-theme');
});

const lamp: PlanMarker = {
  id: 'lamp',
  floorId: 'level',
  x: 2000,
  y: 1000,
  z: 1000,
  icon: 'home',
  label: 'Lamp',
  state: 'on',
};

type Extra = Partial<Omit<PlanEditorProps, 'floor' | 'onChange'>>;
function Held({ start, ...props }: Extra & { start: PlanFloor }) {
  const [floor, setFloor] = useState(start);
  useEffect(() => {
    now = floor;
  }, [floor]);
  return (
    <PlanEditor
      label="Edit level"
      areaChoices={[{ id: 'r1', label: 'Kitchen' }]}
      {...props}
      floor={floor}
      onChange={setFloor}
    />
  );
}
const mount = (props: Extra = {}, start = twoRooms()) =>
  act(() => root.render(<Held start={start} {...props} />));

const surface = () => host.querySelector('[role="application"]') as HTMLElement;
const button = (name: string) => {
  const found = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent) === name,
  );
  if (!found) throw new Error(`no button ${name}`);
  return found;
};
const press = (name: string) => act(() => button(name).click());
const tool = (name: string) =>
  act(() => {
    const radio = [...host.querySelectorAll<HTMLElement>('[role="radio"]')].find(
      (r) => r.textContent === name,
    );
    radio?.click();
  });
const key = (k: string, more: KeyboardEventInit = {}, target: Element = surface()) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...more }));
  });
const keys = (k: string, times: number, more?: KeyboardEventInit) => {
  for (let i = 0; i < times; i++) key(k, more);
};
const fit = fitTransform(floorBounds(twoRooms(), [lamp]), 640, 480);
const tap = (p: PlanPoint) => {
  const s = planToScreen(fit, p);
  // as a browser does: a press, a release, then the click
  for (const type of ['pointerdown', 'pointerup', 'click'])
    act(() => {
      const init = { bubbles: true, detail: 1, button: 0, clientX: s.x, clientY: s.y };
      surface().dispatchEvent(
        type === 'click'
          ? new MouseEvent(type, init)
          : new PointerEvent(type, { ...init, pointerId: 1, pointerType: 'mouse' }),
      );
    });
};
const says = () =>
  [...host.querySelectorAll('[role="status"]')].map((n) => n.textContent).join(' ');
const field = (label: string) => {
  const found = [...host.querySelectorAll('label')].find((l) => l.textContent === label);
  return document.getElementById(found?.htmlFor ?? '') as HTMLInputElement;
};
const set = (el: HTMLInputElement | HTMLSelectElement, value: string) =>
  act(() => {
    const proto = Object.getPrototypeOf(el) as object;
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
    el.dispatchEvent(
      new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
    );
  });

describe('by keyboard alone', () => {
  // the crosshair starts at the middle of the view: (4000, 2000), on the middle wall's door
  it('selects, moves, deletes, undoes and redoes', () => {
    mount();
    key('Enter');
    expect(field('Width (mm)').value).toBe('900');
    keys('ArrowUp', 2);
    expect(now.openings[0]?.offset).toBe(2100);
    key('ArrowDown', { shiftKey: true });
    expect(now.openings[0]?.offset).toBe(2090);
    key('Delete');
    expect(now.openings).toHaveLength(0);
    expect(says()).toContain('Door 1 deleted.');
    key('z', { ctrlKey: true });
    expect(now.openings).toHaveLength(1);
    key('z', { ctrlKey: true, shiftKey: true });
    expect(now.openings).toHaveLength(0);
  });

  it('draws a chain of walls with arrows and Enter, and Escape ends it', () => {
    mount();
    tool('Wall');
    keys('ArrowRight', 1);
    key('Enter');
    keys('ArrowRight', 20);
    key('Enter');
    keys('ArrowUp', 10);
    key('Enter');
    key('Escape');
    expect(says()).toContain('Chain ended.');
    expect(now.walls.slice(5).map((w) => [w.a, w.b])).toEqual([
      [
        { x: 4100, y: 2000 },
        { x: 6100, y: 2000 },
      ],
      [
        { x: 6100, y: 2000 },
        { x: 6100, y: 3000 },
      ],
    ]);
  });

  it('adds a window and a room, and fills a room from its walls', () => {
    mount({}, { ...twoRooms(), areas: [] });
    tool('Window');
    keys('ArrowDown', 20);
    keys('ArrowRight', 20);
    key('Enter');
    expect(now.openings.at(-1)).toMatchObject({ kind: 'window', wallId: 'south', offset: 6000 });
    tool('Room');
    act(() => (host.querySelector('[role="switch"]') as HTMLElement).click());
    keys('ArrowUp', 10);
    key('Enter');
    expect(now.areas).toHaveLength(1);
    expect(now.areas[0]?.outline.map((p) => p.x).toSorted()).toEqual([4000, 4000, 8000, 8000]);
  });

  it('closes a room by its corners', () => {
    mount({}, { ...twoRooms(), walls: [], openings: [], areas: [] });
    tool('Room');
    key('Enter');
    keys('ArrowRight', 30);
    key('Enter');
    keys('ArrowUp', 30);
    key('Enter');
    press('Close room');
    expect(now.areas[0]?.outline).toHaveLength(3);
    expect(says()).toContain('Room added.');
  });

  it('says why a corner cannot go, and does not say it went', () => {
    const outline = [
      { x: 0, y: 0 },
      { x: 4000, y: 0 },
      { x: 8000, y: 0 },
      { x: 4000, y: 4000 },
    ];
    mount(
      {},
      { ...twoRooms(), walls: [], openings: [], areas: [{ id: 'r1', label: 'Kitchen', outline }] },
    );
    tap(outline[3] as PlanPoint);
    key('Delete');
    expect(now.areas[0]?.outline).toHaveLength(4);
    expect(says()).toContain('no space in it');
    expect(says()).not.toContain('deleted');
  });

  it('moves a device from its button', () => {
    const moved = vi.fn<(id: string, p: PlanPoint) => void>();
    mount({ markers: [lamp], onMarkerMove: moved });
    key('ArrowLeft', {}, button('Lamp, on'));
    expect(moved).toHaveBeenCalledWith('lamp', { x: 1950, y: 1000 });
  });
});

describe('by single taps', () => {
  it('adds a door near the end of a wall, inside it', () => {
    mount();
    tool('Door');
    tap({ x: 4000, y: 3900 });
    expect(now.openings.at(-1)).toMatchObject({ wallId: 'mid', offset: 3550 });
    tap({ x: 2000, y: 2000 });
    expect(says()).toContain('Tap on a wall.');
  });

  it('draws walls and finishes them with a button', () => {
    mount();
    tool('Wall');
    tap({ x: 0, y: 0 });
    tap({ x: 0, y: -1000 });
    press('Finish walls');
    expect(now.walls.at(-1)).toMatchObject({ a: { x: 0, y: 0 }, b: { x: 0, y: -1000 } });
    press('Undo');
    expect(now.walls).toHaveLength(5);
    press('Redo');
    expect(now.walls).toHaveLength(6);
  });

  it('moves with buttons and takes exact numbers from the side form', () => {
    mount();
    tap({ x: 6000, y: 0 });
    press('Move down');
    expect(now.walls[0]?.a.y).toBe(-50);
    set(field('Thickness (mm)'), '220');
    key('Enter', {}, field('Thickness (mm)'));
    expect(now.walls[0]?.thickness).toBe(220);
    press('Delete wall');
    expect(now.walls).toHaveLength(4);
  });

  it('links a room, or makes a new one', async () => {
    const onNewArea = vi.fn<() => Promise<{ id: string; label: string }>>(async () => ({
      id: 'r9',
      label: 'Library',
    }));
    mount({ onNewArea });
    tap({ x: 2000, y: 2000 });
    const select = () => host.querySelectorAll('select')[1] as HTMLSelectElement;
    set(select(), 'r1');
    expect(now.areas[0]).toMatchObject({ link: 'r1', label: 'Kitchen' });
    await act(async () => set(select(), '__new'));
    expect(onNewArea).toHaveBeenCalledOnce();
    expect(now.areas[0]).toMatchObject({ link: 'r9', label: 'Library' });
  });

  it('selects from the list, and a problem selects its item', () => {
    mount({
      markers: [lamp],
      onMarkerMove: () => {},
      validate: () => [{ path: 'openings[0].width', message: 'The door is too wide' }],
    });
    set(host.querySelector('select') as HTMLSelectElement, 'area:right');
    expect(field('Name').value).toBe('Studio');
    press('The door is too wide');
    expect(field('Width (mm)').value).toBe('900');
    act(() => button('Lamp, on').click());
    expect(field('Device x (mm)').value).toBe('2000');
  });
});

describe('the editor as a page', () => {
  it('renders on a server without a window', () => {
    vi.stubGlobal('window', undefined);
    try {
      const html = renderToString(
        <PlanEditor label="Edit level" floor={twoRooms()} areaChoices={[]} onChange={() => {}} />,
      );
      expect(html).toContain('aria-label="Edit level"');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('gives every button 48 px under a coarse pointer', () => {
    mount({ markers: [lamp], onMarkerMove: () => {} });
    tap({ x: 6000, y: 0 });
    const small = [...host.querySelectorAll('button:not([role="switch"])')].filter(
      (b) => !/pointer-coarse:(size-12|min-h-12)/.test(b.className),
    );
    expect(small.map((b) => b.outerHTML.slice(0, 80))).toEqual([]);
  });

  for (const skin of ['enterprise', 'glass'])
    for (const theme of ['light', 'dark'])
      it(`passes axe, ${skin} ${theme}`, async () => {
        document.documentElement.setAttribute('data-skin', skin);
        document.documentElement.setAttribute('data-theme', theme);
        mount({ markers: [lamp], onMarkerMove: () => {} });
        tap({ x: 2000, y: 2000 });
        const result = await axe.run(host, { rules: { 'color-contrast': { enabled: false } } });
        expect(result.violations).toEqual([]);
      });
});

const point = (type: string, el: Element, x: number, y: number, more: PointerEventInit = {}) =>
  act(() => {
    el.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: x,
        clientY: y,
        ...more,
      }),
    );
  });
/* drag from a plan point by (dx, dy) screen px */
const drag = (el: Element, from: PlanPoint, dx: number, dy: number, more?: PointerEventInit) => {
  const s = planToScreen(fit, from);
  point('pointerdown', el, s.x, s.y, more);
  point('pointermove', el, s.x + dx / 2, s.y + dy / 2, more);
  point('pointermove', el, s.x + dx, s.y + dy, more);
  point('pointerup', el, s.x + dx, s.y + dy, more);
};

describe('by dragging', () => {
  it('moves a wall in one undo step, and a device', () => {
    const moved = vi.fn<(id: string, p: PlanPoint) => void>();
    mount({ markers: [lamp], onMarkerMove: moved });
    drag(surface(), { x: 6000, y: 0 }, 0, 1000 * fit.scale);
    expect(now.walls[0]?.a.y).toBe(-1000);
    press('Undo');
    expect(now.walls[0]?.a.y).toBe(0);
    // a device moves only once it is selected
    drag(button('Lamp, on'), lamp, 500 * fit.scale, 0);
    expect(moved).not.toHaveBeenCalled();
    act(() => button('Lamp, on').click());
    drag(button('Lamp, on'), lamp, 500 * fit.scale, 0);
    expect(moved).toHaveBeenCalledExactlyOnceWith('lamp', { x: 2500, y: 1000 });
  });

  it('lets one finger scroll until something is selected', () => {
    mount();
    drag(surface(), { x: 6000, y: 0 }, 0, 60, { pointerType: 'touch' });
    expect(now.walls[0]?.a.y).toBe(0);
    tap({ x: 6000, y: 0 });
    drag(surface(), { x: 6000, y: 0 }, 0, 1000 * fit.scale, { pointerType: 'touch' });
    expect(now.walls[0]?.a.y).toBe(-1000);
  });

  it('pans with the mouse on empty space, zooms with the wheel and a pinch', () => {
    mount({ markers: [lamp] });
    const left = () => Number.parseFloat(button('Lamp, on').style.left);
    const start = left();
    drag(surface(), { x: -1500, y: 2000 }, 40, 0);
    expect(left()).toBeCloseTo(start + 40);
    press('Fit');
    act(() => {
      surface().parentElement?.dispatchEvent(
        new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -200 }),
      );
      surface().dispatchEvent(
        new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -200 }),
      );
    });
    expect(left()).not.toBeCloseTo(start);
    press('Fit');
    const two = { pointerType: 'touch' };
    point('pointerdown', surface(), 200, 240, two);
    point('pointerdown', surface(), 440, 240, { ...two, pointerId: 2 });
    point('pointermove', surface(), 100, 240, two);
    point('pointermove', surface(), 540, 240, { ...two, pointerId: 2 });
    expect(Math.abs(left() - 320)).toBeGreaterThan(Math.abs(start - 320));
    expect(now.walls[0]?.a).toEqual({ x: 0, y: 0 });
  });
});

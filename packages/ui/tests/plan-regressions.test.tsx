// @vitest-environment jsdom
/* Faults found in review, each driven the way it happened: drags that must not press or move
   anything, one finger scrolling, undo against changes from elsewhere, slow parents. */
import { act, type ReactNode, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fitTransform, floorBounds, planToScreen } from '../src/plan/geometry';
import { PlanEditor, type PlanEditorProps } from '../src/plan/PlanEditor';
import { PlanMarkers } from '../src/plan/PlanMarkers';
import { PlanView } from '../src/plan/PlanView';
import type { PlanFloor, PlanMarker, PlanPoint } from '../src/plan/types';
import { twoRooms } from './plan-fixture';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('main');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = (node: ReactNode) => act(() => root.render(node));

const lamp: PlanMarker = {
  id: 'lamp',
  floorId: 'level',
  x: 2000,
  y: 1000,
  z: 0,
  icon: 'home',
  label: 'Lamp',
};
const fit = fitTransform(floorBounds(twoRooms(), [lamp]), 640, 480);
const el = (selector: string) => host.querySelector(selector) as HTMLElement;
const button = (name: string) =>
  [...host.querySelectorAll('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent) === name,
  ) as HTMLButtonElement;
const chip = () => el('[data-marker="lamp"]');
const surface = () => el('[data-surface]');
const press = (name: string) => act(() => button(name).click());
const pointer = (
  target: Element,
  type: string,
  x: number,
  y: number,
  more: PointerEventInit = {},
) =>
  act(() => {
    const init = { bubbles: true, cancelable: true, detail: 1, button: 0, buttons: 1 };
    const all = { ...init, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y, ...more };
    target.dispatchEvent(
      type === 'click' ? new MouseEvent(type, all) : new PointerEvent(type, all),
    );
  });
const touch = (pointerId = 5): PointerEventInit => ({ pointerType: 'touch', pointerId });
const choose = (index: number, value: string) =>
  act(() => {
    const select = host.querySelectorAll('select')[index] as HTMLSelectElement;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
const tap = (p: PlanPoint) => {
  const s = planToScreen(fit, p);
  for (const type of ['pointerdown', 'pointerup', 'click']) pointer(surface(), type, s.x, s.y);
};
const key = (target: Element, k: string, more: KeyboardEventInit = {}) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...more }));
  });

let now: PlanFloor;
let outside: (change: (f: PlanFloor) => PlanFloor) => void;
type Extra = Partial<Omit<PlanEditorProps, 'floor' | 'onChange'>> & {
  onChange?: (f: PlanFloor) => void;
};
function Held({ onChange, ...props }: Extra) {
  const [floor, setFloor] = useState(twoRooms);
  useEffect(() => {
    now = floor;
    outside = setFloor;
  }, [floor]);
  return (
    <PlanEditor
      label="Edit"
      areaChoices={[]}
      {...props}
      floor={floor}
      onChange={(next) => {
        onChange?.(next);
        setFloor(next);
      }}
    />
  );
}

describe('a drag never presses a marker', () => {
  it('when the view is panned by the mouse from on top of one', () => {
    const onPress = vi.fn<(id: string) => void>();
    render(
      <PlanView
        label="L"
        floorId="level"
        model={{ floors: [twoRooms()], markers: [lamp] }}
        onMarkerPress={onPress}
      />,
    );
    pointer(chip(), 'pointerdown', 100, 100);
    pointer(chip(), 'pointermove', 160, 130);
    pointer(chip(), 'pointerup', 160, 130);
    pointer(chip(), 'click', 160, 130);
    expect(button('Move view left')).toBeDefined();
    expect(onPress).not.toHaveBeenCalled();
    // a still press does press, and so does the keyboard
    pointer(chip(), 'pointerdown', 100, 100);
    pointer(chip(), 'pointerup', 101, 100);
    pointer(chip(), 'click', 101, 100);
    act(() => chip().click());
    expect(onPress).toHaveBeenCalledTimes(2);
  });

  it('on the marker layer alone, however the owner moves it, or with a second finger', () => {
    const onPress = vi.fn<(id: string) => void>();
    render(
      <PlanMarkers
        label="L"
        markers={[lamp]}
        project={() => ({ x: 5, y: 5 })}
        onMarkerPress={onPress}
      />,
    );
    // out and back again, seen only on the window
    pointer(chip(), 'pointerdown', 10, 10, touch());
    pointer(document.body, 'pointermove', 90, 10, touch());
    pointer(chip(), 'pointerup', 10, 10, touch());
    pointer(chip(), 'click', 10, 10);
    pointer(chip(), 'pointerdown', 10, 10, touch());
    pointer(document.body, 'pointerdown', 200, 200, touch(6));
    pointer(chip(), 'pointerup', 10, 10, touch());
    pointer(chip(), 'click', 10, 10);
    expect(onPress).not.toHaveBeenCalled();
  });
});

describe('touch', () => {
  const swipe = (target: Element) => {
    pointer(target, 'pointerdown', 200, 300, touch());
    pointer(target, 'pointermove', 200, 200, touch());
    pointer(target, 'pointerup', 200, 200, touch());
  };
  /* what the browser asks before scrolling: false means the page was held still */
  const scrolls = () => {
    const e = new Event('touchmove', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'touches', { value: [{}] });
    return surface().dispatchEvent(e);
  };

  it('a swipe over a device that is not selected scrolls and moves nothing', () => {
    const moved = vi.fn<(id: string, p: PlanPoint) => void>();
    render(<Held markers={[lamp]} onMarkerMove={moved} />);
    expect(chip().className).not.toContain('touch-none');
    swipe(chip());
    expect(moved).not.toHaveBeenCalled();
    act(() => chip().click());
    // important, or the kit's unlayered rule for buttons wins (seen in Chromium)
    expect(chip().className).toContain('touch-none!');
    swipe(chip());
    expect(moved).toHaveBeenCalledOnce();
    // the click swallowed after that drag does not swallow the next key press
    choose(0, '');
    act(() => chip().click());
    expect(chip().getAttribute('aria-current')).toBe('true');
  });

  it('only the selected item holds the page still', () => {
    render(<Held />);
    tap({ x: 2000, y: 2000 });
    expect(surface().className).not.toContain('touch-none');
    const s = planToScreen(fit, { x: 6000, y: 2000 });
    pointer(surface(), 'pointerdown', s.x, s.y, touch());
    expect(scrolls()).toBe(true);
    pointer(surface(), 'pointercancel', s.x, s.y, touch());
    const r = planToScreen(fit, { x: 2000, y: 2000 });
    pointer(surface(), 'pointerdown', r.x, r.y, touch());
    expect(scrolls()).toBe(false);
    pointer(surface(), 'pointerup', r.x, r.y, touch());
    expect(scrolls()).toBe(true);
  });

  it('a second finger ends a device drag and moves nothing', () => {
    const moved = vi.fn<(id: string, p: PlanPoint) => void>();
    render(<Held markers={[lamp]} onMarkerMove={moved} />);
    act(() => chip().click());
    pointer(chip(), 'pointerdown', 200, 300, touch());
    pointer(surface(), 'pointerdown', 500, 100, touch(6));
    pointer(surface(), 'pointermove', 510, 100, touch(6));
    pointer(surface(), 'pointerup', 510, 100, touch(6));
    pointer(chip(), 'pointermove', 260, 300, touch());
    pointer(chip(), 'pointerup', 260, 300, touch());
    expect(moved).not.toHaveBeenCalled();
  });

  it('a mouse that leaves the surface is not left behind as a finger', () => {
    render(<Held markers={[lamp]} />);
    pointer(surface(), 'pointerdown', 5, 5);
    pointer(surface(), 'pointerout', 700, 5, { relatedTarget: document.body });
    const left = () => chip().style.left;
    const start = left();
    pointer(surface(), 'pointerdown', 5, 400);
    pointer(surface(), 'pointermove', 45, 400);
    pointer(surface(), 'pointerup', 45, 400);
    expect(Number.parseFloat(left())).toBeCloseTo(Number.parseFloat(start) + 40);
  });
});

describe('undo', () => {
  it('is not filled by edits that change nothing, and keeps redo', () => {
    const changed = vi.fn<(f: PlanFloor) => void>();
    render(<Held onChange={changed} />);
    choose(0, 'opening:door-1');
    press('Move up');
    press('Move left');
    press('Move left');
    expect(changed).toHaveBeenCalledOnce();
    press('Undo');
    expect(button('Undo').disabled).toBe(true);
    choose(0, 'opening:door-1');
    press('Move left');
    expect(button('Redo').disabled).toBe(false);
  });

  it('takes back a device move, the last thing done', () => {
    const moves: PlanPoint[] = [];
    render(<Held markers={[lamp]} onMarkerMove={(_id, p) => moves.push(p)} />);
    choose(0, 'area:left');
    press('Move up');
    choose(0, 'marker:lamp');
    press('Move right');
    press('Move right');
    // two quick nudges both count, though the parent has not moved the marker yet
    expect(moves.map((p) => p.x)).toEqual([2050, 2100]);
    key(surface(), 'z', { ctrlKey: true });
    expect(moves.at(-1)).toEqual({ x: 2050, y: 1000 });
    expect(now.areas[0]?.outline[0]?.y).toBe(50);
    key(surface(), 'z', { ctrlKey: true, shiftKey: true });
    expect(moves.at(-1)).toEqual({ x: 2100, y: 1000 });
  });

  it('keeps what came in from elsewhere', () => {
    render(<Held />);
    choose(0, 'area:left');
    press('Move up');
    act(() =>
      outside((f) => ({
        ...f,
        areas: f.areas.map((a) => (a.id === 'right' ? { ...a, label: 'From elsewhere' } : a)),
      })),
    );
    press('Undo');
    expect(now.areas.map((a) => [a.label, a.outline[0]?.y])).toEqual([
      ['Study', 0],
      ['From elsewhere', 0],
    ]);
  });
});

describe('a parent that is slow', () => {
  it('gets both of two quick nudges', () => {
    const changed = vi.fn<(f: PlanFloor) => void>();
    render(<PlanEditor label="E" floor={twoRooms()} areaChoices={[]} onChange={changed} />);
    choose(0, 'area:left');
    press('Move up');
    press('Move up');
    expect(changed.mock.lastCall?.[0].areas[0]?.outline[0]?.y).toBe(100);
  });

  const slowRoom = () => {
    type Made = { id: string; label: string };
    let resolve!: (made: Made) => void;
    let reject!: (why: Error) => void;
    const promise = new Promise<Made>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    return { room: { resolve, reject }, onNewArea: () => promise };
  };

  it('gets a new room through the onChange it has by then', async () => {
    const { room, onNewArea } = slowRoom();
    let doc!: { note: string; floor: PlanFloor };
    let bump!: () => void;
    function Doc() {
      const [value, set] = useState(() => ({ note: 'old', floor: twoRooms() }));
      useEffect(() => {
        doc = value;
        bump = () => set((d) => ({ ...d, note: 'new' }));
      }, [value]);
      return (
        <PlanEditor
          label="E"
          floor={value.floor}
          areaChoices={[]}
          onNewArea={onNewArea}
          onChange={(floor) => set({ ...value, floor })}
        />
      );
    }
    render(<Doc />);
    choose(0, 'area:left');
    choose(1, '__new');
    act(() => bump());
    await act(async () => room.resolve({ id: 'x', label: 'X' }));
    expect([doc.note, doc.floor.areas[0]?.link]).toEqual(['new', 'x']);
  });

  it('says when the room cannot be made, and ignores an area deleted meanwhile', async () => {
    const first = slowRoom();
    const changed = vi.fn<(f: PlanFloor) => void>();
    render(<Held onNewArea={first.onNewArea} onChange={changed} />);
    choose(0, 'area:left');
    choose(1, '__new');
    await act(async () => first.room.reject(new Error('no')));
    expect(host.textContent).toContain('The new room could not be made.');
    const second = slowRoom();
    render(<Held onNewArea={second.onNewArea} onChange={changed} />);
    choose(1, '__new');
    press('Delete room');
    expect(host.textContent).toContain('Study deleted.');
    await act(async () => second.room.resolve({ id: 'x', label: 'X' }));
    expect(changed).toHaveBeenCalledOnce();
  });
});

describe('the form and the keys', () => {
  const type = (label: string, value: string) => {
    const found = [...host.querySelectorAll('label')].find((l) => l.textContent === label);
    const input = document.getElementById(found?.htmlFor ?? '') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    key(input, 'Enter');
  };

  it('refuses a number that would break the plan, and says why', () => {
    const changed = vi.fn<(f: PlanFloor) => void>();
    render(<Held onChange={changed} />);
    choose(0, 'wall:south');
    type('End x (mm)', '0');
    expect(host.textContent).toContain('A wall must be at least 100 mm long.');
    type('Height (mm)', '-200');
    expect(host.textContent).toContain('Height must be 300 to 2400 mm');
    expect(changed).not.toHaveBeenCalled();
    choose(0, 'opening:door-1');
    type('Width (mm)', '10');
    expect(now.openings[0]?.width).toBe(300);
    expect(host.textContent).toContain('Set to 300 mm, the nearest that fits the wall.');
  });

  it('a held Enter adds one door, and deleted ids stay deleted', () => {
    render(<Held />);
    act(() =>
      [...host.querySelectorAll<HTMLElement>('[role="radio"]')]
        .find((r) => r.textContent === 'Door')
        ?.click(),
    );
    for (let i = 0; i < 20; i++) key(surface(), 'ArrowDown');
    key(surface(), 'Enter');
    for (let i = 0; i < 5; i++) key(surface(), 'Enter', { repeat: true });
    expect(now.openings).toHaveLength(2);
    const id = now.openings[1]?.id;
    choose(0, `opening:${id}`);
    press('Delete opening');
    expect(host.textContent).toContain('Door 2 deleted.');
    act(() =>
      [...host.querySelectorAll<HTMLElement>('[role="radio"]')]
        .find((r) => r.textContent === 'Door')
        ?.click(),
    );
    key(surface(), 'Enter');
    expect(now.openings[1]?.id).not.toBe(id);
  });

  it('describes the drawing surface with the hint', () => {
    render(<Held />);
    const hint = document.getElementById(surface().getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toContain('Arrow keys move it');
  });
});

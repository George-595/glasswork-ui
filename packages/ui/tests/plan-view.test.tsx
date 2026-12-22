// @vitest-environment jsdom
import axe from 'axe-core';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlanMarkers } from '../src/plan/PlanMarkers';
import { PlanView } from '../src/plan/PlanView';
import type { PlanFloor, PlanMarker } from '../src/plan/types';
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
const buttons = () => [...host.querySelectorAll<HTMLButtonElement>('button[data-marker]')];
const click = (el: Element) => act(() => (el as HTMLElement).click());

const marker = (m: Partial<PlanMarker> & { id: string; label: string }): PlanMarker => ({
  floorId: 'level',
  x: 0,
  y: 0,
  z: 1000,
  icon: 'home',
  ...m,
});

const project = (m: PlanMarker) => (m.x < 0 ? null : { x: m.x, y: 50 });

describe('PlanMarkers', () => {
  const markers = [
    marker({ id: 'b', label: 'Lamp', area: 'Study', state: 'on', on: true, x: 100 }),
    marker({ id: 'c', label: 'Sensor', area: 'Atrium', suggested: true, x: 200 }),
    marker({ id: 'a', label: 'Lamp', area: 'Atrium', state: 'off', approximate: true, x: 300 }),
    marker({ id: 'h', label: 'Hidden', x: -1 }),
  ];

  it('orders by area then label, names each with its state, and hides what has no place', () => {
    render(<PlanMarkers label="Devices" markers={markers} project={project} />);
    expect(host.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Devices');
    expect(buttons().map((b) => b.getAttribute('aria-label'))).toEqual([
      'Lamp, off, approximate',
      'Sensor, suggested',
      'Lamp, on',
    ]);
    expect(buttons().map((b) => b.style.left)).toEqual(['300px', '200px', '100px']);
  });

  it('presses, marks the selected one, and takes more button props', () => {
    const onPress = vi.fn<(id: string) => void>();
    const onKey = vi.fn<(id: string) => void>();
    render(
      <PlanMarkers
        label="Devices"
        markers={markers}
        project={project}
        onMarkerPress={onPress}
        selectedMarkerId="b"
        buttonProps={(m) => ({ onKeyDown: () => onKey(m.id) })}
      />,
    );
    const [first, , last] = buttons();
    click(first as Element);
    expect(onPress).toHaveBeenCalledWith('a');
    expect(last?.getAttribute('aria-current')).toBe('true');
    act(() => {
      first?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(onKey).toHaveBeenCalledWith('a');
  });

  it('spreads markers that would sit on each other', () => {
    render(
      <PlanMarkers label="D" markers={markers.slice(0, 2)} project={() => ({ x: 9, y: 9 })} />,
    );
    const [a, b] = buttons();
    expect(a?.style.left).not.toBe(b?.style.left);
  });
});

const floor = (): PlanFloor => ({
  ...twoRooms(),
  approximate: true,
  areas: [
    ...twoRooms().areas,
    {
      id: 'yard',
      label: 'Yard',
      kind: 'outdoor',
      note: 'Gravel',
      outline: [
        { x: 8000, y: 0 },
        { x: 10_000, y: 0 },
        { x: 10_000, y: 2000 },
      ],
    },
    {
      id: 'up',
      label: '',
      kind: 'stairs',
      outline: [
        { x: 0, y: 0 },
        { x: 900, y: 0 },
        { x: 900, y: 2000 },
      ],
    },
  ],
});
const lamp = marker({
  id: 'lamp',
  label: 'Lamp',
  state: 'on',
  x: 2000,
  y: 1000,
  heading: 90,
  cone: { fov: 90, range: 1500 },
});
const model = () => ({
  floors: [floor()],
  markers: [lamp, marker({ id: 'far', label: 'Elsewhere', floorId: 'other' })],
});
const surface = () => host.querySelector('[data-surface]') as HTMLElement;
const key = (k: string, more: KeyboardEventInit = {}, target: Element = surface()) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...more }));
  });

describe('PlanView', () => {
  it('draws one floor, lists it in words and says the sizes are approximate', () => {
    render(<PlanView label="Level" floorId="level" model={model()} />);
    expect(buttons().map((b) => b.getAttribute('aria-label'))).toEqual(['Lamp, on']);
    const svg = host.querySelector('svg.ui-plan-drawing');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.querySelectorAll('[data-area]')).toHaveLength(4);
    expect(svg?.querySelectorAll('[data-opening]')).toHaveLength(1);
    expect(svg?.querySelector('[data-cone="lamp"]')).not.toBeNull();
    expect([...host.querySelectorAll('ul li')].map((li) => li.textContent)).toEqual([
      'Study',
      'Studio',
      'Yard, outdoor, Gravel',
      'Stairs, stairs',
    ]);
    expect(host.textContent).toContain('Sizes are approximate');
    expect(host.querySelector('[data-label="up"]')?.textContent).toBe('Stairs');
  });

  it('draws a ghost floor and traces faintly', () => {
    render(
      <PlanView
        label="Level"
        floorId="level"
        model={model()}
        ghost={twoRooms()}
        traces={[
          [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
        ]}
      />,
    );
    expect(host.querySelectorAll('[data-ghost] path')).toHaveLength(5);
    expect(host.querySelectorAll('[data-traces] path')).toHaveLength(1);
  });

  it('zooms and pans by buttons, and fits again', () => {
    render(<PlanView label="Level" floorId="level" model={model()} />);
    const at = () => buttons()[0]?.style.left;
    const start = at();
    const named = (name: string) =>
      [...host.querySelectorAll('button')].find(
        (b) => (b.getAttribute('aria-label') ?? b.textContent) === name,
      ) as HTMLButtonElement;
    expect(named('Move view left')).toBeUndefined();
    click(named('Zoom in'));
    expect(at()).not.toBe(start);
    const zoomed = at();
    click(named('Move view left'));
    expect(at()).not.toBe(zoomed);
    click(named('Fit'));
    expect(at()).toBe(start);
  });

  it('picks a place with the arrow keys and Enter, or by a tap; Escape cancels', () => {
    const onPick = vi.fn<(p: { x: number; y: number }) => void>();
    const onCancel = vi.fn<() => void>();
    render(
      <PlanView
        label="Level"
        floorId="level"
        model={model()}
        pick={{ prompt: 'Place the lamp', onPick, onCancel }}
      />,
    );
    expect(document.activeElement).toBe(surface());
    expect(surface().getAttribute('aria-label')).toBe('Place the lamp');
    key('ArrowRight');
    key('ArrowUp', { shiftKey: true });
    key('Enter');
    // the middle of the floor and the yard is (5000, 2000)
    expect(onPick).toHaveBeenLastCalledWith({ x: 5100, y: 2010 });
    act(() => {
      surface().dispatchEvent(
        new MouseEvent('click', { bubbles: true, detail: 1, clientX: 320, clientY: 240 }),
      );
    });
    expect(onPick).toHaveBeenLastCalledWith({ x: 5000, y: 2000 });
    key('Escape');
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('renders on a server without a window', () => {
    vi.stubGlobal('window', undefined);
    try {
      const html = renderToString(<PlanView label="Level" floorId="level" model={model()} />);
      expect(html).toContain('aria-label="Lamp, on"');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('gives every button 48 px under a coarse pointer', () => {
    render(<PlanView label="Level" floorId="level" model={model()} />);
    const small = [...host.querySelectorAll('button')].filter(
      (b) => !/pointer-coarse:(size-12|min-h-12)/.test(b.className),
    );
    expect(small).toEqual([]);
  });

  for (const skin of ['enterprise', 'glass'])
    for (const theme of ['light', 'dark'])
      it(`passes axe, ${skin} ${theme}`, async () => {
        document.documentElement.setAttribute('data-skin', skin);
        document.documentElement.setAttribute('data-theme', theme);
        render(<PlanView label="Level" floorId="level" model={model()} />);
        const result = await axe.run(host, { rules: { 'color-contrast': { enabled: false } } });
        expect(result.violations).toEqual([]);
        document.documentElement.removeAttribute('data-skin');
        document.documentElement.removeAttribute('data-theme');
      });
});

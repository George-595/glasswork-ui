// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlanMarkers } from '../src/plan/PlanMarkers';
import type { PlanMarker } from '../src/plan/types';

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

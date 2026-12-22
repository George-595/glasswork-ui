// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { coneArc } from '../src/plan/cone';
import { PlanEditor } from '../src/plan/PlanEditor';
import { PlanMarkers } from '../src/plan/PlanMarkers';
import { PlanView } from '../src/plan/PlanView';
import { parkOutside } from '../src/plan/park';
import { drawableModel } from '../src/plan/scene/finite';
import type { PlanMarker, PlanModel } from '../src/plan/types';

const marker = (id: string, over: Partial<PlanMarker> = {}): PlanMarker => ({
  id,
  floorId: 'level',
  x: 0,
  y: 0,
  z: 1000,
  label: id,
  icon: 'lightbulb',
  ...over,
});

function mounted(node: React.ReactNode, check: (host: HTMLElement) => void) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('main');
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() => root.render(node));
    check(host);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
}

const button = (host: HTMLElement, id: string) =>
  host.querySelector<HTMLButtonElement>(`button[data-marker="${id}"]`) as HTMLButtonElement;

describe('a marker out of view', () => {
  it('waits inside the box, wherever it is, or is not on screen at all', () => {
    expect(parkOutside({ x: 40, y: 50 }, 200, 100)).toEqual({ x: 40, y: 50 });
    expect(parkOutside({ x: -900, y: 500 }, 200, 100)).toEqual({ x: 16, y: 84, outside: true });
    expect(parkOutside(null, 200, 100)).toEqual({ x: 100, y: 84, outside: true });
  });

  it('pushes no other marker around', () => {
    const at = { seen: { x: 16, y: 16 }, parked: { x: 16, y: 16, outside: true } };
    mounted(
      <PlanMarkers
        label="Things"
        markers={[marker('seen'), marker('parked')]}
        project={(m) => at[m.id as keyof typeof at]}
      />,
      (host) => {
        expect(button(host, 'seen').style.left).toBe('16px');
        expect(button(host, 'seen').style.top).toBe('16px');
        expect(button(host, 'parked').className.split(' ')).toContain('pointer-events-none');
        expect(button(host, 'seen').className.split(' ')).toContain('pointer-events-auto');
      },
    );
  });

  it('is parked in the 2D plan too, so focusing it cannot scroll the page', () => {
    const model: PlanModel = {
      floors: [
        {
          id: 'level',
          label: 'Level',
          elevation: 0,
          height: 2600,
          walls: [],
          openings: [],
          areas: [],
        },
      ],
      markers: [marker('a'), marker('b', { x: 4000, y: 3000 })],
    };
    mounted(<PlanView model={model} floorId="level" label="Flat" />, (host) => {
      const zoom = host.querySelector<HTMLButtonElement>('button[aria-label*="oom in"]');
      for (let i = 0; i < 8; i++) act(() => zoom?.click());
      for (const id of ['a', 'b']) {
        const left = Number.parseFloat(button(host, id).style.left);
        expect(left).toBeGreaterThanOrEqual(16);
        expect(left).toBeLessThanOrEqual(640 - 16);
        expect(button(host, id).className.split(' ')).toContain('opacity-0');
      }
    });
  });

  it('is parked in the editor too, and comes into view when focused', () => {
    const floor = {
      id: 'level',
      label: 'Level',
      elevation: 0,
      height: 2600,
      walls: [],
      openings: [],
      areas: [],
    };
    mounted(
      <PlanEditor
        label="Edit"
        floor={floor}
        areaChoices={[]}
        onChange={() => {}}
        markers={[marker('a'), marker('b', { x: 4000, y: 3000 })]}
      />,
      (host) => {
        const zoom = host.querySelector<HTMLButtonElement>('button[aria-label*="oom in"]');
        for (let i = 0; i < 8; i++) act(() => zoom?.click());
        for (const id of ['a', 'b']) {
          expect(button(host, id).className.split(' ')).toContain('opacity-0');
          act(() => button(host, id).focus());
          expect(button(host, id).className.split(' ')).not.toContain('opacity-0');
        }
      },
    );
  });
});

describe('a view cone with impossible numbers', () => {
  const camera = marker('c', { heading: 0, cone: { fov: 90, range: 1000 } });

  it('has a bounded arc, or none', () => {
    expect(coneArc(camera)).toHaveLength(10);
    expect(coneArc({ ...camera, cone: { fov: 1e12, range: 1 } })).toHaveLength(37);
    for (const bad of [Number.POSITIVE_INFINITY, Number.NaN]) {
      expect(coneArc({ ...camera, cone: { fov: bad, range: 1 } })).toBeNull();
      expect(coneArc({ ...camera, cone: { fov: 90, range: bad } })).toBeNull();
      expect(coneArc({ ...camera, heading: bad })).toBeNull();
    }
  });

  it('is taken off the 3D model, and its marker kept', () => {
    const cone = { fov: Number.POSITIVE_INFINITY, range: 1 };
    const [kept] = drawableModel({ floors: [], markers: [{ ...camera, cone }] }).markers;
    expect(kept).toEqual(marker('c'));
  });
});

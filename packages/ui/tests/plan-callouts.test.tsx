// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CALLOUT_GAP, placeCallouts } from '../src/plan/callouts';
import { PlanCallouts } from '../src/plan/PlanCallouts';
import { PlanView } from '../src/plan/PlanView';
import type { MarkerSpot } from '../src/plan/park';
import type { PlanCallout, PlanMarker } from '../src/plan/types';
import { twoRooms } from './plan-fixture';

const card = (x: number, y: number) => ({ at: { x, y }, width: 100, height: 60 });

describe('where callouts go', () => {
  it('puts one above its marker', () => {
    expect(placeCallouts([card(200, 200)], 400, 400)).toEqual([
      { x: 150, y: 200 - CALLOUT_GAP - 60 },
    ]);
  });

  it('keeps it in the box', () => {
    const [left, right] = placeCallouts([card(0, 10), card(400, 390)], 400, 400);
    expect(left).toEqual({ x: 0, y: 0 });
    expect(right).toEqual({ x: 300, y: 390 - CALLOUT_GAP - 60 });
  });

  it('moves the later of two that overlap below its marker, then hides it', () => {
    const [first, second, third] = placeCallouts(
      [card(200, 200), card(210, 200), card(205, 200)],
      400,
      400,
    );
    expect(first?.y).toBe(200 - CALLOUT_GAP - 60);
    expect(second?.y).toBe(200 + CALLOUT_GAP);
    expect(third).toBeNull();
  });

  it('shows none for a marker out of view', () => {
    expect(placeCallouts([{ at: null, width: 100, height: 60 }], 400, 400)).toEqual([null]);
  });
});

describe('the callout layer', () => {
  let host: HTMLElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(480);
    host = document.createElement('main');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const marker = (id: string, x: number, y: number): PlanMarker => ({
    id,
    floorId: 'level',
    x,
    y,
    z: 0,
    label: id,
    icon: 'home',
  });
  const callout = (id: string): PlanCallout => ({
    markerId: id,
    content: <p>About {id}</p>,
    width: 80,
    height: 40,
  });
  const cardOf = (id: string) => host.querySelector<HTMLElement>(`[data-callout="${id}"]`);

  const show = (ids: string[], project: (m: PlanMarker) => MarkerSpot | null) =>
    act(() =>
      root.render(
        <PlanCallouts
          callouts={ids.map(callout)}
          markers={ids.map((id, i) => marker(id, 40 + i * 90, 300))}
          project={project}
        />,
      ),
    );

  it('follows its marker, and hides without unmounting when it cannot be shown', () => {
    show(['a'], (m) => ({ x: m.x, y: m.y }));
    const node = cardOf('a') as HTMLElement;
    expect(node.style.visibility).toBe('visible');
    expect(node.style.transform).toBe('translate(0px, 232px)');
    show(['a'], () => ({ x: 300, y: 300 }));
    expect(node.style.transform).toBe('translate(260px, 232px)');
    for (const gone of [null, { x: 16, y: 16, outside: true }]) {
      show(['a'], () => gone);
      expect(cardOf('a')).toBe(node);
      expect(node.style.visibility).toBe('hidden');
      expect(node.textContent).toBe('About a');
    }
  });

  it('draws six at most, in the order given', () => {
    show(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], (m) => ({ x: m.x, y: m.y }));
    expect(
      [...host.querySelectorAll<HTMLElement>('[data-callout]')].map((n) => n.dataset.callout),
    ).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('lies over the plan and not in its box, so a press on it never pans; axe passes', async () => {
    const floor = twoRooms();
    const lamp = marker('lamp', 2000, 2000);
    act(() =>
      root.render(
        <PlanView
          model={{ floors: [floor], markers: [lamp] }}
          floorId="level"
          label="Plan"
          callouts={[callout('lamp')]}
        />,
      ),
    );
    const node = cardOf('lamp') as HTMLElement;
    expect(node.style.visibility).toBe('visible');
    const panned = host.querySelector('[data-surface]')?.parentElement as HTMLElement;
    expect(panned.contains(node)).toBe(false);
    const found = await axe.run(host, { rules: { 'color-contrast': { enabled: false } } });
    expect(found.violations).toEqual([]);
  });
});

// @vitest-environment jsdom
import axe from 'axe-core';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  areaOfMarker,
  type ClusterItem,
  type ClusterSizes,
  clusterMarkers,
  screenArea,
} from '../src/plan/cluster';
import { fitTransform, planToScreen, pointInPolygon } from '../src/plan/geometry';
import { PlanMarkers } from '../src/plan/PlanMarkers';
import type { PlanArea, PlanMarker, PlanPoint, PlanTone } from '../src/plan/types';

const room = (id: string, x0: number, y0: number, x1: number, y1: number): PlanArea => ({
  id,
  label: id,
  outline: [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ],
});

/* six rooms in a 12 by 9 m building */
const rooms = [0, 1, 2].flatMap((col) =>
  [0, 1].map((row) =>
    room(`r${col}${row}`, col * 4000, row * 4500, col * 4000 + 4000, row * 4500 + 4500),
  ),
);

/** A small repeatable generator: the same crowd every run. */
function random(seed: number) {
  let n = seed;
  return () => {
    n = (n * 48_271) % 2_147_483_647;
    return n / 2_147_483_647;
  };
}

function crowd(count: number, seed = 7): PlanMarker[] {
  const next = random(seed);
  return Array.from({ length: count }, (_, i) => {
    const area = rooms[i % rooms.length] as PlanArea;
    const [low, , high] = area.outline as [PlanPoint, PlanPoint, PlanPoint];
    // some in the corners and along the walls, some on top of one another
    const spread = i % 5 === 0 ? 0.02 : 1;
    return {
      id: `m${String(i).padStart(3, '0')}`,
      floorId: 'level',
      x: low.x + 100 + next() * spread * (high.x - low.x - 200),
      y: low.y + 100 + next() * spread * (high.y - low.y - 200),
      z: 1000,
      label: `Device ${i}`,
      icon: 'lightbulb',
      areaId: area.id,
      tone: i % 17 === 0 ? 'danger' : i % 7 === 0 ? 'warning' : undefined,
    };
  });
}

function onScreen(markers: readonly PlanMarker[], width: number) {
  const t = fitTransform(
    { minX: 0, minY: 0, maxX: 12_000, maxY: 9000 },
    width,
    Math.min(width * 0.75, 720),
  );
  const toScreen = (p: PlanPoint) => planToScreen(t, p);
  return markers.map((m): ClusterItem => {
    const area = screenArea(m, rooms, toScreen);
    return {
      id: m.id,
      at: toScreen(m),
      area: area?.id ?? '',
      outline: area?.outline ?? null,
      solo: m.tone === 'danger',
    };
  });
}

const distance = (a: PlanPoint, b: PlanPoint) => Math.hypot(a.x - b.x, a.y - b.y);

function check(items: readonly ClusterItem[], sizes: ClusterSizes) {
  const { buttons } = clusterMarkers(items, sizes);
  const item = new Map(items.map((i) => [i.id, i]));
  // everything is reachable, once
  expect(buttons.flatMap((b) => b.ids).toSorted()).toEqual([...item.keys()].toSorted());
  for (const button of buttons)
    for (const id of button.ids) {
      const m = item.get(id) as ClusterItem;
      expect(distance(button.at, m.at)).toBeLessThanOrEqual(sizes.reach + 0.1);
      expect(pointInPolygon(button.at, m.outline as PlanPoint[])).toBe(true);
      // the urgent stand alone
      expect(m.solo ? button.ids : [id]).toEqual([id]);
    }
  const worst = Math.min(
    ...buttons.flatMap((a, i) => buttons.slice(i + 1).map((b) => distance(a.at, b.at))),
  );
  expect(worst).toBeGreaterThanOrEqual(sizes.size - 4 - 0.05);
  return buttons;
}

const phone: ClusterSizes = { size: 48, reach: 48 };
const desktop: ClusterSizes = { size: 32, reach: 40 };

describe('forty markers over six rooms', () => {
  it.each([
    ['a phone', 390, phone],
    ['a narrow window with a mouse', 390, desktop],
    ['a desktop', 1280, desktop],
    ['a large touch screen', 1280, phone],
  ] as const)('keeps every button in its room and clear of the others on %s', (_n, w, sizes) => {
    for (const seed of [7, 11, 29])
      expect(check(onScreen(crowd(40, seed), w), sizes).length).toBeGreaterThan(0);
  });

  it('counts on a small plan and dissolves as it grows', () => {
    const counts = (width: number) =>
      clusterMarkers(onScreen(crowd(40), width), desktop).buttons.filter((b) => b.ids.length > 1)
        .length;
    expect(counts(390)).toBeGreaterThan(0);
    expect(counts(6000)).toBe(0);
  });

  it('gives the same answer whatever order they arrive in, and again when told its last', () => {
    const items = onScreen(crowd(40), 800);
    const first = clusterMarkers(items, desktop);
    const shuffled = clusterMarkers(items.toReversed(), desktop);
    expect(shuffled.buttons).toEqual(first.buttons);
    expect(clusterMarkers(items, desktop, first.seeds).seeds).toEqual(first.seeds);
  });

  it('lays out two hundred in under 150 ms', () => {
    const items = onScreen(crowd(200), 1280);
    const start = performance.now();
    for (let i = 0; i < 5; i++) clusterMarkers(items, desktop);
    expect((performance.now() - start) / 5).toBeLessThan(150);
  });
});

describe('a few markers', () => {
  const big = [
    { x: 0, y: 0 },
    { x: 400, y: 0 },
    { x: 400, y: 400 },
    { x: 0, y: 400 },
  ];
  const at = (id: string, x: number, y: number, over: Partial<ClusterItem> = {}): ClusterItem => ({
    id,
    at: { x, y },
    area: 'a',
    outline: big,
    ...over,
  });

  it.each([2, 3, 4])('nudges %i on one spot apart, each near where it is', (n) => {
    const items = Array.from({ length: n }, (_, i) => at(`m${i}`, 200, 200));
    const { buttons } = clusterMarkers(items, desktop);
    expect(buttons.map((b) => b.ids.length)).toEqual(Array.from({ length: n }, () => 1));
  });

  it('counts five, and two that their room cannot hold apart', () => {
    const five = Array.from({ length: 5 }, (_, i) => at(`m${i}`, 200, 200));
    expect(clusterMarkers(five, desktop).buttons).toEqual([
      { ids: ['m0', 'm1', 'm2', 'm3', 'm4'], at: { x: 200, y: 200 } },
    ]);
    const tiny = [
      { x: 190, y: 190 },
      { x: 210, y: 190 },
      { x: 210, y: 210 },
      { x: 190, y: 210 },
    ];
    const two = ['m0', 'm1'].map((id) => at(id, 200, 200, { outline: tiny }));
    expect(clusterMarkers(two, desktop).buttons).toHaveLength(1);
  });

  it('never chains: a row of near neighbours is not one crowd', () => {
    const row = Array.from({ length: 12 }, (_, i) => at(`m${i + 10}`, 20 + i * 25, 200));
    const { buttons } = clusterMarkers(row, desktop);
    expect(Math.max(...buttons.map((b) => b.ids.length))).toBeLessThanOrEqual(2);
  });

  it('pushes two across a wall apart, each into its own room', () => {
    const half = (x0: number, x1: number) => [
      { x: x0, y: 0 },
      { x: x1, y: 0 },
      { x: x1, y: 400 },
      { x: x0, y: 400 },
    ];
    const { buttons } = clusterMarkers(
      [
        at('left', 196, 200, { outline: half(0, 200) }),
        at('right', 204, 200, { area: 'b', outline: half(200, 400) }),
      ],
      desktop,
    );
    const [l, r] = buttons;
    expect(l?.at.x).toBeLessThan(200);
    expect(r?.at.x).toBeGreaterThan(200);
    expect(distance(l?.at as PlanPoint, r?.at as PlanPoint)).toBeGreaterThanOrEqual(28);
  });

  it('leaves the chosen one where it is', () => {
    const items = [at('a', 200, 200), at('b', 200, 200, { solo: true, fixed: true })];
    const { buttons } = clusterMarkers(items, desktop);
    expect(buttons.find((b) => b.ids[0] === 'b')?.at).toEqual({ x: 200, y: 200 });
  });

  it('finds a marker’s area by id, then by where it stands', () => {
    const marker = { ...(crowd(1)[0] as PlanMarker), x: 1000, y: 1000 };
    expect(areaOfMarker({ ...marker, areaId: 'r21' }, rooms)?.id).toBe('r21');
    expect(areaOfMarker({ ...marker, areaId: undefined }, rooms)?.id).toBe('r00');
    const stairs = room('stairs', 500, 500, 1500, 1500);
    expect(areaOfMarker({ ...marker, areaId: undefined }, [...rooms, stairs])?.id).toBe('stairs');
  });
});

describe('the count button', () => {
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

  const tones: (PlanTone | undefined)[] = [undefined, 'warning', undefined, undefined, undefined];
  const six: PlanMarker[] = [...tones, 'danger' as const].map((tone, i) => ({
    id: `d${i}`,
    floorId: 'level',
    x: 0,
    y: 0,
    z: 0,
    label: `Sensor ${i}`,
    state: 'closed',
    icon: 'home',
    tone,
  }));

  function Held({ onPress }: { onPress: (id: string) => void }) {
    const [chosen, setChosen] = useState<string | null>(null);
    return (
      <PlanMarkers
        label="Devices"
        markers={six}
        project={() => ({ x: 100, y: 100 })}
        selectedMarkerId={chosen}
        onMarkerPress={(id) => {
          setChosen(id);
          onPress(id);
        }}
      />
    );
  }

  it('is named, lists its members, and picking one does what its marker would', async () => {
    const pressed: string[] = [];
    act(() => root.render(<Held onPress={(id) => pressed.push(id)} />));
    // the urgent one is never counted
    expect(host.querySelector('[data-marker="d5"]')).not.toBeNull();
    const count = () => host.querySelector('button[data-count]') as HTMLButtonElement;
    expect(count().getAttribute('aria-label')).toBe('5 devices, 1 warning');
    expect(count().textContent).toBe('5');
    await act(async () => count().click());
    const members = [...host.querySelectorAll<HTMLButtonElement>('button[data-member]')];
    expect(members.map((b) => b.textContent)).toEqual(
      [0, 1, 2, 3, 4].map((i) => `Sensor ${i}, closed`),
    );
    expect(
      (await axe.run(host, { rules: { 'color-contrast': { enabled: false } } })).violations,
    ).toEqual([]);
    await act(async () => members[2]?.click());
    expect(pressed).toEqual(['d2']);
    expect(host.querySelector('button[data-member]')).toBeNull();
    // it now has its own button, and the focus
    expect(document.activeElement).toBe(host.querySelector('[data-marker="d2"]'));
  });
});

describe('a second look at the same plan', () => {
  it('draws it exactly as the first did', () => {
    for (const sizes of [phone, desktop])
      for (const width of [320, 390, 640, 1280])
        for (const seed of [7, 11, 29]) {
          const items = onScreen(crowd(40, seed), width);
          const first = clusterMarkers(items, sizes);
          expect(clusterMarkers(items, sizes, first.seeds)).toEqual(first);
          // and after a zoom, the look after that is the same again
          const zoomed = onScreen(crowd(40, seed), width * 1.1);
          const moved = clusterMarkers(zoomed, sizes, first.seeds);
          expect(clusterMarkers(zoomed, sizes, moved.seeds)).toEqual(moved);
        }
  });
});

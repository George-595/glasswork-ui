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
import { PlanMarkers, type PlanMarkersProps } from '../src/plan/PlanMarkers';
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

/** The pairs that leave less than the promised part of a button free: all but 4 px of a mouse's
    32 across one side, all but 2 of a finger's 48. */
function covered(buttons: readonly { ids: string[]; at: PlanPoint }[], size: number) {
  const need = size > 32 ? size - 2 : size - 4;
  return buttons.flatMap((a, i) =>
    buttons
      .slice(i + 1)
      .filter((b) => Math.max(Math.abs(a.at.x - b.at.x), Math.abs(a.at.y - b.at.y)) < need - 0.05)
      .map((b) => `${a.ids.join()} on ${b.ids.join()}`),
  );
}

function check(items: readonly ClusterItem[], sizes: ClusterSizes) {
  const { buttons } = clusterMarkers(items, sizes);
  const item = new Map(items.map((i) => [i.id, i]));
  // everything is reachable, once
  expect(buttons.flatMap((b) => b.ids).toSorted()).toEqual([...item.keys()].toSorted());
  let strays = 0;
  for (const button of buttons)
    for (const id of button.ids) {
      const m = item.get(id) as ClusterItem;
      // a count that had to take its neighbours in may sit further from some of them
      expect(distance(button.at, m.at)).toBeLessThanOrEqual(
        sizes.reach * (button.ids.length > 1 ? 2 : 1) + 0.1,
      );
      if (!pointInPolygon(button.at, m.outline as PlanPoint[])) strays++;
      // the urgent stand alone
      expect(m.solo ? button.ids : [id]).toEqual([id]);
    }
  // out of its room only where there was no other way to leave it pressable: rare
  expect(strays).toBeLessThanOrEqual(2);
  expect(covered(buttons, sizes.size)).toEqual([]);
  return buttons;
}

const phone: ClusterSizes = { size: 48, reach: 48 };
const desktop: ClusterSizes = { size: 32, reach: 40 };

describe('no button left mostly under another', () => {
  /* two rooms side by side, 40 px each, too small to hold two buttons apart */
  const strip = (x: number) => [
    { x, y: 0 },
    { x: x + 40, y: 0 },
    { x: x + 40, y: 40 },
    { x, y: 40 },
  ];
  const item = (id: string, x: number, more: Partial<ClusterItem> = {}): ClusterItem => ({
    id,
    at: { x, y: 20 },
    area: x < 40 ? 'left' : 'right',
    outline: strip(x < 40 ? 0 : 40),
    ...more,
  });

  it.each([
    ['a mouse', desktop],
    ['a finger', phone],
  ] as const)('moves or counts two either side of a wall, under %s', (_n, sizes) => {
    const { buttons } = clusterMarkers([item('a', 34), item('b', 46)], sizes);
    expect(buttons.flatMap((b) => b.ids).toSorted()).toEqual(['a', 'b']);
    expect(covered(buttons, sizes.size)).toEqual([]);
  });

  it('moves two urgent ones on one spot apart, and counts neither', () => {
    const urgent = { solo: true };
    const { buttons } = clusterMarkers([item('a', 20, urgent), item('b', 20, urgent)], phone);
    expect(buttons.map((b) => b.ids)).toHaveLength(2);
    expect(covered(buttons, phone.size)).toEqual([]);
  });

  it('keeps the chosen where it is and moves the other', () => {
    const items = [item('a', 20, { solo: true, fixed: true }), item('b', 22, { solo: true })];
    const { buttons } = clusterMarkers(items, desktop);
    expect(buttons.find((b) => b.ids[0] === 'a')?.at).toEqual({ x: 20, y: 20 });
    expect(covered(buttons, desktop.size)).toEqual([]);
  });

  it('keeps a button at the edge wholly in the box', () => {
    const { buttons } = clusterMarkers([item('a', 1)], phone, new Map(), [], {
      width: 390,
      height: 300,
    });
    expect(buttons[0]?.at).toEqual({ x: 24, y: 24 });
  });
});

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
        countNoun="sensors"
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
    expect(count().getAttribute('aria-label')).toBe('5 sensors, 1 warning');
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

describe('the focus among a crowd', () => {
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

  const thing = (id: string, more: Partial<PlanMarker> = {}): PlanMarker => ({
    id,
    floorId: 'level',
    x: 0,
    y: 0,
    z: 0,
    label: id,
    icon: 'home',
    ...more,
  });
  const crowdOf = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => thing(`n${from + i}`));
  const here = () => ({ x: 100, y: 100 });
  const show = (markers: PlanMarker[], project: PlanMarkersProps['project'] = here) =>
    act(() => root.render(<PlanMarkers label="Things" markers={markers} project={project} />));
  const count = () => host.querySelector<HTMLButtonElement>('button[data-count]');
  const own = (id: string) => host.querySelector<HTMLButtonElement>(`[data-marker="${id}"]`);

  it('keeps a parked marker its own button once focus has panned to it', () => {
    function Panned() {
      // out of view until focused, then in the middle of the crowd
      const [seen, setSeen] = useState(false);
      return (
        <PlanMarkers
          label="Things"
          markers={[...crowdOf(1, 6), thing('far')]}
          project={(m) => (m.id === 'far' && !seen ? { x: 16, y: 16, outside: true } : here())}
          buttonProps={(m) => ({ onFocus: () => m.id === 'far' && setSeen(true) })}
        />
      );
    }
    act(() => root.render(<Panned />));
    const far = own('far');
    act(() => far?.focus());
    expect(own('far')).toBe(far);
    expect(document.activeElement).toBe(far);
    expect(count()?.dataset.count).toBe('5');
    // once the focus is gone from the plan it may join the others
    act(() => far?.blur());
    expect(own('far')).toBeNull();
    expect(count()?.dataset.count).toBe('6');
  });

  it('keeps a count itself, its focus and its open list, as members come and go', async () => {
    show(crowdOf(1, 6));
    const first = count();
    act(() => first?.focus());
    show(crowdOf(1, 7));
    expect(count()).toBe(first);
    expect(document.activeElement).toBe(first);
    await act(async () => first?.click());
    show(crowdOf(1, 8));
    expect(host.querySelectorAll('button[data-member]')).toHaveLength(7);
  });

  it('follows the focus to the count made in its place, and forgets the old list', async () => {
    show(crowdOf(2, 8));
    await act(async () => count()?.click());
    act(() => host.querySelector<HTMLButtonElement>('[data-member="n3"]')?.focus());
    // the centre goes: the count is made anew
    show(crowdOf(3, 8));
    expect(host.querySelector('button[data-member]')).toBeNull();
    expect(document.activeElement).toBe(count());
    // and coming back does not open anything by itself
    show(crowdOf(2, 8));
    expect(host.querySelector('button[data-member]')).toBeNull();
    expect(document.activeElement).toBe(count());
  });

  it('follows a focused marker taken into a count', () => {
    show(crowdOf(1, 3), (m) => ({ x: m.id === 'n1' ? 20 : 300, y: 100 }));
    // focus left by a press, not the keyboard: it is not held apart
    const two = own('n2') as HTMLButtonElement;
    Object.defineProperty(two, 'matches', { value: () => false });
    act(() => two.focus());
    show(crowdOf(1, 8));
    expect(own('n2')).toBeNull();
    expect(document.activeElement).toBe(count());
  });

  it('opens by the keyboard after a press that was cancelled', async () => {
    show(crowdOf(1, 6));
    const at = (type: string, x: number) =>
      new (window.PointerEvent ?? window.MouseEvent)(type, {
        bubbles: true,
        clientX: x,
        clientY: 0,
        pointerId: 1,
      } as PointerEventInit);
    act(() => {
      count()?.dispatchEvent(at('pointerdown', 0));
      window.dispatchEvent(at('pointermove', 40));
      window.dispatchEvent(at('pointercancel', 40));
    });
    // Enter on a button is a click with no detail
    await act(async () => count()?.click());
    expect(host.querySelectorAll('button[data-member]')).toHaveLength(5);
  });

  it('names two counts apart, by their room', () => {
    const rooms: Record<string, string> = { a: 'Kitchen', b: 'Hall' };
    const markers = ['a', 'b'].flatMap((r) =>
      Array.from({ length: 5 }, (_, i) => thing(`${r}${i}`, { area: rooms[r] })),
    );
    const two = markers.concat(
      Array.from({ length: 5 }, (_, i) => thing(`c${i}`, { area: 'Hall', y: 1 })),
    );
    act(() =>
      root.render(
        <PlanMarkers
          label="Things"
          markers={two}
          project={(m) => ({ x: m.y ? 300 : 100, y: m.area === 'Hall' ? 300 : 100 })}
          areaOf={(m) => ({ id: m.area ?? '', label: m.area, outline: null })}
        />,
      ),
    );
    const names = [...host.querySelectorAll('button[data-count]')].map((b) =>
      b.getAttribute('aria-label'),
    );
    expect(names.toSorted()).toEqual([
      '5 items in Hall',
      '5 items in Hall, group 2',
      '5 items in Kitchen',
    ]);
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

describe('a room name among the buttons', () => {
  const item = (id: string, x: number): ClusterItem => ({
    id,
    at: { x, y: 100 },
    area: 'r',
    outline: [
      { x: 0, y: 0 },
      { x: 400, y: 0 },
      { x: 400, y: 200 },
      { x: 0, y: 200 },
    ],
  });
  const name = { x: 100, y: 100, width: 80, height: 22 };

  it('is left readable: the button on it steps off, no further than it may', () => {
    const items = [item('a', 100), item('b', 300)];
    const [a, b] = clusterMarkers(items, phone, new Map(), [name]).buttons;
    const off = Math.hypot(
      Math.max(0, Math.abs((a?.at.x ?? 0) - name.x) - name.width / 2),
      Math.max(0, Math.abs((a?.at.y ?? 0) - name.y) - name.height / 2),
    );
    expect(off).toBeGreaterThanOrEqual(17);
    expect(distance(a?.at as PlanPoint, { x: 100, y: 100 })).toBeLessThanOrEqual(phone.reach);
    expect(b?.at).toEqual({ x: 300, y: 100 });
  });

  it('gives way where the button has nowhere to go, or is being held', () => {
    const wide = { x: 100, y: 100, width: 300, height: 200 };
    expect(clusterMarkers([item('a', 100)], phone, new Map(), [wide]).buttons[0]?.at).toEqual({
      x: 100,
      y: 100,
    });
    const held = { ...item('a', 100), fixed: true, solo: true };
    expect(clusterMarkers([held], phone, new Map(), [name]).buttons[0]?.at).toEqual(held.at);
  });
});

describe('a locked door', () => {
  const door = { x: 100, y: 100, width: 20, height: 20 };
  it.each([
    ['a mouse', desktop],
    ['a finger', phone],
  ] as const)('is never under a button or a count, under %s', (_n, sizes) => {
    const items = [0, 1, 2, 3, 4, 5].map((i) => ({
      id: `m${i}`,
      at: { x: 100 + i, y: 100 },
      area: 'a',
      outline: null,
    }));
    const { buttons } = clusterMarkers(items, sizes, new Map(), [], undefined, [door]);
    const least = sizes.size / 2 + 10;
    for (const b of buttons)
      expect(Math.max(Math.abs(b.at.x - door.x), Math.abs(b.at.y - door.y))).toBeGreaterThanOrEqual(
        least - 0.05,
      );
  });
});

describe('seeded random layouts, locked doors and a phone box', () => {
  it.each([
    ['a phone', 390, phone, 0],
    ['a phone, a fifth urgent', 390, phone, 0.2],
    ['a desktop, a fifth urgent', 1280, desktop, 0.2],
  ] as const)('leaves no button under another on %s', (_n, width, sizes, urgent) => {
    const box = { width, height: Math.min(width * 0.75, 720) };
    const failures: string[] = [];
    for (let seed = 1; seed <= 150; seed++) {
      const next = random(seed * 977);
      const items = onScreen(crowd(40, seed), width).map((i) => ({
        ...i,
        solo: next() < urgent,
      }));
      const doors = [{ x: next() * box.width, y: next() * box.height, width: 20, height: 20 }];
      const { buttons } = clusterMarkers(items, sizes, new Map(), [], box, doors);
      const bad = [
        ...covered(buttons, sizes.size),
        ...(buttons.flatMap((b) => b.ids).length === items.length ? [] : ['lost or doubled']),
        ...buttons
          .filter((b) => b.at.x < sizes.size / 2 - 0.05 || b.at.y < sizes.size / 2 - 0.05)
          .map((b) => `${b.ids.join()} off the box`),
      ];
      if (bad.length) failures.push(`seed ${seed}: ${bad.join('; ')}`);
    }
    expect(failures).toEqual([]);
  });
});

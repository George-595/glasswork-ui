// @vitest-environment jsdom
import axe from 'axe-core';
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { claimWebGl, resetWebGlGuard } from '../src/effects/webglGuard';
import { PlanScene, type PlanSceneProps } from '../src/plan/PlanScene';
import { drawableModel } from '../src/plan/scene/finite';
import type { PlanModel } from '../src/plan/types';

/* jsdom has neither WebGL nor computed custom properties, so the drawing paths run on a fake
   context that records its calls, with the roles resolved by hand. */
const colours = vi.hoisted(() => ({ readable: true }));
// a grey at half opacity, standing in for the browser's computed value: darker in a dark theme
vi.mock('../src/effects/cssColor', () => ({
  computedColors: (values: readonly string[]) => values.map(() => 'grey / 0.5)'),
  parseCssColor: () => {
    const level = document.documentElement.getAttribute('data-theme') === 'dark' ? 0.2 : 0.5;
    return colours.readable ? [level, level, level] : null;
  },
}));

const model: PlanModel = {
  floors: [
    {
      id: 'level',
      label: 'Ground floor',
      elevation: 0,
      height: 2600,
      walls: [
        {
          id: 'w',
          a: { x: 0, y: 0 },
          b: { x: 4000, y: 0 },
          thickness: 200,
          height: null,
          exterior: true,
        },
      ],
      openings: [],
      areas: [],
    },
  ],
  markers: [
    { id: 'lamp', floorId: 'level', x: 2000, y: 1000, z: 1000, label: 'Lamp', icon: 'lightbulb' },
    { id: 'away', floorId: 'attic', x: 0, y: 0, z: 0, label: 'Elsewhere', icon: 'lightbulb' },
  ],
};

let host: HTMLElement;
let root: Root;
let draws: number;
let lost: number;

function fakeGl(change?: (calls: Record<string, unknown>) => void) {
  const calls: Record<string, unknown> = {
    drawArrays: () => {
      draws++;
    },
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getAttribLocation: () => 0,
    getExtension: () => ({ loseContext: () => lost++ }),
    drawingBufferWidth: 800,
    drawingBufferHeight: 600,
  };
  change?.(calls);
  // every other call makes something; every constant is a number
  return new Proxy(calls, {
    get: (target, name: string) =>
      name in target ? target[name] : /^[A-Z0-9_]+$/.test(name) ? 1 : () => ({}),
  });
}

const withWebGl = (change?: (calls: Record<string, unknown>) => void) => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => fakeGl(change) as unknown as null,
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  colours.readable = true;
  draws = 0;
  lost = 0;
  host = document.createElement('main');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetWebGlGuard();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-skin');
});

const render = (props: Partial<PlanSceneProps> = {}) =>
  act(async () => {
    root.render(
      <PlanScene
        model={model}
        floorId="level"
        label="Building"
        fallback={<p>The flat plan</p>}
        {...props}
      />,
    );
  });

/** Let the engine arrive and its animation frames run. Effects flush as each act ends, so the
    mount and the first frame take one round each. */
const settle = async () => {
  for (let round = 0; round < 2; round++) {
    await act(async () => {
      await import('../src/plan/scene/engine');
      await new Promise((done) => setTimeout(done, 40));
    });
  }
};

const lampAt = () => button('Lamp')?.style.left;

const button = (name: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);

it('draws its fallback and says no_webgl where there is none (I117)', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const onFallback = vi.fn<(why: string) => void>();
  await render({ onFallback });
  await settle();
  expect(onFallback.mock.calls).toEqual([['no_webgl']]);
  expect(host.textContent).toBe('The flat plan');
  expect(host.querySelector('canvas, [role="group"]')).toBeNull();
});

it('leaves the context to the stage that holds it and says context_busy', async () => {
  withWebGl();
  const release = claimWebGl(Symbol('other'), 'stage');
  const onFallback = vi.fn<(why: string) => void>();
  await render({ onFallback });
  await settle();
  expect(onFallback.mock.calls).toEqual([['context_busy']]);
  expect(host.textContent).toContain('The flat plan');
  expect(host.querySelector('canvas')).toBeNull();
  // the other stage lets go: the scene takes over
  act(() => release());
  await settle();
  expect(host.querySelector('canvas')).not.toBeNull();
  expect(host.textContent).not.toContain('The flat plan');
});

it('goes ahead of the backdrop rather than waiting for it', async () => {
  withWebGl();
  claimWebGl(Symbol('backdrop'), 'background');
  const onFallback = vi.fn<(why: string) => void>();
  await render({ onFallback });
  await settle();
  expect(onFallback).not.toHaveBeenCalled();
  expect(host.querySelector('canvas')).not.toBeNull();
});

it('draws, names its buttons and markers, and passes axe in both skins and modes', async () => {
  withWebGl();
  const onMarkerPress = vi.fn<(id: string) => void>();
  await render({ onMarkerPress });
  await settle();
  expect(draws).toBeGreaterThan(0);
  expect(host.textContent).not.toContain('The flat plan');
  const canvas = host.querySelector('canvas');
  expect(canvas?.closest('[aria-hidden="true"]')).not.toBeNull();
  const group = host.querySelector('[role="group"][aria-label="Building"]');
  const description = group?.getAttribute('aria-describedby') as string;
  expect(document.getElementById(description)?.textContent).toContain('3D view of Ground floor');
  for (const name of [
    'Turn left',
    'Turn right',
    'Tilt up',
    'Tilt down',
    'Pan left',
    'Pan right',
    'Pan up',
    'Pan down',
    'Zoom in',
    'Zoom out',
    'Reset view',
  ]) {
    expect(button(name)?.getAttribute('aria-label')).toBe(name);
  }
  // a marker is a button; one on a floor not looked at is not there
  expect(button('Elsewhere')).toBeNull();
  act(() => button('Lamp')?.click());
  expect(onMarkerPress).toHaveBeenCalledWith('lamp');
  for (const skin of ['enterprise', 'glass']) {
    for (const theme of ['light', 'dark']) {
      document.documentElement.setAttribute('data-skin', skin);
      document.documentElement.setAttribute('data-theme', theme);
      const found = await axe.run(host, { rules: { 'color-contrast': { enabled: false } } });
      expect({ skin, theme, found: found.violations }).toEqual({ skin, theme, found: [] });
    }
  }
});

it('moves the markers from the toolbar, then asks for no more frames (I117)', async () => {
  withWebGl();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduced-motion'),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  await render();
  await settle();
  const before = lampAt();
  const frames = vi.spyOn(globalThis, 'requestAnimationFrame');
  await act(async () => button('Turn right')?.click());
  await settle();
  expect(lampAt()).not.toBe(before);
  // under reduced motion the view jumps: one frame, then silence
  expect(frames).toHaveBeenCalledTimes(1);
  await act(async () => button('Reset view')?.click());
  await settle();
  expect(lampAt()).toBe(before);
});

it('falls back when the context is lost and comes back on a fresh canvas', async () => {
  withWebGl();
  const onFallback = vi.fn<(why: string) => void>();
  await render({ onFallback });
  await settle();
  const canvas = host.querySelector('canvas') as HTMLCanvasElement;
  const event = new Event('webglcontextlost', { cancelable: true });
  act(() => {
    canvas.dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(true);
  expect(onFallback.mock.calls).toEqual([['context_lost']]);
  expect(host.textContent).toContain('The flat plan');
  act(() => {
    canvas.dispatchEvent(new Event('webglcontextrestored'));
  });
  await settle();
  expect(host.querySelectorAll('canvas')).toHaveLength(1);
  expect(host.querySelector('canvas')).not.toBe(canvas);
  expect(host.textContent).not.toContain('The flat plan');
});

it('draws nothing it would have to guess a colour for', async () => {
  withWebGl();
  colours.readable = false;
  const onFallback = vi.fn<(why: string) => void>();
  await render({ onFallback });
  await settle();
  expect(onFallback.mock.calls).toEqual([['no_colours']]);
  expect(host.textContent).toBe('The flat plan');
  expect(lost).toBe(1);
});

it('hands the engine each role with its opacity', async () => {
  const uploads: number[][] = [];
  withWebGl((calls) => {
    calls.uniform4fv = (_at: unknown, data: Float32Array) => uploads.push([...data]);
  });
  await render();
  await settle();
  const [r, g, b, a] = uploads[0] ?? [];
  expect([r, g, b].map((n) => Math.round((n ?? 0) * 255))).toEqual([128, 128, 128]);
  expect(a).toBe(0.5);
});

it('gives the context back on unmount', async () => {
  withWebGl();
  await render();
  await settle();
  act(() => root.render(null));
  expect(lost).toBe(1);
  expect(host.querySelector('canvas')).toBeNull();
});

it.each(['data-theme', 'data-skin'])('reads the roles again when %s changes', async (attribute) => {
  const uploads: number[][] = [];
  withWebGl((calls) => {
    calls.uniform4fv = (_at: unknown, data: Float32Array) => uploads.push([...data]);
  });
  await render();
  await settle();
  const before = uploads.length;
  await act(async () => document.documentElement.setAttribute(attribute, 'dark'));
  await settle();
  expect(uploads).toHaveLength(before + 1);
  const red = Math.round((uploads.at(-1)?.[0] ?? 0) * 255);
  expect(red).toBe(attribute === 'data-theme' ? 51 : 128);
});

it('keeps one canvas and one context through a StrictMode double mount', async () => {
  withWebGl();
  await act(async () => {
    root.render(
      <StrictMode>
        <PlanScene model={model} floorId="level" label="Building" fallback={<p>Flat</p>} />
      </StrictMode>,
    );
  });
  await settle();
  expect(host.querySelectorAll('canvas')).toHaveLength(1);
  expect(lost).toBe(0);
  expect(host.textContent).not.toContain('Flat');
  act(() => root.render(null));
  expect(lost).toBe(1);
});

it('gives the context up when scrolled away, and draws again on the way back', async () => {
  withWebGl();
  const seen: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        seen.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  const scroll = (isIntersecting: boolean) => act(async () => seen.at(-1)?.([{ isIntersecting }]));
  await render();
  await settle();
  // not on screen yet: nothing is claimed
  expect(host.querySelector('canvas')).toBeNull();
  await scroll(true);
  await settle();
  expect(host.querySelector('canvas')).not.toBeNull();
  await scroll(false);
  await settle();
  expect(host.querySelector('canvas')).toBeNull();
  expect(lost).toBe(1);
  // the box stays, so nothing on the page moves, and the context is free for another stage
  expect(host.textContent).not.toContain('The flat plan');
  const release = claimWebGl(Symbol('other'), 'stage');
  release();
  await scroll(true);
  await settle();
  expect(host.querySelectorAll('canvas')).toHaveLength(1);
});

it('gives the context back when a shader will not compile', async () => {
  withWebGl((calls) => {
    calls.getShaderParameter = () => false;
  });
  const onFallback = vi.fn<(why: string) => void>();
  await render({ onFallback });
  await settle();
  expect(onFallback.mock.calls).toEqual([['no_webgl']]);
  expect(lost).toBe(1);
  expect(host.querySelector('canvas')).toBeNull();
});

it('lets the wheel scroll the page once zoomed all the way', async () => {
  withWebGl();
  await render();
  await settle();
  const slot = host.querySelector('.ui-plan-slot') as HTMLElement;
  const wheel = (deltaY: number) => {
    const event = new WheelEvent('wheel', { deltaY, cancelable: true });
    act(() => {
      slot.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  expect(wheel(200)).toBe(true);
  for (let i = 0; i < 40; i++) wheel(200);
  expect(wheel(200)).toBe(false);
  expect(wheel(-200)).toBe(true);
  for (let i = 0; i < 40; i++) wheel(-200);
  expect(wheel(-200)).toBe(false);
});

it('brings a marker focused outside the box into it (WCAG 2.4.11)', async () => {
  withWebGl();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduced-motion'),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  await render();
  await settle();
  const at = () => Number.parseFloat(lampAt() ?? '');
  const slot = host.querySelector('.ui-plan-slot') as HTMLElement;
  // zoom right in, then drag the lamp off the side
  for (let i = 0; i < 10; i++) await act(async () => button('Zoom in')?.click());
  await act(async () => {
    for (const [type, x] of [
      ['pointerdown', 0],
      ['pointermove', 900],
      ['pointerup', 900],
    ] as const) {
      const event = new Event(type);
      Object.assign(event, { pointerId: 1, clientX: x, clientY: 0, button: 2 });
      slot.dispatchEvent(event);
    }
  });
  await settle();
  expect(at() < 32 || at() > 768).toBe(true);
  // parked inside the box, so focusing it cannot scroll the page, and unseen until then
  expect(at()).toBeGreaterThanOrEqual(16);
  expect(at()).toBeLessThanOrEqual(784);
  expect(button('Lamp')?.className.split(' ')).toEqual(
    expect.arrayContaining(['opacity-0', 'pointer-events-none']),
  );
  expect(button('Lamp')?.className.split(' ')).not.toContain('pointer-events-auto');
  await act(async () => button('Lamp')?.focus());
  await settle();
  expect(at()).toBeGreaterThan(32);
  expect(at()).toBeLessThan(768);
  expect(button('Lamp')?.className.split(' ')).not.toContain('opacity-0');
  // one already in view stays where it is
  const still = at();
  await act(async () => {
    button('Lamp')?.blur();
    button('Lamp')?.focus();
  });
  await settle();
  expect(at()).toBe(still);
});

it('caps the box on a touch screen, so there is page left to scroll by', async () => {
  withWebGl();
  await render();
  await settle();
  const box = host.querySelector('.ui-plan-slot')?.parentElement;
  expect(box?.className).toContain('pointer-coarse:max-h-[60dvh]');
});

const floor = model.floors[0] as PlanModel['floors'][number];
const wall = floor.walls[0] as (typeof floor.walls)[number];

it('leaves out a wall, area, opening or marker that is not numbers, and draws the rest', () => {
  const nan = Number.NaN;
  const bad = drawableModel({
    floors: [
      {
        ...floor,
        walls: [wall, { ...wall, id: 'n', a: { x: nan, y: 0 } }, { ...wall, height: Infinity }],
        openings: [
          { id: 'o', wallId: 'w', kind: 'door', offset: nan, width: 900, sill: 0, height: 2100 },
        ],
        areas: [{ id: 's', label: 'Stairs', kind: 'stairs', outline: [] }],
      },
      { ...floor, id: 'lost', elevation: nan },
    ],
    markers: [...model.markers, { ...(model.markers[0] as PlanModel['markers'][number]), z: nan }],
  });
  expect(bad.floors).toEqual([{ ...floor, walls: [wall], openings: [], areas: [] }]);
  expect(bad.markers).toEqual(model.markers);
});

it('shows the flat plan, not an empty canvas, when nothing can be drawn, until it can', async () => {
  withWebGl();
  const onFallback = vi.fn<(why: string) => void>();
  const broken = { floors: [{ ...floor, walls: [{ ...wall, thickness: Number.NaN }] }] };
  await render({ model: { ...broken, markers: [] }, onFallback });
  await settle();
  expect(onFallback.mock.calls).toEqual([['nothing_to_draw']]);
  expect(host.textContent).toBe('The flat plan');
  expect(host.querySelector('canvas')).toBeNull();
  await render({ onFallback });
  await settle();
  expect(host.querySelector('canvas')).not.toBeNull();
});

// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { claimWebGl, resetWebGlGuard } from '../src/effects/webglGuard';
import { PlanScene, type PlanSceneProps } from '../src/plan/PlanScene';
import type { PlanModel } from '../src/plan/types';

/* jsdom has neither WebGL nor computed custom properties, so the drawing paths run on a fake
   context that records its calls, with the roles resolved by hand. */
const colours = vi.hoisted(() => ({ readable: true }));
// a mid grey at half opacity, standing in for the browser's computed value
vi.mock('../src/effects/cssColor', () => ({
  computedColor: () => 'grey / 0.5)',
  parseCssColor: () => (colours.readable ? [0.5, 0.5, 0.5] : null),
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

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resetWebGlGuard } from '../src/effects/webglGuard';
import { PlanScene, type PlanSceneProps } from '../src/plan/PlanScene';
import type { PlanModel, PlanScan } from '../src/plan/types';
import { packSplats } from './splat-fixture';

/* jsdom has no WebGL and no Worker: both are fakes that record what was asked of them. */
vi.mock('../src/effects/cssColor', () => ({
  computedColors: (values: readonly string[]) => values.map(() => 'grey'),
  parseCssColor: () => [0.5, 0.5, 0.5],
}));
const fetched = vi.hoisted(() => ({ splats: 0 }));
vi.mock('../src/plan/scene/splats', async (original) => {
  fetched.splats++;
  return original();
});

const model: PlanModel = {
  floors: ['ground', 'first'].map((id, i) => ({
    id,
    label: id,
    elevation: i * 2600,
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
  })),
  markers: [],
};
const scan: PlanScan = {
  floorId: 'ground',
  data: packSplats([{ at: [1, 1, 0] }, { at: [2, 2, 1] }]),
  matrix: new Float32Array([1000, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 1]),
};

class FakeWorker {
  static all: FakeWorker[] = [];
  static broken = false;
  sorts = 0;
  ended = false;
  onmessage: ((e: { data: Uint32Array }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    if (FakeWorker.broken) throw new Error('blocked');
    FakeWorker.all.push(this);
  }
  postMessage(message: object) {
    if ('weights' in message) this.sorts++;
  }
  terminate() {
    this.ended = true;
  }
  answer() {
    act(() => this.onmessage?.({ data: new Uint32Array([1, 0]) }));
  }
}
class FakeWebGl2 {}

let host: HTMLElement;
let root: Root;
let meshes: number[];
let instances: number[];
let deleted: string[];

function fakeGl(two: boolean) {
  const calls: Record<string, unknown> = {
    drawArrays: (_mode: number, _start: number, count: number) => meshes.push(count),
    drawArraysInstanced: (_m: number, _f: number, _v: number, n: number) => instances.push(n),
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getAttribLocation: () => 0,
    getError: () => 0,
    getExtension: () => ({ loseContext: () => {} }),
    deleteTexture: () => deleted.push('texture'),
    deleteBuffer: () => deleted.push('buffer'),
  };
  return new Proxy(two ? Object.assign(new FakeWebGl2(), calls) : calls, {
    get: (target, name: string) =>
      name in target
        ? (target as Record<string, unknown>)[name]
        : /^[A-Z0-9_]+$/.test(name)
          ? 1
          : () => ({}),
  });
}
const withWebGl = (two = true) => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => fakeGl(two) as unknown as null,
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('WebGL2RenderingContext', FakeWebGl2);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduced-motion'),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  FakeWorker.all = [];
  FakeWorker.broken = false;
  meshes = [];
  instances = [];
  deleted = [];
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
});

const settle = async () => {
  for (let round = 0; round < 3; round++)
    await act(async () => {
      await import('../src/plan/scene/engine');
      // the splat layer is fetched when first asked for, which on a busy machine takes longer
      // than any fixed wait
      await vi.dynamicImportSettled();
      await new Promise((done) => setTimeout(done, 30));
    });
};
const render = async (props: Partial<PlanSceneProps> = {}) => {
  await act(async () => {
    root.render(
      <PlanScene
        model={model}
        floorId="ground"
        label="Building"
        fallback={<p>Flat</p>}
        {...props}
      />,
    );
  });
  await settle();
};
const button = (name: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
const press = async (name: string, times = 1) => {
  for (let i = 0; i < times; i++) await act(async () => button(name)?.click());
  await settle();
};
const frames = () => {
  const n = vi.spyOn(globalThis, 'requestAnimationFrame');
  return () => n.mock.calls.length;
};
const worker = () => FakeWorker.all[0] as FakeWorker;

// first: the module is then loaded for the rest
it('fetches nothing and draws as before without a scan', async () => {
  withWebGl();
  await render({ scan: null });
  const plain = meshes.join();
  expect(fetched.splats).toBe(0);
  expect(FakeWorker.all).toHaveLength(0);
  act(() => root.unmount());
  root = createRoot(host);
  meshes = [];
  await render();
  expect(meshes.join()).toBe(plain);
  expect(fetched.splats).toBe(0);
});

it('shows the plan until the first order, then the scan in place of floor and walls', async () => {
  withWebGl();
  const onScanFallback = vi.fn<(why: string) => void>();
  await render({ scan, onScanFallback });
  expect(fetched.splats).toBe(1);
  expect(worker().sorts).toBe(1);
  expect(instances).toEqual([]);
  const walls = meshes.at(-1) as number;
  const count = frames();
  meshes = [];
  worker().answer();
  await settle();
  // one frame for the order: the scan, and no walls of ours over it
  expect(count()).toBe(1);
  expect(instances).toEqual([2]);
  expect(meshes.reduce((sum, n) => sum + n, 0)).toBeLessThan(walls);
  await settle();
  expect(count()).toBe(1);
  expect(onScanFallback).not.toHaveBeenCalled();
});

it('draws one frame a change and sorts only when the view has moved', async () => {
  withWebGl();
  await render({ scan });
  worker().answer();
  await settle();
  const count = frames();
  // a change that leaves the camera where it is
  await render({ scan: { ...scan }, selectedMarkerId: 'none' });
  await render({ scan, model: { ...model } });
  expect(count()).toBe(0);
  const marker = {
    id: 'm',
    floorId: 'ground',
    x: 1,
    y: 1,
    z: 1,
    label: 'M',
    icon: 'home' as const,
  };
  await render({ scan, model: { ...model, markers: [marker] } });
  expect(count()).toBe(1);
  expect(worker().sorts).toBe(1);
  await press('Turn right');
  expect(count()).toBe(2);
  expect(worker().sorts).toBe(2);
  // one in flight at most: the latest waits for the answer
  await press('Turn right', 3);
  expect(worker().sorts).toBe(2);
  worker().answer();
  expect(worker().sorts).toBe(3);
  worker().answer();
  expect(worker().sorts).toBe(3);
});

it('draws small while the scan is dragged, then one sharp frame', async () => {
  withWebGl();
  vi.stubGlobal('devicePixelRatio', 2);
  await render({ scan });
  worker().answer();
  await settle();
  const canvas = host.querySelector('canvas') as HTMLCanvasElement;
  const still = canvas.width;
  const slot = canvas.parentElement as HTMLElement;
  const widths: number[] = [];
  const pointer = (type: string, clientX: number) =>
    act(() => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, buttons: 1 });
      Object.defineProperties(e, { pointerId: { value: 1 }, pointerType: { value: 'mouse' } });
      slot.dispatchEvent(e);
    });
  pointer('pointerdown', 100);
  pointer('pointermove', 160);
  // held still: stays small until the button comes up
  await act(async () => new Promise((done) => setTimeout(done, 300)));
  widths.push(canvas.width);
  pointer('pointerup', 160);
  await act(async () => new Promise((done) => setTimeout(done, 300)));
  widths.push(canvas.width);
  // jsdom reads as a low-power device: one pixel a CSS pixel still, three quarters while turning
  expect([still, ...widths]).toEqual([800, 600, 800]);
});

it('draws the scan only for its own floor', async () => {
  withWebGl();
  await render({ scan });
  worker().answer();
  await settle();
  instances = [];
  await render({ scan, floorId: 'first' });
  expect(instances).toEqual([]);
  await render({ scan, floorId: 'ground' });
  expect(instances.length).toBeGreaterThan(0);
});

it('ends the worker and frees the memory with the scan, and on unmount', async () => {
  withWebGl();
  await render({ scan });
  worker().answer();
  await settle();
  meshes = [];
  await render({ scan: null });
  expect(worker().ended).toBe(true);
  expect(deleted).toEqual(['texture', 'buffer']);
  // the walls are back
  expect(meshes.length).toBeGreaterThan(0);
  await render({ scan });
  act(() => root.unmount());
  expect(FakeWorker.all[1]?.ended).toBe(true);
  root = createRoot(host);
});

it('falls back when the context is lost and says why', async () => {
  withWebGl();
  const onScanFallback = vi.fn<(why: string) => void>();
  const onFallback = vi.fn<(why: string) => void>();
  await render({ scan, onScanFallback, onFallback });
  worker().answer();
  const canvas = host.querySelector('canvas') as HTMLCanvasElement;
  act(() => {
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  });
  expect(onScanFallback.mock.calls).toEqual([['context_lost']]);
  expect(onFallback.mock.calls).toEqual([['context_lost']]);
  expect(worker().ended).toBe(true);
  expect(host.textContent).toContain('Flat');
});

it('does not load the same scan again by itself after the context was lost', async () => {
  withWebGl();
  await render({ scan });
  worker().answer();
  const canvas = host.querySelector('canvas') as HTMLCanvasElement;
  act(() => {
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  });
  act(() => {
    canvas.dispatchEvent(new Event('webglcontextrestored'));
  });
  await settle();
  expect(FakeWorker.all).toHaveLength(1);
  // new data is another scan, and is tried
  await render({ scan: { ...scan, data: scan.data.slice(0) } });
  expect(FakeWorker.all).toHaveLength(2);
});

it('says so when building the scan throws', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    const gl = fakeGl(true) as unknown as Record<string, unknown>;
    return Object.assign(gl, {
      texStorage2D: () => {
        throw new Error('driver');
      },
    }) as unknown as null;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  const onScanFallback = vi.fn<(why: string) => void>();
  await render({ scan, onScanFallback });
  expect(onScanFallback.mock.calls).toEqual([['bad_data']]);
  expect(host.textContent).not.toContain('Flat');
});

it.each([
  ['bad_data', { data: new ArrayBuffer(48) }, true],
  ['too_big', { data: tooBig() }, true],
  ['no_webgl2', {}, false],
] as const)('says %s and draws the plan', async (why, change, two) => {
  withWebGl(two);
  const onScanFallback = vi.fn<(why: string) => void>();
  await render({ scan: { ...scan, ...change }, onScanFallback });
  expect(onScanFallback.mock.calls).toEqual([[why]]);
  expect(meshes.length).toBeGreaterThan(0);
  expect(instances).toEqual([]);
  expect(host.textContent).not.toContain('Flat');
});

it('says no_worker when the worker cannot start, or dies', async () => {
  withWebGl();
  const onScanFallback = vi.fn<(why: string) => void>();
  FakeWorker.broken = true;
  await render({ scan, onScanFallback });
  expect(onScanFallback.mock.calls).toEqual([['no_worker']]);
  FakeWorker.broken = false;
  await render({ scan: { ...scan, data: scan.data.slice(0) }, onScanFallback });
  worker().answer();
  await settle();
  meshes = [];
  act(() => worker().onerror?.());
  await settle();
  expect(onScanFallback.mock.calls).toEqual([['no_worker'], ['no_worker']]);
  expect(worker().ended).toBe(true);
  expect(meshes.length).toBeGreaterThan(0);
});

function tooBig() {
  const data = packSplats([{ at: [1, 1, 1] }]);
  new DataView(data).setUint32(8, 3_000_000, true);
  return data;
}

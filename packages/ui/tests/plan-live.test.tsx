// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetWebGlGuard } from '../src/effects/webglGuard';
import { openingName } from '../src/plan/live';
import { PlanScene } from '../src/plan/PlanScene';
import { PlanView } from '../src/plan/PlanView';
import type { PlanMarker, PlanModel } from '../src/plan/types';
import { twoRooms } from './plan-fixture';

vi.mock('../src/effects/cssColor', () => ({
  computedColors: (values: readonly string[]) => values.map(() => 'grey / 0.5)'),
  parseCssColor: () => [0.5, 0.5, 0.5],
}));

const lamp = (more: Partial<PlanMarker> = {}): PlanMarker => ({
  id: 'lamp',
  floorId: 'level',
  x: 2000,
  y: 2000,
  z: 2300,
  label: 'Lamp',
  state: 'on',
  icon: 'lightbulb',
  ...more,
});

function live(): PlanModel {
  const floor = twoRooms();
  floor.areas[0] = { ...(floor.areas[0] as (typeof floor.areas)[number]), highlight: 0.66 };
  floor.areas[1] = { ...(floor.areas[1] as (typeof floor.areas)[number]), outlined: true };
  floor.openings[0] = {
    ...(floor.openings[0] as (typeof floor.openings)[number]),
    label: 'Studio door',
    locked: true,
  };
  return { floors: [floor], markers: [lamp({ glow: { role: 'warning-soft', level: 0.5 } })] };
}
const still = (): PlanModel => ({ floors: [twoRooms()], markers: [lamp()] });

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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

const all = (selector: string) => [...host.querySelectorAll(selector)];

describe('live states on the flat plan', () => {
  const view = (model: PlanModel) =>
    act(() => root.render(<PlanView model={model} floorId="level" label="Plan" />));

  it('draws the glow, the highlight, the outline and the lock, and says it in words', async () => {
    view(live());
    const glow = host.querySelector('[data-glow="lamp"]') as SVGCircleElement;
    expect(glow.getAttribute('fill')).toMatch(/^url\(#.+-glow-plan-glow\)$/);
    expect(Number(glow.getAttribute('r'))).toBeGreaterThan(0);
    expect(all('[data-highlight]').map((n) => n.getAttribute('fill-opacity'))).toEqual(['0.165']);
    expect(all('[data-outlined] path')).toHaveLength(4);
    expect(host.querySelector('[data-lock="door-1"] svg')).not.toBeNull();
    expect(all('li').map((n) => n.textContent)).toContain('Studio door, state unknown, locked');
    const found = await axe.run(host, { rules: { 'color-contrast': { enabled: false } } });
    expect(found.violations).toEqual([]);
  });

  it('draws what it always did when none is given', () => {
    view(still());
    expect(all('[data-glow], [data-highlight], [data-outlined], [data-lock]')).toEqual([]);
    expect(all('radialGradient, clipPath')).toEqual([]);
  });

  it('does not say locked twice', () => {
    const door = twoRooms().openings[0] as PlanModel['floors'][number]['openings'][number];
    expect(openingName({ ...door, label: 'Door, locked', locked: true })).toBe(
      'Door, locked, state unknown',
    );
    expect(openingName({ ...door, label: 'Back door', state: 'closed', locked: false })).toBe(
      'Back door, closed, unlocked',
    );
    expect(openingName({ ...door, locked: true })).toBe('Door, state unknown, locked');
  });

  it('says a door with no state is unknown, and draws it as neither open nor shut', () => {
    const [door] = twoRooms().openings;
    if (!door) throw new Error('no door');
    const bare = { ...door, locked: undefined, state: undefined, label: 'Back door' };
    expect(openingName(bare)).toBe('Back door, state unknown');
    // what JSON can carry and the type forbids
    expect(openingName({ ...bare, locked: null as unknown as undefined })).toBe(
      'Back door, state unknown',
    );
    expect(openingName({ ...bare, state: 'open' })).toBe('Back door, open');
    expect(openingName({ ...bare, kind: 'window' })).toBe('Back door');
    const draw = (state: 'open' | 'closed' | undefined) => {
      const model = still();
      const floor = model.floors[0] as (typeof model.floors)[number];
      floor.openings = [{ ...bare, state }];
      act(() => root.render(<PlanView model={model} floorId="level" label="Plan" />));
      const drawn = host.querySelector(`[data-opening="${bare.id}"]`);
      return {
        unknown: drawn?.hasAttribute('data-unknown'),
        dashed: drawn?.querySelectorAll('[stroke-dasharray]').length,
        mark: drawn?.querySelector('text')?.textContent ?? '',
      };
    };
    expect(draw(undefined)).toEqual({ unknown: true, dashed: 2, mark: '?' });
    expect(draw('open')).toEqual({ unknown: false, dashed: 0, mark: '' });
    expect(draw('closed')).toEqual({ unknown: false, dashed: 0, mark: '' });
    expect(all('li').map((n) => n.textContent)).toContain('Back door, closed');
  });
});

/* Every call to the context is counted; a clear is a frame. */
function counted() {
  const seen = { frames: 0, pending: 0, draws: 0 };
  const calls: Record<string, unknown> = {
    clear: () => seen.frames++,
    drawArrays: () => seen.draws++,
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getAttribLocation: () => 0,
    getExtension: () => ({ loseContext: () => {} }),
    drawingBufferWidth: 800,
    drawingBufferHeight: 600,
  };
  const gl = new Proxy(calls, {
    get: (target, name: string) =>
      name in target ? target[name] : /^[A-Z0-9_]+$/.test(name) ? 1 : () => ({}),
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => gl as unknown as null,
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  const request = globalThis.requestAnimationFrame;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    seen.pending++;
    return request((time) => {
      seen.pending--;
      callback(time);
    });
  });
  return seen;
}

const settle = async () => {
  for (let round = 0; round < 3; round++)
    await act(async () => {
      await import('../src/plan/scene/engine');
      await new Promise((done) => setTimeout(done, 40));
    });
};

describe('live states in 3D', () => {
  const scene = async (model: PlanModel) => {
    await act(async () => {
      root.render(<PlanScene model={model} floorId="level" label="Plan" fallback={<p>Flat</p>} />);
    });
    await settle();
  };

  it('names the lock over the picture', async () => {
    counted();
    await scene(live());
    expect(host.querySelector('[data-lock="door-1"]')?.getAttribute('aria-label')).toBe(
      'Studio door, state unknown, locked',
    );
    const found = await axe.run(host, { rules: { 'color-contrast': { enabled: false } } });
    expect(found.violations).toEqual([]);
  });

  it.each([false, true])(
    'draws one frame for one change and then none (reduced motion %s) (I117)',
    async (reduced) => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: reduced && query.includes('reduced-motion'),
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
      const seen = counted();
      await scene(still());
      expect(seen.pending).toBe(0);
      // on, then a step down, then off again
      const stepped = live();
      (stepped.floors[0] as PlanModel['floors'][number]).areas[0] = {
        ...(stepped.floors[0]?.areas[0] as PlanModel['floors'][number]['areas'][number]),
        highlight: 0.33,
      };
      for (const model of [live(), stepped, still()]) {
        const before = seen.frames;
        await scene(model);
        expect(seen.frames - before).toBe(1);
        expect(seen.pending).toBe(0);
      }
      // a new object that says the same draws nothing
      const before = seen.frames;
      await scene(still());
      expect(seen.frames - before).toBe(0);
    },
  );
});

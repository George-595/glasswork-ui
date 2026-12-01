// @vitest-environment jsdom
/* Liquid Glass: the lens maths (src/glass/engine/lens.ts) and the Liquid controls
   (src/glass/controls): what each promises, keyboard and screen reader included, and axe in
   every skin and mode. */
import axe from 'axe-core';
import { act, type ReactNode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bendProfile, renderLens, rimHeight, roundedBox } from '../src/glass/engine/lens';
import { Liquid } from '../src/index';

describe('the lens', () => {
  it('rises along a squircle from the edge to the flat top', () => {
    expect(rimHeight(0)).toBe(0);
    expect(rimHeight(1)).toBe(1);
    expect(rimHeight(0.25)).toBeGreaterThan(0.25); // a convex rim rises fast, then flattens
  });

  it('bends most near the edge and not at all on the flat top', () => {
    const bend = bendProfile();
    const peak = bend.indexOf(Math.max(...bend));
    expect(Math.max(...bend)).toBeCloseTo(1);
    expect(peak / (bend.length - 1)).toBeLessThan(0.5);
    expect(bend[bend.length - 1]).toBeCloseTo(0, 2);
  });

  it('measures distance and the outward normal of a rounded box', () => {
    const side = roundedBox(49, 0, 50, 30, 10);
    expect(side.distance).toBeCloseTo(-1);
    expect([side.nx, side.ny]).toEqual([1, 0]);
    const corner = roundedBox(50, 30, 50, 30, 10);
    expect(corner.distance).toBeGreaterThan(0); // the square corner is cut off
    expect(corner.nx).toBeCloseTo(Math.SQRT1_2);
  });

  it('shifts the rim inwards, leaves the middle alone and lights the top left', () => {
    const shape = { width: 120, height: 80, radius: 20, bezel: 16 };
    const lens = renderLens(shape, 1);
    const at = (x: number, y: number) => (y * lens.width + x) * 4;
    // the middle: no shift, full fill, no rim
    expect(lens.displacement[at(60, 40)]).toBe(128);
    expect(lens.fill[at(60, 40) + 3]).toBe(255);
    expect(lens.rim[at(60, 40) + 3]).toBe(0);
    // just inside the left edge the picture comes from further right (red under 128 reads +x)
    expect(lens.displacement[at(2, 40)]).toBeGreaterThan(128);
    expect(lens.displacement[at(117, 40)]).toBeLessThan(128);
    // the fill thins at the edge; the cut corner shows nothing
    expect(lens.fill[at(0, 40) + 3]).toBeLessThan(255);
    expect(lens.fill[at(0, 0) + 3]).toBe(0);
    // the light comes from the top left
    expect(lens.rim[at(60, 0) + 3]).toBeGreaterThan(lens.rim[at(60, 79) + 3] ?? 0);
  });
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.documentElement.removeAttribute('data-skin');
  document.documentElement.removeAttribute('data-theme');
});
const render = (node: ReactNode) => act(() => root.render(node));

const RANGES = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
];
const icon = <svg aria-hidden="true" />;
const TABS = RANGES.map((range) => ({ ...range, icon }));

function Demo() {
  const [on, setOn] = useState(false);
  const [level, setLevel] = useState(40);
  const [range, setRange] = useState('week');
  const [tab, setTab] = useState('day');
  return (
    <main>
      <h1>Liquid</h1>
      <Liquid.Backdrop src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">
        <Liquid.TabBar aria-label="Sections" items={TABS} value={tab} onValueChange={setTab} />
        <Liquid.Switch aria-label="Wi-Fi" checked={on} onCheckedChange={setOn} />
        <Liquid.SegmentedControl
          aria-label="Range"
          items={RANGES}
          value={range}
          onValueChange={setRange}
        />
        <Liquid.Slider aria-label="Volume" value={level} onValueChange={setLevel} />
        <Liquid.Button>Continue</Liquid.Button>
        <Liquid.Pane>Regular</Liquid.Pane>
      </Liquid.Backdrop>
    </main>
  );
}

describe('the Liquid controls', () => {
  it('a switch is a native checkbox with the switch role', () => {
    render(<Demo />);
    const toggle = host.querySelector<HTMLInputElement>('input[role="switch"]');
    expect(toggle?.getAttribute('aria-label')).toBe('Wi-Fi');
    act(() => toggle?.click());
    expect(toggle?.checked).toBe(true);
    expect(toggle?.getAttribute('aria-checked')).toBe('true');
    expect(toggle?.closest('.ui-lq-switch')?.hasAttribute('data-checked')).toBe(true);
  });

  it('a segmented control moves its choice and its lens with the arrow keys', () => {
    render(<Demo />);
    const group = host.querySelector<HTMLElement>('[role="radiogroup"]');
    const week = host.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]');
    expect(week?.textContent).toBe('Week');
    expect(group?.style.getPropertyValue('--lq-index')).toBe('1');
    act(() => {
      week?.focus();
      week?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    const now = host.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]');
    expect(now?.textContent).toBe('Month');
    expect(document.activeElement).toBe(now);
    expect(group?.style.getPropertyValue('--lq-index')).toBe('2');
    // one tab stop
    expect(host.querySelectorAll('[role="radio"][tabindex="0"]')).toHaveLength(1);
  });

  it('a tab bar marks the current tab and the slider places its thumb', () => {
    render(<Demo />);
    const nav = host.querySelector('nav[aria-label="Sections"]');
    const tabs = nav?.querySelectorAll('button') ?? [];
    act(() => (tabs[2] as HTMLButtonElement | undefined)?.click());
    expect(nav?.querySelector('[aria-current="page"]')?.textContent).toBe('Month');
    const slider = host.querySelector<HTMLElement>('.ui-lq-slider');
    expect(slider?.style.getPropertyValue('--lq-at')).toBe('0.4');
    expect(slider?.querySelector('input[type="range"]')?.getAttribute('aria-label')).toBe('Volume');
  });

  it('the lens is never in the accessibility tree', () => {
    render(<Demo />);
    for (const lens of host.querySelectorAll('.ui-lq-lens'))
      expect(lens.getAttribute('aria-hidden')).toBe('true');
    expect(host.querySelector<HTMLImageElement>('.ui-lq-picture')?.alt).toBe('');
  });
});

describe('axe: the Liquid controls, every skin and mode', () => {
  for (const skin of ['enterprise', 'glass'] as const) {
    for (const mode of ['light', 'dark'] as const) {
      it(`${skin} · ${mode}`, async () => {
        document.documentElement.setAttribute('data-skin', skin);
        document.documentElement.setAttribute('data-theme', mode);
        render(<Demo />);
        const results = await axe.run(document.body, {
          runOnly: {
            type: 'tag',
            values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
          },
          rules: { 'color-contrast': { enabled: false } },
          resultTypes: ['violations'],
        });
        expect(results.violations.map((v) => v.id)).toEqual([]);
      });
    }
  }
});

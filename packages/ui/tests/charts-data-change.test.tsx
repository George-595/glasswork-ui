// @vitest-environment jsdom
/* Charts whose data changes while someone is looking: a zoom, a picked slice, a pause. And what
   the radar and scatter charts say about the data they are given. */
import type { ChartPoint } from '@tanstack/charts';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LineChart, LiveLineChart, PrismDonut, RadarChart, ScatterChart } from '../src/index';

/* jsdom has no layout, so TanStack never says which x is under the pointer: the test does. */
let focusX: (points: readonly ChartPoint[]) => void = () => {};
vi.mock('@tanstack/charts/react', () => ({
  Chart: (p: { onFocusGroupChange?: (points: readonly ChartPoint[]) => void }) => {
    if (p.onFocusGroupChange) focusX = p.onFocusGroupChange;
    return null;
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
  vi.restoreAllMocks();
});
const render = (node: ReactNode) => act(() => root.render(node));
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];

describe('LineChart zoom', () => {
  const chart = (from: number, count = 20) => (
    <LineChart
      title="Load"
      xFormat={(x) => x}
      series={[
        {
          name: 'A',
          points: Array.from({ length: count }, (_, i) => ({ x: `d${from + i}`, y: i })),
        },
      ]}
    />
  );
  const point = (x: string, px: number) => [{ xValue: x, x: px }] as unknown as ChartPoint[];
  const plot = () => host.querySelector('.ui-chart-plot') as HTMLElement;
  const zoomTo = (a: string, b: string) => {
    const el = plot();
    act(() => focusX(point(a, 10)));
    act(() => {
      el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    act(() => focusX(point(b, 90)));
    act(() => {
      el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
    });
  };
  const reset = () => host.querySelector('.ui-chart-zoom-reset')?.textContent;

  it('stays on the same days when readings are added in front', () => {
    render(chart(10));
    zoomTo('d14', 'd18');
    expect(reset()).toBe('Show all (d14 to d18 shown)');
    render(chart(5, 25));
    expect(reset()).toBe('Show all (d14 to d18 shown)');
  });

  it('keeps what is left of the stretch as a rolling feed drops its first days', () => {
    render(chart(10));
    zoomTo('d14', 'd18');
    render(chart(16));
    expect(reset()).toBe('Show all (d16 to d18 shown)');
    render(chart(18)); // one reading is not a stretch
    expect(reset()).toBeUndefined();
  });

  it('shows everything again when the days zoomed to are gone', () => {
    render(chart(10));
    zoomTo('d14', 'd18');
    render(chart(100));
    expect(reset()).toBeUndefined();
    render(chart(10));
    expect(reset()).toBeUndefined();
  });
});

describe('LiveLineChart paused', () => {
  it('counts new readings from a feed that keeps a fixed number of them', () => {
    const feed = (from: number) =>
      Array.from({ length: 10 }, (_, i) => ({
        t: 1_800_000_000_000 + (from + i) * 5000,
        value: i,
      }));
    render(<LiveLineChart title="Queue" timeZone="UTC" points={feed(0)} paused />);
    render(<LiveLineChart title="Queue" timeZone="UTC" points={feed(3)} paused />);
    expect(host.querySelector('.ui-live-state')?.textContent).toBe('Paused · 3 new');
  });
});

describe('PrismDonut', () => {
  it('keeps a tab stop and shows the total when the picked slice is gone', () => {
    const data = ['Hosting', 'Tools', 'Design'].map((label, i) => ({ label, value: 6 - i * 2 }));
    render(<PrismDonut title="Spend" data={data} />);
    const last = host.querySelector('[data-slice="2"]') as HTMLElement;
    act(() => {
      last.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      last.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    render(<PrismDonut title="Spend" data={data.slice(0, 2)} />);
    expect($$('[data-slice][tabindex="0"]').length).toBe(1);
    expect($$('[data-on]').length).toBe(0);
  });
});

describe('RadarChart', () => {
  const AXES = ['Speed', 'Care', 'Cost'];
  const rings = () => $$('.ui-radar svg > g:first-child text').map((t) => t.textContent);

  it('ends its rings at the scale it was given', () => {
    render(
      <RadarChart title="Fit" axes={AXES} max={22} series={[{ name: 'A', values: [9, 4, 6] }]} />,
    );
    const values = rings().map(Number);
    expect(values.at(-1)).toBe(22);
    expect(Math.max(...values)).toBe(22);
  });

  it('marks the best of the series on show, not one that is switched off', () => {
    render(
      <RadarChart
        title="Fit"
        axes={AXES}
        series={[
          { name: 'A', values: [9, 4, 6] },
          { name: 'B', values: [5, 4, 6] },
          { name: 'C', values: [2, 4, 6] },
        ]}
      />,
    );
    const a = $$('button').find((b) => b.textContent?.includes('A'));
    act(() => a?.click());
    act(() => host.querySelector<HTMLElement>('[data-axis="0"]')?.focus());
    const best = $$('.ui-radar-card span.font-semibold').map((s) => s.textContent);
    expect(best).toEqual(['5']);
  });
});

describe('ScatterChart', () => {
  it('draws identical points once each, without React losing count of them', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const same = { x: 2, y: 3 };
    render(
      <ScatterChart
        title="Visits"
        xLabel="Day"
        yLabel="Count"
        series={[{ name: 'A', points: [same, same, { x: 5, y: 1 }] }]}
      />,
    );
    expect($$('[data-dot]').length).toBe(3);
    expect(error).not.toHaveBeenCalled();
  });
});

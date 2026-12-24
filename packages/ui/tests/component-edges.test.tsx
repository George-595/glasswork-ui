// @vitest-environment jsdom
/* The edges of small components: a value at the end of a range, a list that got shorter, a
   right-to-left page, a parent that re-renders. One test per case that once went wrong. */
import { readFileSync } from 'node:fs';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Glass from '../src/glass/controls';
import {
  AgentOrb,
  Coverflow,
  FormField,
  FrostReveal,
  Input,
  LiveIsland,
  PhotoCropper,
  ProductTour,
  Select,
  Slider,
  StateTimeline,
  Tabs,
  TimeField,
  Toolbar,
} from '../src/index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  const proto = HTMLDialogElement.prototype as Partial<HTMLDialogElement>;
  proto.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  proto.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const render = (node: ReactNode) => act(() => root.render(node));
const $ = (sel: string) => host.querySelector(sel) as HTMLElement;
const $$ = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const pointer = (el: Element, type: string, x = 0, y = 0) =>
  act(() => {
    el.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }),
    );
  });
const key = (el: Element, k: string) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  });

describe('Slider ticks', () => {
  const labels = () => $$('.ui-slider-tick-labels > span');

  it('a fraction step reaches the end of the track, in tidy figures', () => {
    render(<Slider label="Gain" min={0} max={0.3} step={0.1} ticks tickLabels />);
    expect(labels().map((l) => l.textContent)).toEqual(['0', '0.1', '0.2', '0.3']);
  });

  it('a label sits under its own mark unless it is at the end of the track', () => {
    render(<Slider label="Gain" min={0} max={100} ticks={[25, 50, 75]} tickLabels />);
    expect(labels().map((l) => l.classList.contains('-translate-x-1/2'))).toEqual([
      true,
      true,
      true,
    ]);
    render(<Slider label="Gain" min={0} max={100} ticks={[0, 100]} tickLabels />);
    expect(labels().some((l) => l.classList.contains('-translate-x-1/2'))).toBe(false);
  });
});

describe('StateTimeline', () => {
  const HOUR = 3_600_000;
  const rows = [{ id: 'a', label: 'Laptop', detail: 'Study', slots: [true, false] }];
  const lastTick = () => $('.ui-state-timeline > div').lastElementChild?.textContent;

  it('says "now" only at the end of a record that runs to now', () => {
    const now = Date.now();
    render(<StateTimeline rows={rows} from={now - 24 * HOUR} to={now} />);
    expect(lastTick()).toBe('now');
    render(<StateTimeline rows={rows} from={now - 72 * HOUR} to={now - 48 * HOUR} />);
    expect(lastTick()).toMatch(/^\d\d:\d\d$/);
  });

  it('a row says its detail as well as its name', () => {
    render(<StateTimeline rows={rows} from={0} to={HOUR} />);
    expect($('li').getAttribute('aria-label')).toContain('Laptop, Study: ');
  });
});

describe('Tabs in a right-to-left page', () => {
  it('knows which edges have more tabs past them, and scrolls the right way', () => {
    const size = { clientWidth: 100, scrollWidth: 300 } as const;
    for (const [k, v] of Object.entries(size))
      vi.spyOn(HTMLElement.prototype, k as keyof typeof size, 'get').mockReturnValue(v);
    const tabs = ['a', 'b', 'c'].map((id) => ({ id, label: id, content: id }));
    render(
      <div dir="rtl" style={{ direction: 'rtl' }}>
        <Tabs tabs={tabs} label="Parts" />
      </div>,
    );
    const list = $('[role="tablist"]');
    const by = vi.fn<(o: ScrollToOptions) => void>();
    list.scrollBy = by as typeof list.scrollBy;
    const scrolledTo = (left: number) => {
      list.scrollLeft = left;
      act(() => {
        list.dispatchEvent(new Event('scroll'));
      });
      return $$('[data-edge]').map((b) => b.dataset.edge);
    };
    expect(scrolledTo(0)).toEqual(['end']);
    act(() => $('[data-edge="end"]').click());
    expect(by.mock.lastCall?.[0].left).toBeLessThan(0);
    expect(scrolledTo(-100)).toEqual(['start', 'end']);
    expect(scrolledTo(-200)).toEqual(['start']);
  });
});

describe('TimeField clock', () => {
  it('turns the hands the short way past twelve', () => {
    const minute = () => Number.parseFloat($$('.ui-clock-hand')[1]?.style.rotate ?? '');
    render(<TimeField label="Start" value="10:59" onValueChange={() => {}} />);
    expect(minute()).toBe(354);
    render(<TimeField label="Start" value="11:00" onValueChange={() => {}} />);
    expect(minute()).toBe(360);
    render(<TimeField label="Start" value="10:59" onValueChange={() => {}} />);
    expect(minute()).toBe(354);
  });
});

describe('Toolbar choice', () => {
  it('keeps a choice when the chosen one is pressed again', () => {
    const options = [
      { value: 'left', label: 'Left', icon: 'arrow-left' as const },
      { value: 'right', label: 'Right', icon: 'arrow-right' as const },
    ];
    render(
      <Toolbar
        label="Format"
        items={[{ type: 'choice', id: 'align', label: 'Align', options, defaultValue: 'left' }]}
      />,
    );
    const pressed = () => $$('[aria-pressed="true"], [aria-checked="true"]').length;
    expect(pressed()).toBe(1);
    act(() => $('[aria-pressed="true"], [aria-checked="true"]').click());
    expect(pressed()).toBe(1);
  });
});

describe('Select in a form', () => {
  it('sends the value, not the words in the box, and nothing when disabled', () => {
    const select = (disabled: boolean) => (
      <form>
        <Select
          name="size"
          native={false}
          options={[{ value: 'xl', label: 'Extra large' }]}
          value="xl"
          onValueChange={() => {}}
          aria-label="Size"
          disabled={disabled}
        />
      </form>
    );
    render(select(false));
    const sent = () => new FormData($('form') as HTMLFormElement).getAll('size');
    expect(sent()).toEqual(['xl']);
    render(select(true));
    expect(sent()).toEqual([]);
  });
});

describe('FormField', () => {
  it('labels a control that has an id of its own', () => {
    render(
      <FormField label="Name">
        <Input id="own" />
      </FormField>,
    );
    expect($('label').getAttribute('for')).toBe('own');
  });
});

describe('PhotoCropper', () => {
  it('names the handles of an edge and a corner in words', () => {
    render(
      <PhotoCropper src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="A cat" label="Crop" />,
    );
    const names = $$('[aria-label^="Resize from"]').map((h) => h.getAttribute('aria-label'));
    expect(names).toContain('Resize from the top edge');
    expect(names).toContain('Resize from the bottom right corner');
    expect(names.length).toBe(8);
  });
});

describe('liquid controls', () => {
  it("a button keeps the page's own style and pointer handlers", () => {
    const down = vi.fn<() => void>();
    const up = vi.fn<() => void>();
    render(
      <Glass.Button style={{ marginTop: 7 }} onPointerDown={down} onPointerUp={up}>
        Go
      </Glass.Button>,
    );
    const b = $('button');
    expect(b.style.marginTop).toBe('7px');
    pointer(b, 'pointerdown');
    expect(down).toHaveBeenCalledTimes(1);
    expect(b.dataset.pressed).toBe('');
    pointer(b, 'pointerup');
    expect(up).toHaveBeenCalledTimes(1);
    expect(b.dataset.pressed).toBeUndefined();
  });

  it('a row with nothing chosen can still be reached and moved by the keyboard', () => {
    const items = ['a', 'b', 'c'].map((value) => ({ value, label: value, icon: null }));
    const pick = vi.fn<(v: string) => void>();
    for (const Row of [Glass.SegmentedControl, Glass.TabBar]) {
      render(<Row items={items} value="" onValueChange={pick} aria-label="Row" />);
      const stops = $$('button').filter((b) => b.tabIndex === 0);
      expect(stops.map((b) => b.textContent)).toEqual(['a']);
      key(stops[0] as Element, 'ArrowRight');
      expect(pick).toHaveBeenLastCalledWith('a');
      key(stops[0] as Element, 'ArrowLeft');
      expect(pick).toHaveBeenLastCalledWith('c');
    }
  });

  it('the pressed slider thumb does not spring under reduced motion', () => {
    const css = readFileSync(`${import.meta.dirname}/../src/styles/liquid-controls.css`, 'utf8');
    const still = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(css)?.[1];
    // the pressed rule outranks the plain .ui-lq-lens one, so it is named itself
    expect(still).toContain('.ui-lq-slider[data-pressed] > .ui-lq-thumb');
  });
});

describe('AgentOrb', () => {
  it('announces a change of state when it shows a caption, once', () => {
    render(<AgentOrb label="Helper" state="idle" caption />);
    const status = $('[role="status"]');
    render(<AgentOrb label="Helper" state="thinking" caption />);
    expect($('[role="status"]')).toBe(status);
    expect(status.textContent).toContain('Thinking');
    expect(host.textContent?.match(/Thinking/g)?.length).toBe(1);
  });

  it('a captioned button says its state once', () => {
    render(<AgentOrb label="Helper" state="listening" caption onPress={() => {}} />);
    expect($('button').getAttribute('aria-label')).toBe('Helper: Listening');
    expect(host.textContent?.match(/Listening/g)?.length).toBe(1);
    expect($$('[role="status"]').length).toBe(0);
  });
});

describe('FrostReveal', () => {
  it('counts only the glass that was wiped, not a drag outside it', () => {
    render(
      <FrostReveal label="Balance">
        <b>£12</b>
      </FrostReveal>,
    );
    const glass = $('.ui-frost-glass');
    glass.setPointerCapture = () => {};
    vi.spyOn(glass, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 80, 80));
    pointer(glass, 'pointerdown', 5, 5);
    // one batch of moves: a render per move is slow in jsdom
    const wipe = (from: number) =>
      act(() => {
        for (let x = from; x < from + 60; x += 10)
          for (let y = 5; y < 80; y += 10) pointer(glass, 'pointermove', x, y);
      });
    wipe(-65);
    expect($('.ui-frost-glass')).not.toBeNull();
    wipe(5);
    expect($('.ui-frost-glass')).toBeNull();
  });
});

describe('Coverflow', () => {
  it('keeps a cover at the front when the list gets shorter', () => {
    const items = Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, title: `Cover ${i}` }));
    render(<Coverflow label="Work" items={items} defaultIndex={7} />);
    render(<Coverflow label="Work" items={items.slice(0, 2)} defaultIndex={7} />);
    expect($('[aria-current="true"]').getAttribute('aria-label')).toBe('Cover 1, 2 of 2');
    expect($$('[data-cover][tabindex="0"]').length).toBe(1);
  });
});

describe('LiveIsland', () => {
  it('measures itself when the first activity arrives after it mounted', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(120);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(40);
    render(<LiveIsland activities={[]} />);
    render(<LiveIsland activities={[{ id: 'a', title: 'Timer', icon: 'clock' }]} />);
    expect($('.ui-island-shell').style.width).toBe('120px');
  });
});

describe('ProductTour', () => {
  it('lights a target that arrives after its step opened, without taking focus', () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(10, 20, 100, 30),
    );
    const into = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const tour = (ready: boolean) => (
      <>
        {ready && <p id="late">Here</p>}
        <ProductTour
          open
          onClose={() => {}}
          steps={[{ title: 'One', target: '#late' }, { title: 'Two' }]}
        />
      </>
    );
    const scrim = () => $('.ui-tour path')?.getAttribute('d') ?? '';
    render(tour(false));
    const whole = scrim();
    const next = $$('button').find((b) => b.textContent === 'Next') as HTMLElement;
    act(() => next.focus());
    render(tour(true));
    expect(scrim()).not.toBe(whole);
    expect(document.activeElement).toBe(next);
    expect(into).not.toHaveBeenCalled();
  });

  it('leaves focus and the page alone when its parent re-renders with the same steps', () => {
    const into = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const tour = () => (
      <>
        <p id="spot">Here</p>
        <ProductTour
          open
          onClose={() => {}}
          steps={[
            { title: 'One', target: () => document.querySelector('#spot') },
            { title: 'Two', target: '#spot' },
          ]}
        />
      </>
    );
    render(tour());
    const next = $$('button').find((b) => b.textContent === 'Next') as HTMLElement;
    act(() => next.focus());
    into.mockClear();
    render(tour());
    expect(document.activeElement).toBe(next);
    expect(into).not.toHaveBeenCalled();
    act(() => next.click()); // another step still moves both
    expect(document.activeElement?.textContent).toBe('Two');
    expect(into).toHaveBeenCalledTimes(1);
  });
});

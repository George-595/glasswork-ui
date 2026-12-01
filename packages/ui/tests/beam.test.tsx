// @vitest-environment jsdom
/* BorderBeam and the opt-in mood sensor (src/effects/beam/). The detector is pure, so it is fed
   events with made-up times; the component is checked for its busy state, its layers and that
   sensing attaches nothing until asked. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BorderBeam } from '../src/effects/beam/BorderBeam';
import {
  CALM_MS,
  createMoodDetector,
  RAGE_CLICKS,
  RAGE_MS,
  RAGE_PX,
  REVERSAL_PX,
  REVERSALS,
  resetMood,
  useReaderMood,
} from '../src/effects/beam/mood';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('mood detector', () => {
  it('is steady to start with', () => {
    expect(createMoodDetector().mood(0)).toBe('steady');
  });

  it('three quick presses in one spot are rage clicks, and wear off', () => {
    const d = createMoodDetector();
    for (let i = 0; i < RAGE_CLICKS; i++) d.press(100, 100, i * 150);
    const last = (RAGE_CLICKS - 1) * 150;
    expect(d.mood(last)).toBe('strained');
    expect(d.mood(last + CALM_MS + 1)).toBe('steady');
  });

  it('slow presses, or presses far apart, are not', () => {
    const slow = createMoodDetector();
    for (let i = 0; i < RAGE_CLICKS; i++) slow.press(100, 100, i * (RAGE_MS + 50));
    expect(slow.mood(RAGE_CLICKS * (RAGE_MS + 50))).toBe('steady');

    const apart = createMoodDetector();
    for (let i = 0; i < RAGE_CLICKS; i++) apart.press(i * (RAGE_PX + 10), 100, i * 100);
    expect(apart.mood(400)).toBe('steady');
  });

  it('two failures close together are repeated errors; one is not', () => {
    const d = createMoodDetector();
    d.error(0);
    expect(d.mood(1)).toBe('steady');
    d.error(2000);
    expect(d.mood(2001)).toBe('strained');
  });

  it('hunting up and down the page counts; a trackpad wobble does not', () => {
    const hunt = createMoodDetector();
    let y = 0;
    let t = 0;
    hunt.scroll(y, t);
    for (let leg = 0; leg <= REVERSALS; leg++) {
      const dir = leg % 2 === 0 ? 1 : -1;
      for (let s = 0; s < 4; s++) {
        y += dir * REVERSAL_PX * 0.5;
        t += 50;
        hunt.scroll(y, t);
      }
    }
    expect(hunt.mood(t)).toBe('strained');

    const wobble = createMoodDetector();
    y = 500;
    t = 0;
    wobble.scroll(y, t);
    for (let i = 0; i < 40; i++) {
      t += 30;
      wobble.scroll(y + (i % 2 ? 2 : -2), t);
    }
    expect(wobble.mood(t)).toBe('steady');
  });

  it('history hops back and forth count', () => {
    const d = createMoodDetector();
    d.hop(0);
    d.hop(800);
    d.hop(1600);
    expect(d.mood(1600)).toBe('strained');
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
  resetMood();
  vi.restoreAllMocks();
});

describe('BorderBeam', () => {
  it('is busy while active, with a hidden beam layer on the edge', () => {
    act(() => root.render(<BorderBeam>Writing</BorderBeam>));
    const el = host.firstElementChild as HTMLElement;
    expect(el.getAttribute('aria-busy')).toBe('true');
    expect(el.dataset.beam).toBe('on');
    const beam = el.querySelector('.ui-beam');
    expect(beam?.getAttribute('aria-hidden')).toBe('true');
    expect(beam?.querySelector('.ui-beam-light')).not.toBeNull();
    expect(el.textContent).toBe('Writing');
  });

  it('is not busy when inactive', () => {
    act(() => root.render(<BorderBeam active={false}>Done</BorderBeam>));
    const el = host.firstElementChild as HTMLElement;
    expect(el.hasAttribute('aria-busy')).toBe(false);
    expect(el.dataset.beam).toBe('off');
  });

  it('takes a colour role and the card surface', () => {
    act(() => root.render(<BorderBeam surface color="var(--fg-muted)" />));
    const el = host.firstElementChild as HTMLElement;
    expect(el.style.getPropertyValue('--beam-c')).toBe('var(--fg-muted)');
    expect(el.className).toContain('ui-card');
  });

  it('a hand-set mood calms it', () => {
    act(() => root.render(<BorderBeam mood="strained" />));
    expect((host.firstElementChild as HTMLElement).dataset.mood).toBe('calm');
  });

  it('attaches no listeners unless sensing is asked for', () => {
    const add = vi.spyOn(window, 'addEventListener');
    act(() => root.render(<BorderBeam />));
    expect(add.mock.calls.some(([type]) => type === 'pointerdown')).toBe(false);
    act(() => root.render(<BorderBeam sense />));
    expect(add.mock.calls.some(([type]) => type === 'pointerdown')).toBe(true);
  });

  it('senses rage clicks on the page when asked', () => {
    let seen = '';
    function Probe() {
      seen = useReaderMood(true);
      return null;
    }
    act(() => root.render(<Probe />));
    expect(seen).toBe('steady');
    act(() => {
      for (let i = 0; i < RAGE_CLICKS; i++)
        window.dispatchEvent(new MouseEvent('pointerdown', { clientX: 10, clientY: 10 }));
    });
    expect(seen).toBe('strained');
  });
});

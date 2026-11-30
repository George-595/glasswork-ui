// @vitest-environment jsdom
/* HighlightedText, RecognisedTerms and FollowUps: the "what I understood" marks and the next
   questions under an answer (after highlight-input.vercel.app). Behaviour, and axe in every skin
   and mode (colour-contrast is off in jsdom; the colour gate holds it). */
import axe from 'axe-core';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FollowUps, HighlightedText, marksFrom, RecognisedTerms } from '../src/index';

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
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-skin');
});
const render = (node: ReactNode) => act(() => root.render(node));

describe('marksFrom', () => {
  it('finds each rule once, in reading order, without overlaps', () => {
    const text = 'Book a flat white for 4 on Saturday, nut-free';
    const marks = marksFrom(text, [
      { match: /saturday/i, tone: 'value', title: 'Day: $&' },
      { match: 'flat white' },
      { match: /flat/ }, // overlaps the first item: dropped
      { match: /\b\d+\b/, tone: 'value' },
      { match: /nut-free/, tone: 'positive' },
      { match: /sunday/ }, // no match
    ]);
    expect(marks.map((m) => text.slice(m.start, m.end))).toEqual([
      'flat white',
      '4',
      'Saturday',
      'nut-free',
    ]);
    expect(marks[2]).toMatchObject({ tone: 'value', title: 'Day: Saturday' });
    expect(marks[0]?.tone).toBe('entity');
  });

  it('treats a string rule literally and ignores a global flag', () => {
    expect(marksFrom('a+b a+b', [{ match: 'a+b' }])).toEqual([
      { start: 0, end: 3, tone: 'entity' },
    ]);
    expect(marksFrom('xx yy', [{ match: /yy/g }])[0]?.start).toBe(3);
  });
});

describe('HighlightedText', () => {
  it('keeps every character and marks the parts in place', () => {
    const text = 'Is the flat white strong on Saturday?';
    render(
      <HighlightedText
        text={text}
        marks={marksFrom(text, [
          { match: 'flat white', title: 'Item' },
          { match: 'Saturday', tone: 'value' },
        ])}
      />,
    );
    expect(host.textContent).toBe(text);
    const marks = Array.from(host.querySelectorAll('mark'));
    expect(marks.map((m) => [m.textContent, m.dataset.tone])).toEqual([
      ['flat white', 'entity'],
      ['Saturday', 'value'],
    ]);
    expect(marks[0]?.title).toBe('Item');
  });

  it('leaves out-of-range and overlapping marks plain', () => {
    render(
      <HighlightedText
        text="hello world"
        marks={[
          { start: 0, end: 5 },
          { start: 3, end: 8 },
          { start: 6, end: 40 },
        ]}
      />,
    );
    expect(host.textContent).toBe('hello world');
    expect(host.querySelectorAll('mark')).toHaveLength(1);
  });
});

describe('RecognisedTerms', () => {
  it('shows the lead-in only when something is understood, and announces politely', () => {
    render(<RecognisedTerms terms={[]} />);
    expect(host.textContent).toBe('');
    render(
      <RecognisedTerms
        terms={[
          { key: 'a', label: 'Vegan', tone: 'positive' },
          { key: 'b', label: '4 people', tone: 'value' },
        ]}
      />,
    );
    expect(host.textContent).toBe('Understood:Vegan4 people');
    expect(host.firstElementChild?.getAttribute('aria-live')).toBe('polite');
  });
});

describe('FollowUps', () => {
  it('sends the picked question and renders nothing when empty', () => {
    const onPick = vi.fn<(question: string) => void>();
    render(<FollowUps items={['Where can I park?', 'Are you open now?']} onPick={onPick} />);
    const buttons = Array.from(host.querySelectorAll('button'));
    expect(buttons.map((b) => b.textContent)).toEqual(['Where can I park?', 'Are you open now?']);
    act(() => buttons[1]?.click());
    expect(onPick).toHaveBeenCalledWith('Are you open now?');
    expect(host.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe(
      'Suggested questions',
    );
    render(<FollowUps items={[]} onPick={onPick} />);
    expect(host.innerHTML).toBe('');
  });

  it('does nothing while disabled', () => {
    const onPick = vi.fn<(question: string) => void>();
    render(<FollowUps items={['Again']} onPick={onPick} disabled />);
    act(() => host.querySelector('button')?.click());
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe('axe: marks and follow-ups, every skin and mode', () => {
  for (const skin of ['enterprise', 'glass'] as const) {
    for (const mode of ['light', 'dark'] as const) {
      it(`${skin} · ${mode}`, async () => {
        document.documentElement.setAttribute('data-skin', skin);
        document.documentElement.setAttribute('data-theme', mode);
        const text = 'Vegan brunch for 4 on Saturday';
        render(
          <main>
            <h1>Ask</h1>
            <p>
              <HighlightedText
                text={text}
                marks={marksFrom(text, [
                  { match: 'Vegan', tone: 'positive' },
                  { match: 'Saturday', tone: 'value' },
                  { match: 'brunch' },
                ])}
              />
            </p>
            <RecognisedTerms terms={[{ key: 'v', label: 'Vegan', tone: 'positive' }]} />
            <FollowUps items={['Where can I park?']} onPick={() => {}} />
            <FollowUps items={['Disabled one']} onPick={() => {}} disabled label="Later" />
          </main>,
        );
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

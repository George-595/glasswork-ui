import { describe, expect, it } from 'vitest';
import { formatViolations, runAxe } from '~/test/axe';
import { changeValue, click, getByRole } from '~/test/dom';
import { flush, render } from '~/test/render';
import GraphChatPage from './GraphChatPage';

// A Saturday, so "open now" and bookings are the same on every run.
const now = () => new Date('2026-11-28T10:00:00Z');
const button = (name: string | RegExp) => getByRole(document.body, 'button', name);
const text = () => document.body.textContent ?? '';

describe('GraphChatPage', () => {
  it('starts with the starter questions and an empty explanation', async () => {
    await render(<GraphChatPage now={now} />);
    expect(button("Anything vegan that's nut-free?")).toBeTruthy();
    expect(text()).toContain('Ask something and this shows the graph query');
  });

  it('answers a starter with cards, the query behind it and follow-ups', async () => {
    await render(<GraphChatPage now={now} />);
    await click(button("Anything vegan that's nut-free?"));
    expect(text()).toContain('Coconut flapjack');
    const thread = getByRole(document.body, 'log', 'Chat with Larch & Loaf');
    expect(thread.textContent).not.toContain('Vegan banana bread');
    expect(text()).toContain('find_items');
    expect(text()).toContain('Checked against the graph');
    expect(getByRole(document.body, 'group', 'Ask next')).toBeTruthy();
    expect(text()).toContain("Owner's question log");
  });

  it('marks what it recognises while the question is typed', async () => {
    await render(<GraphChatPage now={now} />);
    await changeValue(
      getByRole(document.body, 'textbox', 'Ask Larch & Loaf'),
      'Table for 4 on Saturday',
    );
    expect(text()).toContain('4 people');
    expect(text()).toContain('Saturday');
  });

  it('asks before holding a table', async () => {
    await render(<GraphChatPage now={now} />);
    await click(button('Book a table for 4 on Saturday'));
    await click(button('13:30'));
    expect(text()).toContain('Nothing is booked until you say yes.');
    await click(button('Hold table'));
    expect(text()).toContain('nothing was sent');
  });
});

describe('a11y Graph chat page', () => {
  for (const skin of ['enterprise', 'glass'] as const) {
    for (const mode of ['dark', 'light'] as const) {
      it(`${skin} · ${mode} · empty`, async () => {
        await render(<GraphChatPage now={now} />, { skin, mode });
        await flush();
        expect(formatViolations(await runAxe())).toBe('');
      });

      it(`${skin} · ${mode} · with an answer`, async () => {
        await render(<GraphChatPage now={now} />, { skin, mode });
        await click(button('Flat white or oat latte, which is stronger?'));
        await flush();
        expect(formatViolations(await runAxe())).toBe('');
      });
    }
  }
});

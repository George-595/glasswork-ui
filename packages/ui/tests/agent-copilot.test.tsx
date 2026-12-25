// @vitest-environment jsdom
/* AgentCopilot's typed box: shown only with `onPrompt`, and a request it cannot turn into steps
   says so and changes nothing. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentCopilot } from '../src';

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
});

const type = (input: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('AgentCopilot typed box', () => {
  it('has no box without onPrompt', () => {
    act(() => root.render(<AgentCopilot plans={[]} />));
    expect(host.querySelector('input')).toBeNull();
  });

  it('asks onPrompt and says when it could not work the words out', async () => {
    const onPrompt = vi.fn<(text: string) => null>(() => null);
    act(() => root.render(<AgentCopilot plans={[]} onPrompt={onPrompt} />));
    const input = host.querySelector('input') as HTMLInputElement;
    act(() => type(input, 'something odd'));
    await act(async () => {
      host.querySelector('form')?.requestSubmit();
    });
    expect(onPrompt).toHaveBeenCalledWith('something odd');
    expect(host.textContent).toContain('I couldn\'t work out "something odd"');
    expect(host.textContent).toContain('Nothing changed');
  });

  it('takes one request at a time while an answer is on its way', async () => {
    let answer: (v: null) => void = () => {};
    const onPrompt = vi.fn<(text: string) => Promise<null>>(
      () =>
        new Promise((r) => {
          answer = r;
        }),
    );
    const plan = { id: 'p', prompt: 'Tidy up', steps: [{ ref: 'Nothing here', action: 'press' }] };
    act(() => root.render(<AgentCopilot plans={[plan]} onPrompt={onPrompt} />));
    const input = host.querySelector('input') as HTMLInputElement;
    act(() => type(input, 'something odd'));
    await act(async () => {
      input.focus();
      host.querySelector('form')?.requestSubmit();
      host.querySelector('form')?.requestSubmit();
    });
    expect(onPrompt).toHaveBeenCalledTimes(1);
    const chip = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Tidy up');
    expect(chip?.disabled).toBe(true);
    await act(async () => answer(null));
    expect(host.textContent).toContain('I couldn\'t work out "something odd"');
    expect(chip?.disabled).toBe(false);
    expect(document.activeElement).toBe(input);
    await act(async () => {
      host.querySelector('form')?.requestSubmit();
    });
    expect(onPrompt).toHaveBeenCalledTimes(2);
  });

  it('says the request failed, not that the words were unclear, when onPrompt rejects', async () => {
    const onPrompt = async () => {
      throw new Error('offline');
    };
    act(() => root.render(<AgentCopilot plans={[]} onPrompt={onPrompt} />));
    act(() => type(host.querySelector('input') as HTMLInputElement, 'dim the lights'));
    await act(async () => {
      host.querySelector('form')?.requestSubmit();
    });
    expect(host.textContent).toContain('Something went wrong with "dim the lights"');
    expect(host.textContent).toContain('Nothing changed. Try again');
    expect(host.textContent).not.toContain('work out');
  });
});

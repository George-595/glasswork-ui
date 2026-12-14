// @vitest-environment jsdom
/* The page scrolls again after a Sheet hands over to a Dialog (Furniture Friends, 14 Dec 2026:
   on a phone, People > a person > Suspend > confirm, and the page would not scroll any more).
   The Sheet (UI SDK) and the Dialog (the kit) each lock the page while open. They used to
   share the root's inline `overflow`: the Dialog opened while the closing Sheet still held
   the lock, saved its "hidden" as the value to put back, and put it back after both closed. */
import { act, type ReactNode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfirmDialog, Sheet } from '../src';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  // a real browser plays the Sheet's exit: its lock outlives the moment the Dialog opens
  (Element.prototype as { getAnimations?: () => unknown[] }).getAnimations = () => [
    { finished: new Promise((r) => setTimeout(r, 120)), timeline: null },
  ];
  const dlg = HTMLDialogElement.prototype as Partial<HTMLDialogElement>;
  dlg.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  dlg.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const render = (node: ReactNode) => act(() => root.render(node));
const settle = () => act(() => new Promise((r) => setTimeout(r, 400)));
/** Whether anything still stops the page scrolling. */
function pageLocked(): boolean {
  const html = document.documentElement;
  const body = document.body;
  return (
    html.style.overflow === 'hidden' ||
    body.style.overflow === 'hidden' ||
    html.hasAttribute('data-ui-scroll-lock')
  );
}

const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name);

function Flow() {
  const [sheet, setSheet] = useState(false);
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setSheet(true)}>
        Pick
      </button>
      <Sheet open={sheet} onOpenChange={setSheet} title="Ann" description="d">
        {/* the People screen's Suspend: close the sheet and open the confirm in one update */}
        <button
          type="button"
          onClick={() => {
            setSheet(false);
            setConfirm(true);
          }}
        >
          Act
        </button>
      </Sheet>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Suspend Ann?"
        confirmLabel="Suspend"
        onConfirm={async () => {}}
      />
    </>
  );
}

describe('page scroll lock', () => {
  it('lets the page scroll again after a Sheet hands over to a Dialog that then closes', async () => {
    render(<Flow />);
    act(() => button('Pick')?.click());
    await settle();
    expect(pageLocked()).toBe(true);
    act(() => button('Act')?.click());
    await settle();
    expect(pageLocked()).toBe(true); // the confirm is up
    await act(async () => button('Suspend')?.click());
    await settle();
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(pageLocked()).toBe(false);
  });
});

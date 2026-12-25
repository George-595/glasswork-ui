// @vitest-environment jsdom
/* The boards a person moves things on: Kanban by pointer and keyboard, and the week scheduler. */
import { act, type ReactNode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Kanban, type KanbanColumn, type ScheduleEvent, WeekScheduler } from '../src/index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('min-width'),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  Element.prototype.setPointerCapture = () => {};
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
const key = (el: Element, k: string) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  });
const pointer = (el: Element, type: string, x: number, y: number) =>
  act(() => {
    el.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }),
    );
  });
const said = () => host.querySelector('[aria-live]')?.textContent ?? '';

describe('Kanban', () => {
  const COLUMNS: KanbanColumn[] = [
    {
      id: 'todo',
      title: 'To do',
      cards: [
        { id: 'a', title: 'Fix login', due: 'Mon', progress: 0.2 },
        { id: 'b', title: 'Write notes' },
      ],
    },
    { id: 'done', title: 'Done', cards: [] },
  ];
  const card = (id: string) => host.querySelector<HTMLElement>(`[data-card-id="${id}"]`);
  const order = () =>
    [...host.querySelectorAll('[data-kanban-list]')].map((l) =>
      [...l.querySelectorAll<HTMLElement>('[data-card-id]')].map((c) => c.dataset.cardId).join(''),
    );

  it('shows a card changed by the app without a new title: its date, tag, person and progress', () => {
    render(<Kanban label="Sprint" columns={COLUMNS} />);
    const change = (patch: object) =>
      COLUMNS.map((c) => ({
        ...c,
        cards: c.cards.map((k) => (k.id === 'a' ? { ...k, ...patch } : k)),
      }));
    render(<Kanban label="Sprint" columns={change({ due: 'Fri' })} />);
    expect(card('a')?.textContent).toContain('Fri');
    render(<Kanban label="Sprint" columns={change({ tag: { label: 'Bug', tone: 1 } })} />);
    expect(card('a')?.textContent).toContain('Bug');
    render(<Kanban label="Sprint" columns={change({ assignee: { initials: 'ZQ' } })} />);
    expect(card('a')?.textContent).toContain('ZQ');
    render(<Kanban label="Sprint" columns={change({ progress: 0.9 })} />);
    expect(card('a')?.innerHTML).toContain('90%');
  });

  it('puts a card carried by the arrow keys back when focus moves away, and tells the app nothing', () => {
    // an app may act on a drop at once (approve a rule): only Space or Enter is a drop
    const onChange = vi.fn<(c: KanbanColumn[]) => void>();
    render(<Kanban label="Sprint" columns={COLUMNS} onChange={onChange} />);
    act(() => card('a')?.focus());
    key(card('a') as Element, ' ');
    key(card('a') as Element, 'ArrowRight');
    expect(order()).toEqual(['b', 'a']);
    act(() => card('a')?.focus());
    act(() => card('a')?.blur());
    expect(onChange).not.toHaveBeenCalled();
    expect(order()).toEqual(['ab', '']);
    expect(said()).toContain('Put Fix login back');
  });

  it('says nothing to the app when a card is picked up and left where it was', () => {
    const onChange = vi.fn<(c: KanbanColumn[]) => void>();
    render(<Kanban label="Sprint" columns={COLUMNS} onChange={onChange} />);
    act(() => card('a')?.focus());
    key(card('a') as Element, ' ');
    act(() => card('a')?.blur());
    expect(onChange).not.toHaveBeenCalled();
  });

  const lift = () => {
    // the lists have no layout in jsdom: "Done" is where x is over 300
    host.querySelectorAll('[data-kanban-list]').forEach((l, i) => {
      vi.spyOn(l, 'getBoundingClientRect').mockReturnValue(new DOMRect(i * 300, 0, 290, 400));
    });
    const el = card('a') as Element;
    pointer(el, 'pointerdown', 10, 10);
    pointer(el, 'pointermove', 20, 10);
    pointer(el, 'pointermove', 400, 10);
    expect(host.querySelector('.ui-kanban-ghost')).not.toBeNull();
    return el;
  };

  it('Escape puts a card being dragged back', () => {
    const onChange = vi.fn<(c: KanbanColumn[]) => void>();
    render(<Kanban label="Sprint" columns={COLUMNS} onChange={onChange} />);
    const el = lift();
    key(document.body, 'Escape');
    expect(host.querySelector('.ui-kanban-ghost')).toBeNull();
    pointer(el, 'pointermove', 410, 10);
    pointer(el, 'pointerup', 410, 10);
    expect(onChange).not.toHaveBeenCalled();
    expect(order()).toEqual(['ab', '']);
    expect(said()).toContain('Put Fix login back');
  });

  it('a drag the browser takes away puts the card back, and a real drop still lands', () => {
    const onChange = vi.fn<(c: KanbanColumn[]) => void>();
    render(<Kanban label="Sprint" columns={COLUMNS} onChange={onChange} />);
    pointer(lift(), 'pointercancel', 0, 0);
    expect(onChange).not.toHaveBeenCalled();
    expect(order()).toEqual(['ab', '']);
    pointer(lift(), 'pointerup', 400, 10);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(order()).toEqual(['b', 'a']);
  });
});

describe('WeekScheduler', () => {
  const DAYS = [
    { name: 'Mon', date: 1 },
    { name: 'Tue', date: 2 },
  ];
  const EVENT: ScheduleEvent = { id: 'e', title: 'Review', day: 0, start: 480, end: 540 };
  const block = () => host.querySelector('[data-event-id="e"]') as HTMLElement;
  const week = (events: ScheduleEvent[], onChange = vi.fn<(e: ScheduleEvent[]) => void>()) => {
    render(<WeekScheduler label="Week" days={DAYS} events={events} onChange={onChange} />);
    return onChange;
  };

  it('shows a new place or description from the app', () => {
    week([EVENT]);
    week([{ ...EVENT, where: 'Room 2', detail: 'Bring notes' }]);
    expect(block().getAttribute('aria-label')).toContain('Room 2');
    act(() => block().click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Bring notes');
  });

  it('an arrow key at the edge of the board is not a change', () => {
    const onChange = week([EVENT]);
    key(block(), 'ArrowUp');
    key(block(), 'ArrowLeft');
    expect(onChange).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain('Undo');
    key(block(), 'ArrowDown');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('keeps Undo when the app hands the change straight back, and drops it for other events', () => {
    function App({ from }: { from: ScheduleEvent[] }) {
      const [events, setEvents] = useState(from);
      return <WeekScheduler label="Week" days={DAYS} events={events} onChange={setEvents} />;
    }
    render(<App from={[EVENT]} />);
    const undo = () =>
      [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Undo'));
    key(block(), 'ArrowDown');
    key(block(), 'ArrowDown');
    expect(block().getAttribute('aria-label')).toContain('08:30');
    act(() => undo()?.click());
    expect(block().getAttribute('aria-label')).toContain('08:15');
    act(() => undo()?.click());
    expect(block().getAttribute('aria-label')).toContain('08:00');
    expect(undo()).toBeUndefined();

    week([EVENT]);
    key(block(), 'ArrowDown');
    expect(undo()).toBeDefined();
    week([{ ...EVENT, title: 'Another' }]);
    expect(undo()).toBeUndefined();
  });

  it('opens on the first tap after a drag that ended with no click', () => {
    week([EVENT]);
    const drag = () => {
      pointer(block(), 'pointerdown', 10, 10);
      pointer(block(), 'pointermove', 10, 90);
      pointer(block(), 'pointerup', 10, 90);
    };
    drag();
    pointer(block(), 'pointerdown', 10, 10);
    pointer(block(), 'pointerup', 10, 10);
    act(() => block().click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    act(() => block().click());
    drag();
    act(() => block().click()); // the click that ends a drag still opens nothing
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

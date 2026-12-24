import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type Ref,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../components/button';
import { useMinWidth } from '../components/layout/useMinWidth';
import { Icon } from '../icons/Icon';
import { cn } from '../lib/cn';
import { playSound } from '../sound';

/* WeekScheduler — a working week as a time grid, for booking and moving things in time.

   Pointer: drag an event to move it (to another time or another day), drag its bottom edge to
   change its length, and drag down an empty column to make a new event. Everything snaps to
   `snap` minutes (15 by default); while dragging, the event shows its new times live.

   Keyboard: each event is a button. Up/Down move it by one snap, Left/Right by a day,
   Shift+Up/Down shorten or lengthen it. Each change is said ("Design review, Tuesday 10:15 to
   11:00"), and the instructions are the event's description. Making an event by keyboard is
   the app's own form (onCreate with no times), since a grid is no place to type a title.
   Ctrl/Cmd+Z, or the Undo button that appears after a change, puts the last change back.

   Tap: a tap or click on an event (or Enter on it) opens a small card with its full name, day,
   time, where and `detail`, so a name cut short on a phone can always be read. Esc, the close
   button or a tap elsewhere shuts it.

   Read only: with no `onChange`, nothing can be dragged, resized or drawn, and a finger on an
   event scrolls the page as normal. A board of things that run by themselves stays put.

   The look: events are soft tinted blocks in the chart colours with a stronger edge on the
   leading side; overlapping events sit side by side; today's date is a brand pill and a "now"
   line with a dot crosses today's column. */
export interface ScheduleEvent {
  id: string;
  title: string;
  /** 0 = the first day shown. */
  day: number;
  /** Minutes after midnight. */
  start: number;
  end: number;
  tone?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  where?: string;
  /** A sentence or two on what it is, shown when the event is tapped. */
  detail?: string;
}

export interface WeekSchedulerProps {
  events: readonly ScheduleEvent[];
  onChange?: (events: ScheduleEvent[]) => void;
  /** Day names and dates, left to right: [{ name: 'Mon', date: 24 }]. */
  days: readonly { name: string; date: number }[];
  /** The index of today in `days`, for the highlight and the now line. */
  today?: number;
  /** Minutes after midnight for the now line. */
  now?: number;
  /** First and last hour shown. Default [8, 18]. */
  hours?: readonly [number, number];
  snap?: number;
  label: string;
  /** Called when a new event is drawn; return it (with a title) to add it. Needs `onChange`. */
  onCreate?: (draft: Omit<ScheduleEvent, 'id' | 'title'>) => ScheduleEvent | null;
  className?: string;
}

const HOUR_PX = 56;
const TINT = {
  1: 'bg-chart-1',
  2: 'bg-chart-2',
  3: 'bg-chart-3',
  4: 'bg-chart-4',
  5: 'bg-chart-5',
  6: 'bg-chart-6',
  7: 'bg-chart-7',
  8: 'bg-chart-8',
} as const;

export const clockOf = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.round(m % 60)).padStart(2, '0')}`;

/** Side-by-side lanes for overlapping events in one day. */
function lanes(events: readonly ScheduleEvent[]) {
  const out = new Map<string, { lane: number; of: number }>();
  const sorted = [...events].sort((a, b) => a.start - b.start || b.end - a.end);
  let group: ScheduleEvent[] = [];
  let groupEnd = -1;
  const flush = () => {
    const ends: number[] = [];
    const placed = group.map((e) => {
      let lane = ends.findIndex((end) => end <= e.start);
      if (lane < 0) lane = ends.length;
      ends[lane] = e.end;
      return { e, lane };
    });
    for (const p of placed) out.set(p.e.id, { lane: p.lane, of: ends.length });
    group = [];
  };
  for (const e of sorted) {
    if (e.start >= groupEnd && group.length) flush();
    group.push(e);
    groupEnd = Math.max(groupEnd, e.end);
  }
  if (group.length) flush();
  return out;
}

type Drag =
  | { kind: 'move'; id: string; y0: number; x0: number; start: number; day: number; len: number }
  | { kind: 'size'; id: string; y0: number; end: number; start: number }
  | { kind: 'new'; day: number; from: number; to: number };

interface Bounds {
  h0: number;
  h1: number;
  snap: number;
  dayCount: number;
}

/** What an arrow key does to a focused event: Up and Down move it by `snap` minutes (with
    Shift, change its length), Left and Right move it a day. Null for any other key. */
function keyChange(
  e: { key: string; shiftKey: boolean },
  len: number,
  { h0, h1, snap, dayCount }: Bounds,
): ((x: ScheduleEvent) => ScheduleEvent) | null {
  const clamp = (m: number) => Math.max(h0 * 60, Math.min(h1 * 60, m));
  if (e.shiftKey && e.key === 'ArrowDown') return (x) => ({ ...x, end: clamp(x.end + snap) });
  if (e.shiftKey && e.key === 'ArrowUp')
    return (x) => ({ ...x, end: Math.max(x.start + snap, x.end - snap) });
  switch (e.key) {
    case 'ArrowDown':
      return (x) => ({
        ...x,
        start: Math.min(h1 * 60 - len, x.start + snap),
        end: Math.min(h1 * 60, x.end + snap),
      });
    case 'ArrowUp':
      return (x) => ({
        ...x,
        start: Math.max(h0 * 60, x.start - snap),
        end: Math.max(h0 * 60 + len, x.end - snap),
      });
    case 'ArrowLeft':
      return (x) => ({ ...x, day: Math.max(0, x.day - 1) });
    case 'ArrowRight':
      return (x) => ({ ...x, day: Math.min(dayCount - 1, x.day + 1) });
    default:
      return null;
  }
}

function DayHead({ name, date, today }: { name: string; date: number; today: boolean }) {
  return (
    <div className="flex flex-col items-center gap-0.5 py-2">
      <span className="text-[13px] font-semibold text-fg-muted">{name}</span>
      <span
        className={cn(
          'inline-flex size-8 items-center justify-center rounded-full text-[15px] font-semibold tabular-nums',
          today ? 'bg-brand text-on-primary' : 'text-fg',
        )}
      >
        {date}
      </span>
    </div>
  );
}

/** One event on its day: a button that drags (Enter opens its card), with a handle to resize. */
function EventBlock({
  ev,
  dayName,
  lane: l,
  top,
  height,
  helpId,
  editable,
  open,
  moving,
  onMoveStart,
  onSizeStart,
  onKeyDown,
  onClick,
}: {
  ev: ScheduleEvent;
  dayName: string;
  lane: { lane: number; of: number };
  top: number;
  height: number;
  helpId: string;
  editable: boolean;
  open: boolean;
  moving: boolean;
  onMoveStart: (e: ReactPointerEvent<HTMLElement>) => void;
  onSizeStart: (e: ReactPointerEvent<HTMLElement>) => void;
  onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-event-id={ev.id}
      aria-describedby={helpId}
      aria-label={`${ev.title} ${clockOf(ev.start)}–${clockOf(ev.end)}, ${dayName}${ev.where ? `, ${ev.where}` : ''}`}
      aria-expanded={open}
      onPointerDown={onMoveStart}
      onKeyDown={onKeyDown}
      onClick={onClick}
      className={cn(
        'ui-week-event group/ev absolute flex pointer-coarse:min-h-12 flex-col overflow-hidden rounded-md border-0 p-0 text-start outline-none focus-visible:z-20 focus-visible:[box-shadow:var(--ring)]',
        editable ? 'cursor-grab touch-none active:cursor-grabbing' : 'cursor-pointer',
        open && 'z-20 [box-shadow:var(--ring)]',
        moving
          ? 'z-30 [box-shadow:var(--elev-3)]'
          : 'z-10 transition-[top,height] duration-(--dur-base) ease-(--ease-out) motion-reduce:transition-none',
      )}
      style={{
        top,
        height,
        insetInlineStart: `calc(${(l.lane / l.of) * 100}% + 2px)`,
        width: `calc(${100 / l.of}% - 4px)`,
      }}
    >
      <span aria-hidden="true" className={cn('absolute inset-0 opacity-25', TINT[ev.tone ?? 1])} />
      <span
        aria-hidden="true"
        className={cn('absolute inset-y-0 start-0 w-[3px]', TINT[ev.tone ?? 1])}
      />
      <span className="relative flex min-w-0 flex-col px-2 py-1 ps-2.5">
        <span className="truncate text-[13px] leading-tight font-semibold text-fg">{ev.title}</span>
        {/* a block under 45 minutes has room for its name only: the time is in its label */}
        {ev.end - ev.start >= 45 && (
          <span className="truncate text-[13px] leading-tight text-fg-muted tabular-nums">
            {' '}
            {clockOf(ev.start)}–{clockOf(ev.end)}
          </span>
        )}
      </span>
      {editable && (
        <span
          aria-hidden="true"
          onPointerDown={onSizeStart}
          className="absolute inset-x-0 bottom-0 flex h-2 cursor-ns-resize items-center justify-center opacity-0 group-hover/ev:opacity-100"
        >
          <span className="h-0.5 w-6 rounded-pill bg-fg-muted" />
        </span>
      )}
    </button>
  );
}

/** What an event is, in a card by it (wide) or at the foot of the screen (a phone). */
function EventCard({
  ref,
  ev,
  day,
  wide,
  fromEnd,
  place,
  onClose,
}: {
  ref: Ref<HTMLDivElement>;
  ev: ScheduleEvent;
  day: { name: string; date: number };
  wide: boolean;
  fromEnd: boolean;
  place: CSSProperties | undefined;
  onClose: () => void;
}) {
  const body = (
    <div
      ref={ref}
      role="dialog"
      aria-label={ev.title}
      className={cn(
        'ui-week-card z-40 flex flex-col gap-1 rounded-lg border border-solid border-border bg-raised p-3 text-start [box-shadow:var(--elev-3)] glass-chrome',
        // a phone's week scrolls sideways, so the card sits at the foot of the
        // screen instead, where it is always whole
        wide
          ? cn('absolute w-60', fromEnd ? 'end-0.5' : 'start-0.5')
          : 'fixed inset-x-4 bottom-4 z-[60]',
      )}
      style={place}
    >
      <div className="flex items-start gap-2">
        <span
          aria-hidden="true"
          className={cn('mt-1 size-2.5 shrink-0 rounded-full', TINT[ev.tone ?? 1])}
        />
        <span className="min-w-0 flex-1 text-[15px] leading-snug font-semibold text-fg">
          {ev.title}
        </span>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="-me-1 -mt-1 inline-flex size-7 pointer-coarse:size-12 pointer-coarse:-me-2.5 pointer-coarse:-mt-2.5 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-fg-muted outline-none hover:bg-hover hover:text-fg focus-visible:[box-shadow:var(--ring)]"
        >
          <Icon name="x" size={14} />
        </button>
      </div>
      <span className="text-[13px] text-fg-muted tabular-nums">
        {day.name} {day.date}, {clockOf(ev.start)}–{clockOf(ev.end)}
      </span>
      {ev.where && <span className="text-[13px] text-fg-muted">{ev.where}</span>}
      {ev.detail && <p className="m-0 pt-1 text-[13px] leading-snug text-fg">{ev.detail}</p>}
    </div>
  );
  return wide || typeof document === 'undefined' ? body : createPortal(body, document.body);
}

function focusEvent(grid: RefObject<HTMLDivElement | null>, id: string) {
  grid.current?.querySelector<HTMLButtonElement>(`[data-event-id="${CSS.escape(id)}"]`)?.focus();
}

// below the event, or above it near the bottom of the day; it opens towards the middle of the
// week so it stays on the board
function cardPlace(ev: ScheduleEvent, h0: number, h1: number) {
  const px = HOUR_PX / 60;
  return ev.end - h0 * 60 < (h1 - h0) * 60 - 150
    ? { top: (ev.end - h0 * 60) * px + 4 }
    : { bottom: (h1 * 60 - ev.start) * px + 4 };
}

/* Everything the board shows of its events, to tell a change from the same events again. */
const drawnOf = (events: readonly ScheduleEvent[]) =>
  JSON.stringify(
    events.map((e) => [e.id, e.day, e.start, e.end, e.title, e.tone, e.where, e.detail]),
  );

/** The board's own copy of the events, with undo and a spoken summary of the last change. */
function useBoard(
  events: readonly ScheduleEvent[],
  days: WeekSchedulerProps['days'],
  onChange: WeekSchedulerProps['onChange'],
) {
  const [list, setList] = useState<ScheduleEvent[]>(() => [...events]);
  const [history, setHistory] = useState<ScheduleEvent[][]>([]);
  const [said, setSaid] = useState('');
  // new events from the app (a filter, a save) replace the board; compared by content, since an
  // app may build a fresh array on every render
  const signature = drawnOf(events);
  const [seen, setSeen] = useState(signature);
  if (seen !== signature) {
    setSeen(signature);
    setList([...events]);
    // an app that keeps the events hands each change straight back: that is not news, and what
    // came before it can still be undone
    if (signature !== drawnOf(list)) setHistory([]);
  }
  const commit = (next: ScheduleEvent[], e?: ScheduleEvent) => {
    setHistory((h) => [...h.slice(-19), list]);
    setList(next);
    onChange?.(next);
    if (e)
      setSaid(`${e.title}, ${days[e.day]?.name ?? ''} ${clockOf(e.start)} to ${clockOf(e.end)}`);
  };
  const undo = () => {
    const prev = history[history.length - 1];
    if (!prev) return;
    setHistory((h) => h.slice(0, -1));
    setList(prev);
    onChange?.(prev);
    setSaid('Change undone');
    playSound('tick');
  };
  return { list, history, said, commit, undo };
}

/** The open card closes on Esc (focus back on its event) or a press anywhere outside it. */
function useCardDismiss(
  openId: string | null,
  setOpenId: (id: string | null) => void,
  card: RefObject<HTMLDivElement | null>,
  grid: RefObject<HTMLDivElement | null>,
) {
  useEffect(() => {
    if (openId === null) return;
    const onDoc = (e: PointerEvent) => {
      const t = e.target as Node;
      if (card.current?.contains(t)) return;
      if ((t as Element).closest?.(`[data-event-id="${CSS.escape(openId)}"]`)) return;
      setOpenId(null);
    };
    const onEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpenId(null);
      focusEvent(grid, openId);
    };
    document.addEventListener('pointerdown', onDoc);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('pointerdown', onDoc);
      document.removeEventListener('keydown', onEsc);
    };
  }, [openId, setOpenId, card, grid]);
}

function HourLines({ marks, h0 }: { marks: number[]; h0: number }) {
  return marks
    .slice(0, -1)
    .map((h) => (
      <span
        key={h}
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 border-0 border-t border-solid border-border-subtle"
        style={{ top: (h - h0) * HOUR_PX }}
      />
    ));
}

/** The event being drawn by dragging down an empty part of a day. */
function NewGhost({ from, to, h0 }: { from: number; to: number; h0: number }) {
  const px = HOUR_PX / 60;
  const a = Math.min(from, to);
  const b = Math.max(from, to);
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0.5 z-20 flex flex-col rounded-md border-2 border-dashed border-brand bg-brand-soft px-2 py-1 text-[13px] font-semibold text-fg tabular-nums"
      style={{ top: (a - h0 * 60) * px, height: Math.max(16, (b - a) * px) }}
    >
      {clockOf(a)}–{clockOf(b)}
    </span>
  );
}

/** Today's red line at the current time, while it is inside the shown hours. */
function NowLine({ now, h0, h1 }: { now: number | undefined; h0: number; h1: number }) {
  if (now === undefined || now < h0 * 60 || now > h1 * 60) return null;
  return (
    <span
      aria-hidden="true"
      className="ui-week-now pointer-events-none absolute -inset-x-px z-20 h-0.5 bg-danger"
      style={{ top: (now - h0 * 60) * (HOUR_PX / 60) }}
    >
      <span className="absolute -start-1.5 -top-[5px] size-3 rounded-full bg-danger" />
    </span>
  );
}

export function WeekScheduler({
  events,
  onChange,
  days,
  today,
  now,
  hours = [8, 18],
  snap = 15,
  label,
  onCreate,
  className,
}: WeekSchedulerProps) {
  const editable = onChange !== undefined;
  const wide = useMinWidth('sm');
  const { list, history, said, commit, undo } = useBoard(events, days, onChange);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const dragged = useRef(false);
  const grid = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const helpId = useId();
  const [h0, h1] = hours;
  const span = (h1 - h0) * 60;
  const px = HOUR_PX / 60;
  const clamp = (m: number) => Math.max(h0 * 60, Math.min(h1 * 60, m));
  const round = (m: number) => Math.round(m / snap) * snap;

  useCardDismiss(openId, setOpenId, card, grid);
  const update = (id: string, f: (e: ScheduleEvent) => ScheduleEvent) => {
    const old = list.find((e) => e.id === id);
    if (!old) return;
    const changed = f(old);
    // already at the edge of the day or the week: nothing to save, say or undo
    if (changed.day === old.day && changed.start === old.start && changed.end === old.end) return;
    commit(
      list.map((e) => (e.id === id ? changed : e)),
      changed,
    );
  };

  const colAt = (x: number) => {
    const g = grid.current;
    if (!g) return 0;
    const cols = g.querySelectorAll<HTMLElement>('[data-day]');
    for (const [i, c] of [...cols].entries()) {
      const r = c.getBoundingClientRect();
      if (x >= r.left && x <= r.right) return i;
    }
    return -1;
  };
  const minuteAt = (y: number, col: number) => {
    const c = grid.current?.querySelectorAll<HTMLElement>('[data-day]')[col];
    if (!c) return h0 * 60;
    return clamp(round(h0 * 60 + (y - c.getBoundingClientRect().top) / px));
  };

  // the event being dragged, at its new place, until it is dropped
  const [live, setLive] = useState<ScheduleEvent | null>(null);

  const startMove = (
    e: ReactPointerEvent<HTMLElement>,
    ev: ScheduleEvent,
    kind: 'move' | 'size',
  ) => {
    if (e.button !== 0 || !editable) return;
    dragged.current = false; // a drag may end with no click: this press is a new one
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag(
      kind === 'move'
        ? {
            kind,
            id: ev.id,
            y0: e.clientY,
            x0: e.clientX,
            start: ev.start,
            day: ev.day,
            len: ev.end - ev.start,
          }
        : { kind, id: ev.id, y0: e.clientY, end: ev.end, start: ev.start },
    );
    setLive(ev);
  };
  const onMove = (e: ReactPointerEvent<HTMLElement>) => {
    if (!drag) return;
    if (drag.kind === 'new') {
      setDrag({ ...drag, to: minuteAt(e.clientY, drag.day) });
      return;
    }
    const ev = list.find((x) => x.id === drag.id);
    if (!ev) return;
    const dm = (e.clientY - drag.y0) / px;
    if (drag.kind === 'move') {
      const start = clamp(round(drag.start + dm));
      const s = Math.min(start, h1 * 60 - drag.len);
      const col = colAt(e.clientX);
      setLive({ ...ev, start: s, end: s + drag.len, day: col < 0 ? ev.day : col });
    } else {
      const end = Math.max(drag.start + snap, clamp(round(drag.end + dm)));
      setLive({ ...ev, end });
    }
  };
  const onUp = () => {
    if (!drag) return;
    if (drag.kind === 'new') {
      const a = Math.min(drag.from, drag.to);
      const b = Math.max(drag.from, drag.to);
      setDrag(null);
      if (b - a >= snap && onCreate) {
        const made = onCreate({ day: drag.day, start: a, end: b });
        if (made) {
          commit([...list, made], made);
          playSound('success');
        }
      }
      return;
    }
    const before = live ? list.find((x) => x.id === live.id) : undefined;
    if (
      live &&
      before &&
      (before.start !== live.start || before.end !== live.end || before.day !== live.day)
    ) {
      commit(
        list.map((x) => (x.id === live.id ? live : x)),
        live,
      );
      playSound('tick');
      dragged.current = true; // the click that ends a drag does not open the card
      setOpenId(null);
    }
    setDrag(null);
    setLive(null);
  };

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, ev: ScheduleEvent) => {
    dragged.current = false;
    if (!editable) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      undo();
      return;
    }
    const f = keyChange(e, ev.end - ev.start, { h0, h1, snap, dayCount: days.length });
    if (!f) return;
    e.preventDefault();
    update(ev.id, f);
    requestAnimationFrame(() =>
      grid.current?.querySelector<HTMLButtonElement>(`[data-event-id="${ev.id}"]`)?.focus(),
    );
  };

  const hourMarks = Array.from({ length: h1 - h0 + 1 }, (_, i) => h0 + i);
  const shownList = list.map((x) => (live && x.id === live.id ? live : x));

  return (
    <section
      aria-label={label}
      className={cn(
        'ui-week flex w-full min-w-0 flex-col overflow-hidden rounded-xl border border-solid border-border bg-surface font-sans [box-shadow:var(--elev-card)] glass-chrome',
        className,
      )}
    >
      <p id={helpId} className="sr-only">
        {editable
          ? `Enter shows what it is. Arrow keys move the event by ${snap} minutes or a day; Shift with Up or Down changes its length; Ctrl+Z undoes.`
          : 'Enter shows what it is.'}
      </p>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
      {editable && history.length > 0 && (
        <div className="flex items-center justify-end gap-2 border-0 border-b border-solid border-border-subtle px-2 py-1.5">
          <Button variant="ghost" size="sm" onClick={undo}>
            <Icon name="undo" size={14} />
            Undo
          </Button>
        </div>
      )}
      <div className="overflow-x-auto">
        <div className="min-w-[40rem]">
          <div
            className="grid grid-cols-[3.5rem_repeat(var(--days),minmax(0,1fr))] border-0 border-b border-solid border-border-subtle"
            style={{ '--days': days.length } as never}
          >
            <span />
            {days.map((d, i) => (
              <DayHead key={d.name} name={d.name} date={d.date} today={i === today} />
            ))}
          </div>
          <div
            ref={grid}
            className="relative grid grid-cols-[3.5rem_repeat(var(--days),minmax(0,1fr))]"
            style={{ '--days': days.length, height: (span / 60) * HOUR_PX + 12 } as never}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          >
            <div className="relative">
              {hourMarks.map((h) => (
                <span
                  key={h}
                  className="absolute end-2 -translate-y-1/2 text-[13px] text-fg-subtle tabular-nums"
                  style={{ top: (h - h0) * HOUR_PX + 6 }}
                >
                  {String(h).padStart(2, '0')}:00
                </span>
              ))}
            </div>
            {days.map((d, di) => {
              const todays = shownList.filter((x) => x.day === di);
              const lane = lanes(todays);
              return (
                // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- drawing a new event is a pointer extra; the app's form makes one by keyboard
                <div
                  key={d.name}
                  data-day={di}
                  className={cn(
                    'relative mt-1.5 border-0 border-s border-solid border-border-subtle',
                    di === today && 'bg-brand-soft/40',
                  )}
                  onPointerDown={(e) => {
                    if (e.button !== 0 || !onCreate || !editable || e.target !== e.currentTarget)
                      return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    const m = minuteAt(e.clientY, di);
                    setDrag({ kind: 'new', day: di, from: m, to: m + snap });
                  }}
                >
                  <HourLines marks={hourMarks} h0={h0} />
                  {todays.map((ev) => (
                    <EventBlock
                      key={ev.id}
                      ev={ev}
                      dayName={d.name}
                      lane={lane.get(ev.id) ?? { lane: 0, of: 1 }}
                      top={(ev.start - h0 * 60) * px}
                      height={Math.max(20, (ev.end - ev.start) * px - 2)}
                      helpId={helpId}
                      editable={editable}
                      open={openId === ev.id}
                      moving={live?.id === ev.id}
                      onMoveStart={(e) => startMove(e, ev, 'move')}
                      onSizeStart={(e) => startMove(e, ev, 'size')}
                      onKeyDown={(e) => onKey(e, ev)}
                      onClick={() => {
                        if (dragged.current) {
                          dragged.current = false;
                          return;
                        }
                        setOpenId((o) => (o === ev.id ? null : ev.id));
                      }}
                    />
                  ))}
                  {(() => {
                    const ev = openId ? todays.find((x) => x.id === openId) : undefined;
                    if (!ev) return null;
                    const place = wide ? cardPlace(ev, h0, h1) : undefined;
                    return (
                      <EventCard
                        ref={card}
                        ev={ev}
                        day={d}
                        wide={wide}
                        fromEnd={di >= days.length / 2}
                        place={place}
                        onClose={() => {
                          setOpenId(null);
                          focusEvent(grid, ev.id);
                        }}
                      />
                    );
                  })()}
                  {drag?.kind === 'new' && drag.day === di && (
                    <NewGhost from={drag.from} to={drag.to} h0={h0} />
                  )}
                  {di === today && <NowLine now={now} h0={h0} h1={h1} />}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}

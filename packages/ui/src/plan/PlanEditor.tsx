/* PlanEditor — nudging a drafted floor, or drawing what it missed: walls, doors, windows and
   rooms, with devices moved on it. It keeps no saved state: every change hands `onChange` a whole
   floor. Nothing needs a drag: a keyboard crosshair and arrow keys on the drawing, single taps,
   and a side form with a list of everything, buttons to move and exact numbers. */
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useMeasuredWidth } from '../charts/useMeasuredWidth';
import { Button } from '../components/button';
import { SegmentedControl } from '../components/segmented-control';
import { Switch } from '../components/switch';
import { Text } from '../components/typography/Text';
import { useMergedRef } from '../components/useMergedRef';
import { cn } from '../lib/cn';
import { faceAt } from './editor/faces';
import {
  amend,
  emptyHistory,
  type History,
  push,
  rebase,
  redo,
  type Step,
  same,
  undo,
} from './editor/history';
import { inReach, limitProblem, orphans, TOO_FAR } from './editor/limits';
import { type PlanEdit, SidePanel } from './editor/SidePanel';
import { END_SNAP_PX, snapPoint } from './editor/snap';
import {
  addArea,
  addOpening,
  addWall,
  hitTest,
  moveSelection,
  type PlanSelection,
  removeSelection,
  setArea,
  underPoint,
} from './editor/tools';
import {
  finiteFloor,
  fitTransform,
  floorBounds,
  planToScreen,
  screenToPlan,
  wallQuad,
} from './geometry';
import { PlanDrawing, PlanLabels } from './PlanDrawing';
import { PlanMarkers } from './PlanMarkers';
import { arrowStep, Crosshair, planHeight, planMetres } from './PlanView';
import { PlanZoomBar } from './PlanZoomBar';
import type { PlanFloor, PlanMarker, PlanPoint, PlanTraces } from './types';
import { usePanZoom } from './usePanZoom';

export interface PlanEditorProps {
  /** The truth. A change shows once the parent hands it back here; a parent that refuses it,
      snaps it or fails to save it just keeps or changes this, and the editor follows. */
  floor: PlanFloor;
  /** Given a whole floor. Hand it back as `floor` in the same update, or return the promise of
      the save: until that settles, further edits build on the floor sent. */
  onChange: (floor: PlanFloor) => unknown;
  label: string;
  markers?: PlanMarker[];
  /** The same rule as `onChange`, with the marker's place in `markers` as the truth. */
  onMarkerMove?: (id: string, p: PlanPoint) => unknown;
  areaChoices: { id: string; label: string }[];
  onNewArea?: () => Promise<{ id: string; label: string } | null>;
  ghost?: PlanFloor | null;
  traces?: PlanTraces | null;
  validate?: (floor: PlanFloor) => { path: string; message: string }[];
  /** Snap grid in mm. */
  grid?: number;
}

const TOOLS = [
  { value: 'select', label: 'Select' },
  { value: 'wall', label: 'Wall' },
  { value: 'door', label: 'Door' },
  { value: 'window', label: 'Window' },
  { value: 'room', label: 'Room' },
] as const;
type Tool = (typeof TOOLS)[number]['value'];

const HINT: Record<Tool, string> = {
  select: 'Tap a wall, door, window, room or device. Arrow keys move it, Delete removes it.',
  wall: 'Tap for each corner of a chain of walls.',
  door: 'Tap a wall to add a door.',
  window: 'Tap a wall to add a window.',
  room: 'Tap each corner of the room, then the first again.',
};

interface Drag {
  /** The one finger or button that drags; others never move the item. */
  pointerId: number;
  selection: PlanSelection;
  from: PlanPoint;
  screen: PlanPoint;
  dx: number;
  dy: number;
  moved: boolean;
}

const local = (e: { clientX: number; clientY: number }, el: Element) => {
  const r = el.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};

export function PlanEditor(props: PlanEditorProps) {
  // another floor starts afresh: its own history, selection and view
  return <Editor key={props.floor.id} {...props} />;
}

function Editor({
  floor,
  onChange,
  label,
  markers: all = [],
  onMarkerMove,
  areaChoices,
  onNewArea,
  ghost,
  traces,
  validate,
  grid = 50,
}: PlanEditorProps) {
  const markers = all.filter((m) => m.floorId === floor.id);
  const [tool, setTool] = useState<Tool>('select');
  const [selection, setSelection] = useState<PlanSelection | null>(null);
  const [chain, setChain] = useState<PlanPoint[]>([]);
  const [cross, setCross] = useState<PlanPoint | null>(null);
  const [fill, setFill] = useState(false);
  const [history, setHistory] = useState<History>(emptyHistory);
  const [message, setMessage] = useState('');
  const [drag, setDrag] = useState<Drag | null>(null);
  /* Handlers read from here, not from the props they were drawn with. The props are the truth:
     what was sent is built on only until the next render, or while the parent's promise of a
     save is pending. */
  const latest = useRef(floor);
  const sent = useRef<PlanFloor[]>([]);
  const moves = useRef(new Map<string, PlanPoint[]>()); // where it was, then where asked
  const saving = useRef(0);
  const [, setSaved] = useState(0);
  const fresh = useRef<Step | null>(null);
  const typing = useRef<{ field: string; at: number; before: PlanFloor } | null>(null);
  useLayoutEffect(() => {
    // while a save is pending, an earlier copy of our own coming back is not news
    if (sent.current.some((f) => same(f, floor))) return;
    latest.current = floor;
    sent.current = [];
  }, [floor]);
  useLayoutEffect(() => {
    for (const [id, places] of moves.current) {
      const m = all.find((p) => p.id === id);
      if (!m || !places.some((p) => p.x === m.x && p.y === m.y)) moves.current.delete(id);
    }
    if (saving.current) return;
    latest.current = floor;
    sent.current = [];
    moves.current.clear();
    // what came back snapped or clamped is what undo must undo
    const step = fresh.current;
    fresh.current = null;
    if (step?.kind === 'floor') {
      if (!same(floor, step.before) && !same(floor, step.after)) step.after = floor;
    } else if (step) {
      const m = all.find((p) => p.id === step.id);
      if (m && !same({ x: m.x, y: m.y }, step.from)) step.to = { x: m.x, y: m.y };
    }
  });
  const calls = useRef({ onChange, onMarkerMove });
  const alive = useRef(true);
  useEffect(() => {
    calls.current = { onChange, onMarkerMove };
  }, [onChange, onMarkerMove]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // ids deleted here are not handed out again
  const retired = useRef(new Set<string>());

  /* the view: fitted once, so it does not jump about while drawing */
  const { width, ref: measure } = useMeasuredWidth(640);
  const height = planHeight(width);
  const [bounds, setBounds] = useState(() => floorBounds(floor, markers));
  const pz = usePanZoom(fitTransform(bounds, width, height), { width, height });
  const t = pz.transform;
  const boxRef = useMergedRef<HTMLDivElement>(measure, pz.ref);
  const view = {
    ...pz,
    fit: () => {
      setBounds(floorBounds(latest.current, markers));
      pz.fit();
    },
  };

  /* A parent that returns a promise is saving: wait for it, and drop the step if it fails. */
  const track = (result: unknown, step?: Step) => {
    if (typeof (result as PromiseLike<unknown> | null)?.then !== 'function') return;
    saving.current++;
    const settle = (failed: boolean) => {
      saving.current--;
      if (!alive.current) return;
      if (failed) {
        fresh.current = null;
        setHistory((h) => ({ ...h, past: h.past.filter((s) => s !== step) }));
        setMessage('That change was not saved.');
      }
      setSaved((n) => n + 1);
    };
    (result as PromiseLike<unknown>).then(
      () => settle(false),
      () => settle(true),
    );
  };
  const emit = (next: PlanFloor, step?: Step) => {
    sent.current.push(next);
    latest.current = next;
    track(calls.current.onChange(next), step);
  };
  /* Every change to the floor comes through here. False when nothing changed or it may not. */
  const commit = (next: PlanFloor, field?: string) => {
    const before = latest.current;
    if (same(before, next)) return false;
    const problem = limitProblem(before, next);
    if (problem) {
      setMessage(problem);
      return false;
    }
    // letters typed into one field, without a pause or leaving it, are one step
    const run = typing.current;
    const more = field && run?.field === field && Date.now() - run.at < 1000 ? run : null;
    const step: Step = { kind: 'floor', before: more?.before ?? before, after: next };
    typing.current = field ? { field, at: Date.now(), before: step.before } : null;
    setHistory((h) => (more ? amend(h, step) : push(h, step)));
    fresh.current = step;
    setMessage('');
    emit(next, step);
    return true;
  };
  const edit: PlanEdit = (change, note, field) => {
    const next = change(latest.current);
    if (!commit(next, field) && limitProblem(latest.current, next)) return;
    const said = note?.(next);
    if (said) setMessage(said);
  };

  const markerAt = (id: string): PlanPoint | null => {
    const pending = moves.current.get(id)?.at(-1);
    const m = markers.find((p) => p.id === id);
    return pending ?? (m ? { x: m.x, y: m.y } : null);
  };
  const sendMarker = (id: string, to: PlanPoint, step?: Step) => {
    const from = markerAt(id);
    if (!from) return;
    moves.current.set(id, [...(moves.current.get(id) ?? [from]), to]);
    track(calls.current.onMarkerMove?.(id, to), step);
  };
  const placeMarker = (id: string, x: number, y: number) => {
    const from = markerAt(id);
    const to = { x: Math.round(x), y: Math.round(y) };
    if (!from || !onMarkerMove || same(from, to)) return;
    if (!inReach(to)) return setMessage(TOO_FAR);
    const step: Step = { kind: 'marker', id, from, to };
    typing.current = null;
    setHistory((h) => push(h, step));
    fresh.current = step;
    setMessage('');
    sendMarker(id, to, step);
  };

  const travel = (go: typeof undo) => {
    const result = go(history);
    if (!result) return;
    const { step } = result;
    const back = go === undo;
    typing.current = null;
    fresh.current = null;
    setHistory(result.history);
    setSelection(null);
    setChain([]);
    let done = false;
    if (step.kind === 'floor') {
      const [from, to] = back ? [step.after, step.before] : [step.before, step.after];
      const now = latest.current;
      const next = rebase(now, from, to);
      done = !same(next, now);
      // what comes back was allowed before, so only what differs from that too is judged
      const known = {
        ...now,
        walls: [...to.walls, ...now.walls],
        openings: [...to.openings, ...now.openings],
        areas: [...to.areas, ...now.areas],
      };
      const problem =
        orphans(next) > orphans(now)
          ? 'The wall for that door or window has gone, so it was not put back.'
          : limitProblem(known, next);
      if (done && problem) {
        // the step cannot be applied: it goes, from whichever side it was on
        setHistory(
          back
            ? { past: history.past.slice(0, -1), future: history.future }
            : { past: history.past, future: history.future.slice(1) },
        );
        return setMessage(problem);
      }
      if (done) emit(next);
    } else {
      const [from, to] = back ? [step.to, step.from] : [step.from, step.to];
      done = same(markerAt(step.id), from);
      if (done) sendMarker(step.id, to);
    }
    if (!done) setMessage('That has been changed elsewhere since, so it was left alone.');
    else setMessage(back ? 'Undone.' : 'Redone.');
  };

  const choose = (next: Tool) => {
    setTool(next);
    setChain([]);
    setFill(false);
    setMessage('');
    if (next !== 'select') setSelection(null);
  };

  const remove = () => {
    if (!selection || selection.kind === 'marker') return;
    const before = latest.current;
    const result = removeSelection(before, selection);
    if (commit(result.floor)) {
      const left = new Set(
        [...result.floor.walls, ...result.floor.openings, ...result.floor.areas].map((i) => i.id),
      );
      for (const item of [...before.walls, ...before.openings, ...before.areas])
        if (!left.has(item.id)) retired.current.add(item.id);
      if (selection.kind !== 'corner') setSelection(null);
    }
    setMessage(result.message);
  };

  const nudge = (dx: number, dy: number) => {
    if (!selection) return;
    if (selection.kind === 'marker') {
      const from = markerAt(selection.id);
      if (from) placeMarker(selection.id, from.x + dx, from.y + dy);
    } else commit(moveSelection(latest.current, selection, dx, dy));
  };

  /* a tap, or Enter at the crosshair */
  const place = (raw: PlanPoint, step: number) => {
    const floor = latest.current;
    const tolerance = END_SNAP_PX / t.scale;
    const snap = (from?: PlanPoint) =>
      snapPoint(raw, { walls: floor.walls, scale: t.scale, grid: step, from });
    setMessage('');
    if (tool === 'select') {
      setSelection(hitTest(floor, raw, tolerance));
    } else if (tool === 'door' || tool === 'window') {
      const added = addOpening(floor, tool, raw, tolerance, retired.current);
      if (!added) return setMessage('Tap on a wall.');
      if (!commit(added.floor)) return;
      setSelection({ kind: 'opening', id: added.id });
      setMessage(tool === 'door' ? 'Door added.' : 'Window added.');
    } else if (tool === 'wall') {
      const last = chain.at(-1);
      const p = snap(last);
      if (!last) return setChain([p]);
      const added = addWall(floor, last, p, undefined, retired.current);
      if (!added) {
        setChain([]);
        return setMessage('Walls finished.');
      }
      if (!commit(added.floor)) return;
      const first = chain[0] as PlanPoint;
      const closed = chain.length > 1 && p.x === first.x && p.y === first.y;
      setChain(closed ? [] : [...chain, p]);
      setMessage(
        closed
          ? 'Walls closed.'
          : `Wall added, ${planMetres(Math.hypot(p.x - last.x, p.y - last.y))}.`,
      );
    } else if (fill) {
      const outline = faceAt(floor.walls, raw);
      const added = outline && addArea(floor, outline, retired.current);
      if (!added) return setMessage('No loop of walls around that point.');
      if (!commit(added.floor)) return;
      setSelection({ kind: 'area', id: added.id });
      setFill(false);
      setTool('select');
      setMessage('Room added.');
    } else {
      const first = chain[0];
      const p = snap(chain.at(-1));
      if (first && chain.length >= 3 && Math.hypot(p.x - first.x, p.y - first.y) <= tolerance)
        return closeRoom();
      setChain([...chain, p]);
    }
  };

  const closeRoom = () => {
    const added = addArea(latest.current, chain, retired.current);
    setChain([]);
    if (!added) return setMessage('A room needs three corners that enclose something.');
    if (!commit(added.floor)) return;
    setSelection({ kind: 'area', id: added.id });
    setTool('select');
    setMessage('Room added.');
  };

  const link = async (areaId: string, choice: string) => {
    let picked = areaChoices.find((c) => c.id === choice) ?? null;
    if (choice === '__new') {
      try {
        picked = (await onNewArea?.()) ?? null;
      } catch {
        if (alive.current) setMessage('The new room could not be made.');
        return;
      }
      if (!picked) return;
    }
    // creating a room takes a while: the area, or the whole editor, may have gone
    if (!alive.current || !latest.current.areas.some((a) => a.id === areaId)) return;
    commit(
      setArea(
        latest.current,
        areaId,
        picked ? { link: picked.id, label: picked.label } : { link: null },
      ),
    );
  };

  const problem = (path: string) => {
    const [, group, key] = /^(walls|openings|areas)\W+([\w-]+)/.exec(path) ?? [];
    if (!group || !key) return;
    const list = floor[group as 'walls' | 'openings' | 'areas'];
    const found = list.find((i) => i.id === key) ?? list[Number(key)];
    if (!found) return;
    setTool('select');
    setSelection({
      kind: group === 'walls' ? 'wall' : group === 'openings' ? 'opening' : 'area',
      id: found.id,
    });
  };

  /* Dragging what is under the pointer. The ref is the truth (events outrun renders); the
     state only draws the preview. */
  const dragging = useRef<Drag | null>(null);
  const pointers = useRef(new Set<number>());
  const suppress = useRef(false);
  const surface = useRef<HTMLDivElement>(null);
  const hold = (next: Drag | null) => {
    dragging.current = next;
    setDrag(next);
  };
  // a finger that is dragging the selection must not also scroll the page
  useEffect(() => {
    const node = surface.current;
    const still = (e: TouchEvent) => {
      if (dragging.current) e.preventDefault();
    };
    node?.addEventListener('touchmove', still, { passive: false });
    return () => node?.removeEventListener('touchmove', still);
  }, []);
  const startDrag = (e: ReactPointerEvent<Element>, target: PlanSelection) => {
    // a second finger ends the drag rather than taking it over
    if (dragging.current) return hold(null);
    const screen = local(e, surface.current as Element);
    hold({
      pointerId: e.pointerId,
      selection: target,
      from: screenToPlan(t, screen),
      screen,
      dx: 0,
      dy: 0,
      moved: false,
    });
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const moveDrag = (e: ReactPointerEvent<Element>) => {
    const held = dragging.current;
    if (!held || held.pointerId !== e.pointerId) return false;
    const screen = local(e, surface.current as Element);
    const moved = held.moved || Math.hypot(screen.x - held.screen.x, screen.y - held.screen.y) > 4;
    if (!moved) return true;
    const to = screenToPlan(t, screen);
    const round = (n: number) => Math.round(n / grid) * grid;
    hold({ ...held, moved, dx: round(to.x - held.from.x), dy: round(to.y - held.from.y) });
    return true;
  };
  const endDrag = (e: ReactPointerEvent<Element>) => {
    const held = dragging.current;
    if (!held || held.pointerId !== e.pointerId) return;
    hold(null);
    if (!held.moved) return;
    suppress.current = true;
    setSelection(held.selection);
    if (held.selection.kind === 'marker') {
      const from = markerAt(held.selection.id);
      if (from) placeMarker(held.selection.id, from.x + held.dx, from.y + held.dy);
    } else commit(moveSelection(latest.current, held.selection, held.dx, held.dy));
  };
  const cancelDrag = (e: ReactPointerEvent<Element>) => {
    if (dragging.current?.pointerId === e.pointerId) hold(null);
  };
  const release = (e: ReactPointerEvent<HTMLElement>) => {
    pointers.current.delete(e.pointerId);
    pz.handlers.onPointerUp(e);
  };

  const preview =
    drag?.moved && drag.selection.kind !== 'marker'
      ? moveSelection(floor, drag.selection, drag.dx, drag.dy)
      : floor;
  const shown = finiteFloor(preview);
  const shownMarkers =
    drag?.moved && drag.selection.kind === 'marker'
      ? markers.map((m) =>
          m.id === drag.selection.id ? { ...m, x: m.x + drag.dx, y: m.y + drag.dy } : m,
        )
      : markers;

  const centre = () => {
    const p = screenToPlan(t, { x: width / 2, y: height / 2 });
    return { x: Math.round(p.x / 100) * 100, y: Math.round(p.y / 100) * 100 };
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = arrowStep(e.key);
    const moving = tool === 'select' && selection !== null;
    if (step) {
      e.preventDefault();
      if (moving) return nudge(step[0] * (e.shiftKey ? 10 : 50), step[1] * (e.shiftKey ? 10 : 50));
      const by = e.shiftKey ? 10 : 100;
      const from = cross ?? centre();
      const next = { x: from.x + step[0] * by, y: from.y + step[1] * by };
      setCross(next);
      pz.reveal(planToScreen(t, next));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      // a held key places once, not a stack of doors
      if (e.repeat) return;
      const at = cross ?? centre();
      setCross(at);
      place(at, 10);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (chain.length) {
        setChain([]);
        setMessage('Chain ended.');
      } else setSelection(null);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      remove();
    }
  };
  const onShortcut = (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z') return;
    // a text field keeps its own undo
    if ((e.target as HTMLElement).closest('input, textarea, select')) return;
    e.preventDefault();
    travel(e.shiftKey ? redo : undo);
  };

  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    if (e.detail === 0) return;
    if (suppress.current || pz.dragged()) {
      suppress.current = false;
      return;
    }
    setCross(null);
    place(screenToPlan(t, local(e, e.currentTarget)), grid);
  };

  const hintId = useId();
  const crosshair = tool === 'select' && selection ? null : cross;
  const problems = validate?.(floor) ?? [];

  /* oxlint-disable jsx-a11y/no-static-element-interactions -- undo and redo keys from anywhere in the editor; the buttons do the same */
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: undo and redo keys from anywhere in the editor; the buttons do the same
    <div
      className="ui-plan-editor flex min-w-0 flex-col gap-3"
      onKeyDown={onShortcut}
      // leaving a field ends its run of typing
      onBlur={() => {
        typing.current = null;
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          label="Tool"
          size="sm"
          value={tool}
          onValueChange={(v) => choose(v as Tool)}
          options={TOOLS}
        />
        <Button
          variant="secondary"
          size="sm"
          disabled={!history.past.length}
          onClick={() => travel(undo)}
        >
          Undo
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={!history.future.length}
          onClick={() => travel(redo)}
        >
          Redo
        </Button>
        <PlanZoomBar pz={view} />
      </div>
      <Text id={hintId} size="small" tone="muted">
        {fill ? 'Tap inside a loop of walls.' : HINT[tool]}
      </Text>
      <div className="flex flex-wrap items-center gap-2">
        {tool === 'room' && (
          <Switch
            label="Fill from walls"
            checked={fill}
            onCheckedChange={(on) => {
              setFill(on);
              setChain([]);
            }}
          />
        )}
        {tool === 'wall' && chain.length > 0 && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setChain([]);
              setMessage('Walls finished.');
            }}
          >
            Finish walls
          </Button>
        )}
        {tool === 'room' && chain.length >= 3 && (
          <Button variant="secondary" size="sm" onClick={closeRoom}>
            Close room
          </Button>
        )}
        <Text size="small" as="span" role="status">
          {message}
        </Text>
      </div>
      <div className="flex min-w-0 flex-wrap items-start gap-4">
        <div
          ref={boxRef}
          className="relative min-w-0 flex-[3_1_20rem] overflow-clip rounded-md border border-solid border-border-subtle bg-sunken"
        >
          {/* oxlint-disable jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions -- the drawing surface is an application: it takes arrow keys, Enter and Escape */}
          <div
            ref={surface}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: the drawing surface takes arrow keys, Enter and Escape
            tabIndex={0}
            role="application"
            aria-label={label}
            aria-describedby={hintId}
            data-surface=""
            data-tool={tool}
            onKeyDown={onKeyDown}
            onClick={onClick}
            onPointerDown={(e) => {
              suppress.current = false;
              pointers.current.add(e.pointerId);
              pz.handlers.onPointerDown(e);
              if (pointers.current.size > 1 || dragging.current) return hold(null);
              if (tool !== 'select' || e.button !== 0) return;
              const at = screenToPlan(t, local(e, e.currentTarget));
              const tolerance = END_SNAP_PX / t.scale;
              const held = selection && underPoint(floor, selection, at, tolerance);
              // a finger drags only what is already selected, so elsewhere it scrolls the page
              if (e.pointerType !== 'mouse') {
                if (held) startDrag(e, selection);
                return;
              }
              // a mouse drags what it is on: a wall or a corner before the room around it
              const hit = hitTest(floor, at, tolerance);
              const target = held && (!hit || hit.kind === 'area') ? selection : hit;
              if (target) startDrag(e, target);
            }}
            onPointerMove={(e) => {
              if (!moveDrag(e)) pz.handlers.onPointerMove(e);
            }}
            onPointerUp={(e) => {
              release(e);
              endDrag(e);
            }}
            onPointerCancel={(e) => {
              release(e);
              cancelDrag(e);
            }}
            onPointerLeave={(e) => {
              // a captured drag does not leave, nor does a mouse pan; anything else is over
              if (dragging.current?.pointerId === e.pointerId) return;
              if (e.pointerType !== 'mouse' || e.buttons !== 1)
                pointers.current.delete(e.pointerId);
              pz.handlers.onPointerLeave(e);
            }}
            className={cn(
              'relative rounded-md focus-visible:outline-none focus-visible:[box-shadow:inset_var(--ring)]',
              'touch-pan-x touch-pan-y',
              tool !== 'select' && 'cursor-crosshair',
            )}
          >
            <PlanDrawing
              floor={shown}
              transform={t}
              width={width}
              height={height}
              markers={shownMarkers}
              ghost={ghost}
              traces={traces}
            >
              <Highlight floor={shown} selection={selection} transform={t} />
              <Chain points={chain} to={chain.length ? crosshair : null} transform={t} />
              {crosshair && <Crosshair at={planToScreen(t, crosshair)} />}
            </PlanDrawing>
          </div>
          {/* oxlint-enable jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions */}
          <PlanLabels floor={shown} transform={t} markers={shownMarkers} />
          <PlanMarkers
            label={`${label}: devices`}
            markers={shownMarkers}
            project={(m) => planToScreen(t, m)}
            selectedMarkerId={selection?.kind === 'marker' ? selection.id : null}
            onMarkerPress={(id) => {
              choose('select');
              setSelection({ kind: 'marker', id });
            }}
            className={tool === 'select' ? undefined : '[&_button]:pointer-events-none'}
            buttonProps={(m) => {
              // only the selected device can be dragged, so a scroll that starts on one scrolls
              const movable =
                Boolean(onMarkerMove) && selection?.kind === 'marker' && selection.id === m.id;
              return {
                // important: the kit's `button { touch-action: manipulation }` is unlayered and wins
                className: movable ? 'touch-none!' : undefined,
                tabIndex: tool === 'select' ? undefined : -1,
                onPointerDown: (e) => {
                  suppress.current = false;
                  if (dragging.current) return hold(null);
                  if (movable && e.button === 0) startDrag(e, { kind: 'marker', id: m.id });
                },
                onPointerMove: moveDrag,
                onPointerUp: endDrag,
                onPointerCancel: cancelDrag,
                onKeyDown: (e) => {
                  const step = arrowStep(e.key);
                  if (!step || !onMarkerMove) return;
                  e.preventDefault();
                  const by = e.shiftKey ? 10 : 50;
                  setSelection({ kind: 'marker', id: m.id });
                  const from = markerAt(m.id) ?? m;
                  placeMarker(m.id, from.x + step[0] * by, from.y + step[1] * by);
                },
              };
            }}
          />
          <span role="status" className="ui-sr-only">
            {crosshair
              ? `Crosshair at ${planMetres(crosshair.x)} across, ${planMetres(crosshair.y)} up`
              : ''}
          </span>
        </div>
        <div className="min-w-0 flex-[1_1_16rem]">
          <SidePanel
            floor={floor}
            markers={markers}
            selection={selection}
            onSelect={(s) => {
              choose('select');
              setSelection(s);
            }}
            onEdit={edit}
            onNudge={nudge}
            onMarkerPlace={onMarkerMove ? placeMarker : undefined}
            onDelete={remove}
            areaChoices={areaChoices}
            onLink={(id, choice) => void link(id, choice)}
            canCreate={Boolean(onNewArea)}
            problems={problems}
            onProblem={problem}
          />
        </div>
      </div>
    </div>
  );
  /* oxlint-enable jsx-a11y/no-static-element-interactions */
}

/* What is selected, outlined in the selection colour. */
function Highlight({
  floor,
  selection,
  transform,
}: {
  floor: PlanFloor;
  selection: PlanSelection | null;
  transform: ReturnType<typeof fitTransform>;
}) {
  if (!selection) return null;
  const at = (p: PlanPoint) => {
    const s = planToScreen(transform, p);
    return `${s.x.toFixed(1)} ${s.y.toFixed(1)}`;
  };
  const line = (points: readonly PlanPoint[]) => `M${points.map(at).join('L')}Z`;
  const dot = (p: PlanPoint) => {
    const s = planToScreen(transform, p);
    return (
      <circle
        cx={s.x}
        cy={s.y}
        r={7}
        fill="var(--surface-solid)"
        stroke="var(--link)"
        strokeWidth={3}
      />
    );
  };
  let d: string | null = null;
  let handle: PlanPoint | undefined;
  if (selection.kind === 'wall' || selection.kind === 'end') {
    const wall = floor.walls.find((w) => w.id === selection.id);
    if (wall) d = line(wallQuad(wall));
    if (selection.kind === 'end') handle = wall?.[selection.end];
  } else if (selection.kind === 'opening') {
    const o = floor.openings.find((p) => p.id === selection.id);
    const wall = floor.walls.find((w) => w.id === o?.wallId);
    if (o && wall) d = line(wallQuad(wall, o.offset - o.width / 2, o.offset + o.width / 2));
  } else if (selection.kind !== 'marker') {
    const area = floor.areas.find((a) => a.id === selection.id);
    if (area) d = line(area.outline);
    if (selection.kind === 'corner') handle = area?.outline[selection.index];
  }
  return (
    <g data-selected={selection.id}>
      {d && <path d={d} fill="none" stroke="var(--link)" strokeWidth={3} />}
      {handle && dot(handle)}
    </g>
  );
}

/* The points tapped so far, and a line on to the crosshair. */
function Chain({
  points,
  to,
  transform,
}: {
  points: readonly PlanPoint[];
  to: PlanPoint | null;
  transform: ReturnType<typeof fitTransform>;
}) {
  if (!points.length) return null;
  const screen = [...points, ...(to ? [to] : [])].map((p) => planToScreen(transform, p));
  return (
    <g data-chain="" stroke="var(--link)">
      <path
        d={`M${screen.map((s) => `${s.x.toFixed(1)} ${s.y.toFixed(1)}`).join('L')}`}
        fill="none"
        strokeWidth={2}
        strokeDasharray="6 4"
      />
      {points.map((p) => {
        const s = planToScreen(transform, p);
        return (
          <circle
            key={`${p.x} ${p.y}`}
            cx={s.x}
            cy={s.y}
            r={5}
            fill="var(--surface-solid)"
            strokeWidth={2}
          />
        );
      })}
    </g>
  );
}

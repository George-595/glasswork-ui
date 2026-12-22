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
import { emptyHistory, type History, push, rebase, redo, same, undo } from './editor/history';
import { inReach, limitProblem, TOO_FAR } from './editor/limits';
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
  floor: PlanFloor;
  onChange: (floor: PlanFloor) => void;
  label: string;
  markers?: PlanMarker[];
  onMarkerMove?: (id: string, p: PlanPoint) => void;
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
  /* Handlers read the floor from here, not from the props they were drawn with: a parent may
     take a while to hand a change back. `sent` holds what has not come back yet. */
  const latest = useRef(floor);
  const sent = useRef<PlanFloor[]>([]);
  useEffect(() => {
    const back = sent.current.indexOf(floor);
    if (back >= 0) {
      sent.current.splice(0, back + 1);
      if (!sent.current.length) latest.current = floor;
    } else if (floor !== latest.current) {
      // a change from elsewhere: carry on from it
      sent.current = [];
      latest.current = floor;
    }
  }, [floor]);
  const moves = useRef(new Map<string, { base: PlanPoint; sent: PlanPoint[] }>());
  useEffect(() => {
    for (const [id, move] of moves.current) {
      const m = all.find((p) => p.id === id);
      const now = m && { x: m.x, y: m.y };
      const back = now ? move.sent.findIndex((p) => same(p, now)) : -1;
      if (back >= 0) {
        move.base = move.sent[back] as PlanPoint;
        move.sent.splice(0, back + 1);
        if (!move.sent.length) moves.current.delete(id);
      } else if (!same(now, move.base)) moves.current.delete(id);
    }
  }, [all]);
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

  const emit = (next: PlanFloor) => {
    sent.current.push(next);
    latest.current = next;
    calls.current.onChange(next);
  };
  /* Every change to the floor comes through here. False when nothing changed or it may not. */
  const commit = (next: PlanFloor) => {
    const before = latest.current;
    if (same(before, next)) return false;
    const problem = limitProblem(before, next);
    if (problem) {
      setMessage(problem);
      return false;
    }
    setHistory((h) => push(h, { kind: 'floor', before, after: next }));
    setMessage('');
    emit(next);
    return true;
  };
  const edit: PlanEdit = (change, note) => {
    const next = change(latest.current);
    if (!commit(next) && limitProblem(latest.current, next)) return;
    const said = note?.(next);
    if (said) setMessage(said);
  };

  const markerAt = (id: string): PlanPoint | null => {
    const pending = moves.current.get(id)?.sent.at(-1);
    const m = markers.find((p) => p.id === id);
    return pending ?? (m ? { x: m.x, y: m.y } : null);
  };
  const sendMarker = (id: string, to: PlanPoint) => {
    const from = markerAt(id);
    if (!from) return;
    const move = moves.current.get(id) ?? { base: from, sent: [] };
    move.sent.push(to);
    moves.current.set(id, move);
    calls.current.onMarkerMove?.(id, to);
  };
  const placeMarker = (id: string, x: number, y: number) => {
    const from = markerAt(id);
    const to = { x: Math.round(x), y: Math.round(y) };
    if (!from || !onMarkerMove || same(from, to)) return;
    if (!inReach(to)) return setMessage(TOO_FAR);
    setHistory((h) => push(h, { kind: 'marker', id, from, to }));
    setMessage('');
    sendMarker(id, to);
  };

  const travel = (go: typeof undo) => {
    const result = go(history);
    if (!result) return;
    const { step } = result;
    const back = go === undo;
    setHistory(result.history);
    setSelection(null);
    setChain([]);
    let done = false;
    if (step.kind === 'floor') {
      const [from, to] = back ? [step.after, step.before] : [step.before, step.after];
      const next = rebase(latest.current, from, to);
      done = !same(next, latest.current);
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
    <div className="ui-plan-editor flex min-w-0 flex-col gap-3" onKeyDown={onShortcut}>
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
              // a finger drags only what is already selected, so elsewhere it scrolls the page
              if (selection && underPoint(floor, selection, at, tolerance))
                return startDrag(e, selection);
              if (e.pointerType !== 'mouse') return;
              const hit = hitTest(floor, at, tolerance);
              if (hit) startDrag(e, hit);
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
              // a captured drag does not leave; anything else that leaves is over
              if (dragging.current?.pointerId !== e.pointerId) release(e);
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

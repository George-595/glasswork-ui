/* PlanEditor — nudging a drafted floor, or drawing what it missed: walls, doors, windows and
   rooms, with devices moved on it. It keeps no saved state: every change hands `onChange` a whole
   floor. Nothing needs a drag: a keyboard crosshair and arrow keys on the drawing, single taps,
   and a side form with a list of everything, buttons to move and exact numbers. */
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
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
import { emptyHistory, type History, push, redo, undo } from './editor/history';
import { SidePanel } from './editor/SidePanel';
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
} from './editor/tools';
import { fitTransform, floorBounds, planToScreen, screenToPlan, wallQuad } from './geometry';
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
  const latest = useRef(floor);
  useEffect(() => {
    latest.current = floor;
  }, [floor]);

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

  const commit = (next: PlanFloor) => {
    if (next === latest.current) return;
    // read now: the updater runs after the ref has moved on
    const before = latest.current;
    setHistory((h) => push(h, before));
    latest.current = next;
    onChange(next);
  };
  const travel = (step: typeof undo) => {
    const result = step(history, floor);
    if (!result) return;
    setHistory(result.history);
    setSelection(null);
    setChain([]);
    setMessage(step === undo ? 'Undone.' : 'Redone.');
    onChange(result.floor);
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
    const result = removeSelection(floor, selection);
    commit(result.floor);
    setSelection(null);
    setMessage(result.message);
  };

  const placeMarker = (id: string, x: number, y: number) =>
    onMarkerMove?.(id, { x: Math.round(x), y: Math.round(y) });
  const nudge = (dx: number, dy: number) => {
    if (!selection) return;
    if (selection.kind === 'marker') {
      const m = markers.find((p) => p.id === selection.id);
      if (m) placeMarker(m.id, m.x + dx, m.y + dy);
    } else commit(moveSelection(floor, selection, dx, dy));
  };

  /* a tap, or Enter at the crosshair */
  const place = (raw: PlanPoint, step: number) => {
    const tolerance = END_SNAP_PX / t.scale;
    const snap = (from?: PlanPoint) =>
      snapPoint(raw, { walls: floor.walls, scale: t.scale, grid: step, from });
    setMessage('');
    if (tool === 'select') {
      setSelection(hitTest(floor, raw, tolerance));
    } else if (tool === 'door' || tool === 'window') {
      const added = addOpening(floor, tool, raw, tolerance);
      if (!added) return setMessage('Tap on a wall.');
      commit(added.floor);
      setSelection({ kind: 'opening', id: added.id });
      setMessage(tool === 'door' ? 'Door added.' : 'Window added.');
    } else if (tool === 'wall') {
      const last = chain.at(-1);
      const p = snap(last);
      if (!last) return setChain([p]);
      const added = addWall(floor, last, p);
      if (!added) {
        setChain([]);
        return setMessage('Walls finished.');
      }
      commit(added.floor);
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
      const added = outline && addArea(floor, outline);
      if (!added) return setMessage('No loop of walls around that point.');
      commit(added.floor);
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
    const added = addArea(floor, chain);
    setChain([]);
    if (!added) return setMessage('A room needs three corners that enclose something.');
    commit(added.floor);
    setSelection({ kind: 'area', id: added.id });
    setTool('select');
    setMessage('Room added.');
  };

  const link = async (areaId: string, choice: string) => {
    let picked = areaChoices.find((c) => c.id === choice) ?? null;
    if (choice === '__new') {
      picked = (await onNewArea?.()) ?? null;
      if (!picked) return;
    }
    // read the floor as it is now: creating a room takes a while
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

  /* dragging what is under the pointer */
  const pointers = useRef(new Set<number>());
  const suppress = useRef(false);
  const surface = useRef<HTMLDivElement>(null);
  const startDrag = (e: ReactPointerEvent<Element>, target: PlanSelection) => {
    const screen = local(e, surface.current as Element);
    setDrag({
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
    if (!drag) return false;
    const screen = local(e, surface.current as Element);
    const moved = drag.moved || Math.hypot(screen.x - drag.screen.x, screen.y - drag.screen.y) > 4;
    if (!moved) return true;
    const to = screenToPlan(t, screen);
    const round = (n: number) => Math.round(n / grid) * grid;
    setDrag({ ...drag, moved, dx: round(to.x - drag.from.x), dy: round(to.y - drag.from.y) });
    return true;
  };
  const endDrag = () => {
    if (!drag) return;
    setDrag(null);
    if (!drag.moved) return;
    suppress.current = true;
    setSelection(drag.selection);
    if (drag.selection.kind === 'marker') {
      const m = markers.find((p) => p.id === drag.selection.id);
      if (m) placeMarker(m.id, m.x + drag.dx, m.y + drag.dy);
    } else commit(moveSelection(floor, drag.selection, drag.dx, drag.dy));
  };

  const shown =
    drag?.moved && drag.selection.kind !== 'marker'
      ? moveSelection(floor, drag.selection, drag.dx, drag.dy)
      : floor;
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
    if (suppress.current || pz.dragged() || e.detail === 0) {
      suppress.current = false;
      return;
    }
    setCross(null);
    place(screenToPlan(t, local(e, e.currentTarget)), grid);
  };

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
      <Text size="small" tone="muted">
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
            data-surface=""
            data-tool={tool}
            onKeyDown={onKeyDown}
            onClick={onClick}
            onPointerDown={(e) => {
              suppress.current = false;
              pointers.current.add(e.pointerId);
              pz.handlers.onPointerDown(e);
              if (pointers.current.size > 1) return setDrag(null);
              if (tool !== 'select' || e.button !== 0) return;
              const hit = hitTest(
                floor,
                screenToPlan(t, local(e, e.currentTarget)),
                END_SNAP_PX / t.scale,
              );
              // a finger scrolls the page until something is selected, so it drags only that
              const already = hit && selection && hit.id === selection.id;
              if (hit && (e.pointerType === 'mouse' || already)) startDrag(e, hit);
            }}
            onPointerMove={(e) => {
              if (!moveDrag(e)) pz.handlers.onPointerMove(e);
            }}
            onPointerUp={(e) => {
              pointers.current.delete(e.pointerId);
              pz.handlers.onPointerUp(e);
              endDrag();
            }}
            onPointerCancel={(e) => {
              pointers.current.delete(e.pointerId);
              pz.handlers.onPointerUp(e);
              setDrag(null);
            }}
            className={cn(
              'relative rounded-md focus-visible:outline-none focus-visible:[box-shadow:inset_var(--ring)]',
              selection && tool === 'select' ? 'touch-none' : 'touch-pan-x touch-pan-y',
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
            buttonProps={(m) => ({
              className: onMarkerMove ? 'touch-none' : undefined,
              tabIndex: tool === 'select' ? undefined : -1,
              onPointerDown: (e) => {
                suppress.current = false;
                if (onMarkerMove && e.button === 0) startDrag(e, { kind: 'marker', id: m.id });
              },
              onPointerMove: moveDrag,
              onPointerUp: endDrag,
              onPointerCancel: () => setDrag(null),
              onClick: (e) => {
                if (suppress.current) e.preventDefault();
                suppress.current = false;
              },
              onKeyDown: (e) => {
                const step = arrowStep(e.key);
                if (!step || !onMarkerMove) return;
                e.preventDefault();
                const by = e.shiftKey ? 10 : 50;
                setSelection({ kind: 'marker', id: m.id });
                placeMarker(m.id, m.x + step[0] * by, m.y + step[1] * by);
              },
            })}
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
            onCommit={commit}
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

/* PlanMarkers — the things on a plan as real buttons, one layer for the 2D plan and the 3D scene.
   Whoever draws the plan says where each marker is (`project`, px in the layer's box; null hides
   it); this draws the buttons, keeps the ones that would sit on top of each other apart or
   gathers them under a count (cluster.ts), keeps a fixed DOM order (by area, then label) and
   names each one with its state in words. Colour is never the only signal: filled or outlined
   for on and off, dashed for approximate or suggested, and the name says it. */
import {
  type ButtonHTMLAttributes,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Popover } from '../components/popover';
import { Icon } from '../icons/Icon';
import { cn } from '../lib/cn';
import { COARSE_POINTER } from '../lib/touch';
import { type Box, clusterMarkers } from './cluster';
import type { MarkerSpot } from './park';
import type { PlanMarker, PlanPoint, PlanTone } from './types';

export interface PlanMarkersProps {
  markers: readonly PlanMarker[];
  /** Where a marker sits, in CSS px from the layer's top left; null when it is not to be shown
      (behind the camera, on another floor). Called on every render. */
  project: (marker: PlanMarker) => MarkerSpot | null;
  /** Names the group of buttons. */
  label: string;
  onMarkerPress?: (id: string) => void;
  /** Drawn where it is, on its own. */
  selectedMarkerId?: string | null;
  /** The area a marker is in: its id, its name, and its outline in the layer's px (null when it
      cannot be drawn). A button never leaves it, and markers of different areas never share one. */
  areaOf?: (
    marker: PlanMarker,
  ) => { id: string; label?: string; outline: readonly PlanPoint[] | null } | null;
  /** What a count counts, plural: "devices". */
  countNoun?: string;
  /** Patches the buttons keep off where their own rules let them: the rooms' names. */
  keepClear?: readonly Box[];
  /** Patches no button lies on, unless it is the chosen one: the doors' locks. */
  keepOff?: readonly Box[];
  /** Told where the buttons in view are, and half their side, whenever that changes. */
  onLayout?: (buttons: { at: PlanPoint[]; half: number }) => void;
  /** More props for one marker's button (drag and key handlers, focus). */
  buttonProps?: (marker: PlanMarker) => ButtonHTMLAttributes<HTMLButtonElement> | undefined;
  className?: string;
}

/** "Label, state, approximate": what the button is called. */
export function markerName(m: PlanMarker): string {
  return [m.label, m.state, m.approximate && 'approximate', m.suggested && 'suggested']
    .filter(Boolean)
    .join(', ');
}

const collator = new Intl.Collator('en-GB', { numeric: true });

export function sortMarkers(markers: readonly PlanMarker[]): PlanMarker[] {
  return markers.toSorted(
    (a, b) =>
      collator.compare(a.area ?? '', b.area ?? '') ||
      collator.compare(a.label, b.label) ||
      collator.compare(a.id, b.id),
  );
}

function coarse(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  return window.matchMedia(COARSE_POINTER);
}

function subscribeCoarse(onChange: () => void): () => void {
  const mql = coarse();
  mql?.addEventListener?.('change', onChange);
  return () => mql?.removeEventListener?.('change', onChange);
}

/* A press that travels, or is joined by a second finger, is a pan or a pinch and must not press
   the marker: in an app a press can switch a device. Watched on the window, because whoever pans
   may move the button along with the pointer. */
function watchPress(down: { pointerId: number; clientX: number; clientY: number }) {
  const press = { dragged: false };
  const id = down.pointerId;
  const travelled = (e: PointerEvent) =>
    Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) > 4;
  const move = (e: PointerEvent) => {
    if (e.pointerId === id && travelled(e)) press.dragged = true;
  };
  const other = (e: PointerEvent) => {
    if (e.pointerId !== id) press.dragged = true;
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    move(e);
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerdown', other, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', up, true);
  };
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerdown', other, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);
  return press;
}

/* most urgent first */
const URGENCY: readonly PlanTone[] = ['danger', 'warning', 'success', 'info', 'brand', 'neutral'];

/** What a count is called: how many of what, where, and how many of its most urgent tone when
    that is worth hearing. */
function countName(
  members: readonly PlanMarker[],
  tone: PlanTone,
  noun: string,
  area: string | undefined,
): string {
  const many = `${members.length} ${noun}${area ? ` in ${area}` : ''}`;
  // an urgent one is counted only where it had nowhere of its own to be pressed
  if (tone !== 'warning' && tone !== 'danger') return many;
  const loud = members.filter((m) => m.tone === tone).length;
  const word = tone === 'danger' ? 'alert' : 'warning';
  return `${many}, ${loud} ${word}${loud === 1 ? '' : 's'}`;
}

/* a wheel over the list scrolls the list, not the plan under it */
function keepWheel(node: HTMLElement | null) {
  if (!node) return;
  const stop = (e: Event) => e.stopPropagation();
  node.addEventListener('wheel', stop);
  return () => node.removeEventListener('wheel', stop);
}

const TARGET =
  'pointer-events-auto absolute m-0 grid size-8 pointer-coarse:size-12 -translate-x-1/2 -translate-y-1/2 cursor-pointer place-items-center rounded-full border-0 bg-transparent p-0 font-sans text-fg focus-visible:outline-none focus-visible:[box-shadow:var(--ring)]';

const TONE: Record<PlanTone, string> = {
  neutral: 'border-fg-muted',
  brand: 'border-brand',
  info: 'border-info',
  success: 'border-success',
  warning: 'border-warning border-[3px]',
  danger: 'border-danger border-[3px]',
};

export function PlanMarkers({
  markers,
  project,
  label,
  onMarkerPress,
  selectedMarkerId,
  areaOf,
  countNoun = 'items',
  onLayout,
  keepClear,
  keepOff,
  buttonProps,
  className,
}: PlanMarkersProps) {
  const touch = useSyncExternalStore(
    subscribeCoarse,
    () => coarse()?.matches ?? false,
    () => false,
  );
  const press = useRef<{ dragged: boolean } | null>(null);
  // whether the click opening a count's list ends a drag
  const dragClick = useRef(false);
  const layer = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<string | null>(null);
  // the marker the keyboard is on: never counted, so its button stays
  const [focused, setFocused] = useState<string | null>(null);
  // where the focus is in this layer, and whose it is
  const held = useRef<{ el: Element; ids: readonly string[] } | null>(null);
  // picked from a list: its own button takes the focus, if it now has one
  const picked = useRef<{ id: string; from: HTMLElement | null } | null>(null);
  useEffect(() => {
    const next = picked.current;
    if (!next) return;
    picked.current = null;
    const own = [...(layer.current?.querySelectorAll<HTMLElement>('[data-marker]') ?? [])].find(
      (b) => b.dataset.marker === next.id,
    );
    if (own) own.focus();
    else if (next.from?.isConnected) next.from.focus();
  });

  // the box the buttons must stay in: none until it has been measured
  const [box, setBox] = useState<{ width: number; height: number }>();
  useLayoutEffect(() => {
    const width = layer.current?.clientWidth ?? 0;
    const height = layer.current?.clientHeight ?? 0;
    if (width && height && (width !== box?.width || height !== box.height))
      setBox({ width, height });
  });

  const sorted = sortMarkers(markers);
  const shown = sorted.flatMap((marker) => {
    const at = project(marker);
    return at && Number.isFinite(at.x) && Number.isFinite(at.y) ? [{ marker, at }] : [];
  });
  // a finger's 48 px targets want more room than a mouse's 32
  const sizes = touch ? { size: 48, reach: 48 } : { size: 32, reach: 40 };
  /* last time's clusters, for the hysteresis. Kept during render, which settles at once: the same
     plan handed its own clusters is drawn the same */
  const [seeds, setSeeds] = useState<ReadonlyMap<string, string>>(() => new Map());
  // a parked marker is not seen, so it takes no part
  const laid = clusterMarkers(
    shown
      .filter((s) => !s.at.outside)
      .map(({ marker, at }) => {
        const area = areaOf?.(marker);
        const chosen = marker.id === selectedMarkerId;
        return {
          id: marker.id,
          at,
          area: area?.id ?? '',
          outline: area?.outline ?? null,
          solo: chosen || marker.id === focused || marker.tone === 'danger',
          fixed: chosen,
        };
      }),
    sizes,
    seeds,
    keepClear,
    box,
    keepOff,
  );
  if (laid.seeds.size !== seeds.size || [...laid.seeds].some(([id, s]) => seeds.get(id) !== s))
    setSeeds(laid.seeds);
  const spots = new Map(laid.buttons.flatMap((b) => b.ids.map((id) => [id, b] as const)));
  /* a count goes by its cluster's centre, so it stays itself as members come and go; one that
     took in a neighbouring cluster goes by its first member */
  const countKey = (id: string) => {
    const ids = spots.get(id)?.ids ?? [id];
    const first = ids[0] as string;
    const seed = laid.seeds.get(first);
    return ids.every((i) => laid.seeds.get(i) === seed) ? (seed ?? first) : first;
  };
  // a list whose count is gone is closed, not left to open again by itself
  if (
    open !== null &&
    !laid.buttons.some((b) => b.ids.length > 1 && countKey(b.ids[0] as string) === open)
  )
    setOpen(null);

  const said = useRef('');
  useEffect(() => {
    if (!onLayout) return;
    const at = laid.buttons.map((b) => b.at);
    const next = `${sizes.size} ${at.map((p) => `${p.x},${p.y}`).join(' ')}`;
    if (next === said.current) return;
    said.current = next;
    onLayout({ at, half: sizes.size / 2 });
  });

  // the focused button was taken into a count, or its count made anew: follow it
  useEffect(() => {
    const was = held.current;
    if (!was || was.el.isConnected) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    held.current = null;
    const buttons = [...(layer.current?.querySelectorAll<HTMLElement>('button') ?? [])];
    for (const id of was.ids) {
      const next =
        buttons.find((b) => b.dataset.marker === id) ??
        buttons.find((b) => b.dataset.countKey === countKey(id));
      if (next) return next.focus({ preventScroll: true });
    }
  });

  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    press.current = watchPress(e);
  };
  /** Whether this click ends a drag, and so presses nothing. */
  const wasDrag = (detail: number) => {
    // a click from the keyboard (detail 0) is never the end of a drag
    const dragged = detail !== 0 && press.current?.dragged;
    press.current = null;
    return Boolean(dragged);
  };

  const done = new Set<string>();
  const named = new Map<string, number>();
  return (
    /* oxlint-disable jsx-a11y/no-noninteractive-element-interactions -- the group only notices focus leaving it */
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls; these are a layer of buttons over a drawing
    <div
      ref={layer}
      role="group"
      aria-label={label}
      className={cn(
        'ui-plan-markers pointer-events-none absolute inset-0 overflow-clip',
        className,
      )}
      onBlur={(e) => {
        // the window losing focus leaves it where it was
        if (document.activeElement === e.target) return;
        if (e.currentTarget.contains(e.relatedTarget)) return;
        held.current = null;
        setFocused(null);
      }}
    >
      {shown.map(({ marker, at }) => {
        const spot = spots.get(marker.id);
        const place = spot?.at ?? at;
        if (spot && spot.ids.length > 1) {
          // one button for them all, where the first of them comes in the order
          const key = countKey(marker.id);
          if (done.has(key)) return null;
          done.add(key);
          const members = sorted.filter((m) => spot.ids.includes(m.id));
          const tone = URGENCY.find((t) => members.some((m) => (m.tone ?? 'neutral') === t));
          // the room is named only when they are all in it
          const rooms = new Set(members.map((m) => areaOf?.(m)?.label || m.area));
          const area = rooms.size === 1 ? [...rooms][0] : undefined;
          const said = countName(members, tone ?? 'neutral', countNoun, area);
          // two in one room can hold the same: number the later ones
          const nth = (named.get(said) ?? 0) + 1;
          named.set(said, nth);
          const name = nth > 1 ? `${said}, group ${nth}` : said;
          const hold = (el: Element, first?: string) => {
            held.current = { el, ids: first ? [first, ...spot.ids] : spot.ids };
            setFocused(null);
          };
          const tabIndex = members[0] && buttonProps?.(members[0])?.tabIndex;
          return (
            <Popover
              key={`count ${key}`}
              label={name}
              open={open === key}
              onOpenChange={(next) => {
                if (!next || !dragClick.current) setOpen(next ? key : null);
              }}
              contentClassName="pointer-events-auto w-64 max-h-[50dvh] overflow-y-auto p-1"
              customTrigger={
                <button
                  type="button"
                  aria-label={name}
                  data-count={members.length}
                  data-count-key={key}
                  onFocus={(e) => hold(e.currentTarget)}
                  onClickCapture={(e) => {
                    dragClick.current = wasDrag(e.detail);
                  }}
                  tabIndex={tabIndex}
                  style={{ left: place.x, top: place.y }}
                  onPointerDown={onPointerDown}
                  className={TARGET}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'grid size-8 place-items-center rounded-full border-2 border-solid bg-surface-solid text-fg [box-shadow:var(--elev-2)] [font:var(--t-small)]',
                      TONE[tone ?? 'neutral'],
                    )}
                  >
                    {members.length}
                  </span>
                </button>
              }
            >
              <ul ref={keepWheel} className="m-0 flex list-none flex-col p-0">
                {members.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      data-member={m.id}
                      onFocus={(e) => hold(e.currentTarget, m.id)}
                      aria-current={m.id === selectedMarkerId ? 'true' : undefined}
                      onClick={(e) => {
                        const from = e.currentTarget.closest('.ui-popover')?.previousElementSibling;
                        picked.current = { id: m.id, from: from as HTMLElement | null };
                        held.current = null;
                        setOpen(null);
                        onMarkerPress?.(m.id);
                      }}
                      className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-sm border-0 bg-transparent px-2 text-left text-fg [font:var(--t-small)] hover:bg-hover focus-visible:outline-none focus-visible:[box-shadow:var(--ring-inset)] pointer-coarse:min-h-12"
                    >
                      <Icon name={m.icon} size={16} />
                      {markerName(m)}
                    </button>
                  </li>
                ))}
              </ul>
            </Popover>
          );
        }
        const extra = buttonProps?.(marker);
        const selected = marker.id === selectedMarkerId;
        const unsure = marker.approximate || marker.suggested;
        return (
          <button
            {...extra}
            key={marker.id}
            type="button"
            aria-label={markerName(marker)}
            aria-current={selected ? 'true' : undefined}
            data-marker={marker.id}
            style={{ left: place.x, top: place.y, ...extra?.style }}
            onFocus={(e) => {
              held.current = { el: e.currentTarget, ids: [marker.id] };
              // not for a press: the button must not move out from under the pointer
              setFocused(e.currentTarget.matches(':focus-visible') ? marker.id : null);
              extra?.onFocus?.(e);
            }}
            onPointerDown={(e) => {
              onPointerDown(e);
              extra?.onPointerDown?.(e);
            }}
            onClick={(e) => {
              if (wasDrag(e.detail)) return e.preventDefault();
              extra?.onClick?.(e);
              if (!e.defaultPrevented) onMarkerPress?.(marker.id);
            }}
            className={cn(
              TARGET,
              (selected || marker.tone === 'danger') && 'z-[1]',
              selected && 'outline-3 outline-solid outline-link',
              extra?.className,
              // out of view: no sign of it, and no press, until focus brings it in
              at.outside && 'pointer-events-none opacity-0 focus-visible:opacity-100',
            )}
          >
            <span
              aria-hidden="true"
              data-on={marker.on ? '' : undefined}
              className={cn(
                'grid size-8 place-items-center rounded-full border-2 border-solid [box-shadow:var(--elev-1)]',
                TONE[marker.tone ?? 'neutral'],
                marker.on
                  ? 'bg-primary text-on-primary forced-colors:bg-[Highlight] forced-colors:text-[HighlightText]'
                  : 'bg-surface-solid text-fg',
                unsure && 'border-dashed',
                // a dashed edge the same ink as the fill would not show
                unsure && marker.on && 'outline-2 outline-dashed outline-offset-2 outline-primary',
              )}
            >
              <Icon name={marker.icon} size={16} />
            </span>
          </button>
        );
      })}
    </div>
    /* oxlint-enable jsx-a11y/no-noninteractive-element-interactions */
  );
}

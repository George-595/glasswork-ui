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
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Popover } from '../components/popover';
import { Icon } from '../icons/Icon';
import { cn } from '../lib/cn';
import { COARSE_POINTER } from '../lib/touch';
import { clusterMarkers } from './cluster';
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
  /** The area a marker is in: its id, and its outline in the layer's px (null when it cannot be
      drawn). A button never leaves it, and markers of different areas never share one. */
  areaOf?: (marker: PlanMarker) => { id: string; outline: readonly PlanPoint[] | null } | null;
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

/** What a count is called: how many, and how many of its most urgent tone when that is worth
    hearing. */
function countName(members: readonly PlanMarker[], tone: PlanTone): string {
  const many = `${members.length} devices`;
  if (tone !== 'warning') return many;
  const warned = members.filter((m) => m.tone === tone).length;
  return `${many}, ${warned} ${warned === 1 ? 'warning' : 'warnings'}`;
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
  buttonProps,
  className,
}: PlanMarkersProps) {
  const touch = useSyncExternalStore(
    subscribeCoarse,
    () => coarse()?.matches ?? false,
    () => false,
  );
  const press = useRef<{ dragged: boolean } | null>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<string | null>(null);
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
          solo: chosen || marker.tone === 'danger',
          fixed: chosen,
        };
      }),
    sizes,
    seeds,
  );
  if (laid.seeds.size !== seeds.size || [...laid.seeds].some(([id, s]) => seeds.get(id) !== s))
    setSeeds(laid.seeds);
  const spots = new Map(laid.buttons.flatMap((b) => b.ids.map((id) => [id, b] as const)));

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
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls; these are a layer of buttons over a drawing
    <div
      ref={layer}
      role="group"
      aria-label={label}
      className={cn(
        'ui-plan-markers pointer-events-none absolute inset-0 overflow-clip',
        className,
      )}
    >
      {shown.map(({ marker, at }) => {
        const spot = spots.get(marker.id);
        const place = spot?.at ?? at;
        if (spot && spot.ids.length > 1) {
          // one button for them all, where the first of them comes in the order
          const key = spot.ids.join(' ');
          if (done.has(key)) return null;
          done.add(key);
          const members = sorted.filter((m) => spot.ids.includes(m.id));
          const tone = URGENCY.find((t) => members.some((m) => (m.tone ?? 'neutral') === t));
          const name = countName(members, tone ?? 'neutral');
          const tabIndex = members[0] && buttonProps?.(members[0])?.tabIndex;
          return (
            <Popover
              key={`count ${key}`}
              label={name}
              open={open === key}
              onOpenChange={(next) => {
                if (!next || !wasDrag(1)) setOpen(next ? key : null);
              }}
              contentClassName="pointer-events-auto w-64 max-h-[50dvh] overflow-y-auto p-1"
              customTrigger={
                <button
                  type="button"
                  aria-label={name}
                  data-count={members.length}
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
                      aria-current={m.id === selectedMarkerId ? 'true' : undefined}
                      onClick={(e) => {
                        const from = e.currentTarget.closest('.ui-popover')?.previousElementSibling;
                        picked.current = { id: m.id, from: from as HTMLElement | null };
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
  );
}

/* PlanMarkers — the things on a plan as real buttons, one layer for the 2D plan and the 3D scene.
   Whoever draws the plan says where each marker is (`project`, px in the layer's box; null hides
   it); this draws the buttons, spreads the ones that would sit on top of each other, keeps a
   fixed DOM order (by area, then label) and names each one with its state in words. Colour is
   never the only signal: filled or outlined for on and off, dashed for approximate or
   suggested, and the name says it. */
import { type ButtonHTMLAttributes, useRef, useSyncExternalStore } from 'react';
import { Icon } from '../icons/Icon';
import { cn } from '../lib/cn';
import { COARSE_POINTER } from '../lib/touch';
import { spreadMarkers } from './geometry';
import type { MarkerSpot } from './park';
import type { PlanMarker, PlanTone } from './types';

export interface PlanMarkersProps {
  markers: readonly PlanMarker[];
  /** Where a marker sits, in CSS px from the layer's top left; null when it is not to be shown
      (behind the camera, on another floor). Called on every render. */
  project: (marker: PlanMarker) => MarkerSpot | null;
  /** Names the group of buttons. */
  label: string;
  onMarkerPress?: (id: string) => void;
  selectedMarkerId?: string | null;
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
  buttonProps,
  className,
}: PlanMarkersProps) {
  const touch = useSyncExternalStore(
    subscribeCoarse,
    () => coarse()?.matches ?? false,
    () => false,
  );
  const press = useRef<{ dragged: boolean } | null>(null);
  const shown = sortMarkers(markers).flatMap((marker) => {
    const at = project(marker);
    return at && Number.isFinite(at.x) && Number.isFinite(at.y) ? [{ marker, at }] : [];
  });
  // 40 px apart with a mouse; a finger's 48 px targets must not overlap. A parked marker is not
  // seen, so it pushes nothing around
  const seen = shown.filter((s) => !s.at.outside);
  const spread = spreadMarkers(
    seen.map((s) => s.at),
    touch ? 50 : 40,
    24,
  );
  const places = new Map(seen.map((s, i) => [s.marker.id, spread[i]]));
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls; these are a layer of buttons over a drawing
    <div
      role="group"
      aria-label={label}
      className={cn(
        'ui-plan-markers pointer-events-none absolute inset-0 overflow-clip',
        className,
      )}
    >
      {shown.map(({ marker, at }) => {
        const place = places.get(marker.id) ?? at;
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
              press.current = watchPress(e);
              extra?.onPointerDown?.(e);
            }}
            onClick={(e) => {
              // a click from the keyboard (detail 0) is never the end of a drag
              const dragged = e.detail !== 0 && press.current?.dragged;
              press.current = null;
              if (dragged) return e.preventDefault();
              extra?.onClick?.(e);
              if (!e.defaultPrevented) onMarkerPress?.(marker.id);
            }}
            className={cn(
              'pointer-events-auto absolute m-0 grid size-8 pointer-coarse:size-12 -translate-x-1/2 -translate-y-1/2',
              'cursor-pointer place-items-center rounded-full border-0 bg-transparent p-0 font-sans text-fg',
              'focus-visible:outline-none focus-visible:[box-shadow:var(--ring)]',
              selected && 'z-[1] outline-3 outline-solid outline-link',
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

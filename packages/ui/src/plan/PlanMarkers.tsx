/* PlanMarkers — the things on a plan as real buttons, one layer for the 2D plan and the 3D scene.
   Whoever draws the plan says where each marker is (`project`, px in the layer's box; null hides
   it); this draws the buttons, spreads the ones that would sit on top of each other, keeps a
   fixed DOM order (by area, then label) and names each one with its state in words. Colour is
   never the only signal: filled or outlined for on and off, dashed for approximate or
   suggested, and the name says it. */
import { type ButtonHTMLAttributes, useSyncExternalStore } from 'react';
import { Icon } from '../icons/Icon';
import { cn } from '../lib/cn';
import { COARSE_POINTER } from '../lib/touch';
import { spreadMarkers } from './geometry';
import type { PlanMarker, PlanPoint, PlanTone } from './types';

export interface PlanMarkersProps {
  markers: readonly PlanMarker[];
  /** Where a marker sits, in CSS px from the layer's top left; null when it is not to be shown
      (behind the camera, on another floor). Called on every render. */
  project: (marker: PlanMarker) => PlanPoint | null;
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
  const shown = sortMarkers(markers).flatMap((marker) => {
    const at = project(marker);
    return at ? [{ marker, at }] : [];
  });
  // 40 px apart with a mouse; a finger's 48 px targets must not overlap
  const places = spreadMarkers(
    shown.map((s) => s.at),
    touch ? 50 : 40,
    24,
  );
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
      {shown.map(({ marker, at }, i) => {
        const place = places[i] ?? at;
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
            onClick={(e) => {
              extra?.onClick?.(e);
              if (!e.defaultPrevented) onMarkerPress?.(marker.id);
            }}
            className={cn(
              'pointer-events-auto absolute m-0 grid size-8 pointer-coarse:size-12 -translate-x-1/2 -translate-y-1/2',
              'cursor-pointer place-items-center rounded-full border-0 bg-transparent p-0 font-sans text-fg',
              'focus-visible:outline-none focus-visible:[box-shadow:var(--ring)]',
              selected && 'z-[1] outline-3 outline-solid outline-link',
              extra?.className,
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

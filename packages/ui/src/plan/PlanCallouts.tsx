/* Cards pinned to markers, one layer above them, for the flat plan and the 3D scene alike. Each is
   placed by writing its transform, from the same projection as its marker; one that cannot be shown
   is hidden but stays mounted. The layer lies over the plan's box, not in it, so a press, drag or
   wheel on a card never reaches the plan. */
import { useLayoutEffect, useRef } from 'react';
import { type CalloutSize, placeCallouts } from './callouts';
import type { Box } from './cluster';
import type { MarkerSpot } from './park';
import type { PlanCallout, PlanMarker } from './types';

/** No more than these are drawn, in the order given. */
export const MOST_CALLOUTS = 6;

export function PlanCallouts({
  callouts,
  markers,
  project,
  keepClear,
}: {
  callouts: readonly PlanCallout[];
  markers: readonly PlanMarker[];
  /** As PlanMarkers has it. */
  project: (marker: PlanMarker) => MarkerSpot | null;
  /** The buttons and locks over the plan, which no card covers. */
  keepClear?: readonly Box[];
}) {
  const layer = useRef<HTMLDivElement>(null);
  const shown = callouts.slice(0, MOST_CALLOUTS);
  useLayoutEffect(() => {
    const node = layer.current;
    if (!node) return;
    const sizes = shown.map((c): CalloutSize => {
      const marker = markers.find((m) => m.id === c.markerId);
      const at = marker && project(marker);
      return { at: at && !at.outside ? at : null, width: c.width, height: c.height };
    });
    const places = placeCallouts(sizes, node.clientWidth, node.clientHeight, keepClear);
    places.forEach((place, i) => {
      const card = node.children[i] as HTMLElement;
      card.style.visibility = place ? 'visible' : 'hidden';
      if (place) card.style.transform = `translate(${place.x}px, ${place.y}px)`;
    });
  });
  return (
    <div
      ref={layer}
      className="ui-plan-callouts pointer-events-none absolute inset-0 overflow-clip"
    >
      {shown.map((c) => (
        <div
          key={c.markerId}
          data-callout={c.markerId}
          style={{ width: c.width, height: c.height, visibility: 'hidden' }}
          className="pointer-events-auto absolute top-0 left-0 touch-auto overflow-auto rounded-md p-2 border border-solid border-border bg-surface-solid text-fg [box-shadow:var(--elev-2)]"
        >
          {c.content}
        </div>
      ))}
    </div>
  );
}

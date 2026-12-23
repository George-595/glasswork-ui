/* PlanView — one floor of a plan in SVG, with its markers as real buttons over it. Zoom, pan,
   pick and every marker work from the keyboard and from single taps. The drawing is hidden from
   assistive tech; areas, notes and openings are also a list in words. A server render draws the
   same plan at a default width; the box is measured in the browser. */
import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from 'react';
import { useMeasuredWidth } from '../charts/useMeasuredWidth';
import { Button } from '../components/button';
import { Notice } from '../components/notice';
import { Text } from '../components/typography/Text';
import { useMergedRef } from '../components/useMergedRef';
import { cn } from '../lib/cn';
import { screenArea } from './cluster';
import { finiteFloor, fitTransform, floorBounds, planToScreen, screenToPlan } from './geometry';
import { areaWords, openingName } from './live';
import { lockDoors, placeLocks, solidOver } from './locks';
import { PlanCallouts } from './PlanCallouts';
import { areaName, PlanDrawing, PlanLabels, PlanLocks, placeAreaNames } from './PlanDrawing';
import { PlanMarkers } from './PlanMarkers';
import { PlanZoomBar } from './PlanZoomBar';
import { parkOutside } from './park';
import type { PlanCallout, PlanFloor, PlanModel, PlanPoint, PlanTraces } from './types';
import { usePanZoom } from './usePanZoom';

export interface PlanViewProps {
  model: PlanModel;
  floorId: string;
  label: string;
  onMarkerPress?: (id: string) => void;
  selectedMarkerId?: string | null;
  /** What a count of markers counts, plural: "devices". */
  countNoun?: string;
  /** Cards pinned to markers; at most six are drawn, in this order. */
  callouts?: readonly PlanCallout[];
  /** Ask for a place on the plan: a tap, or a crosshair moved by arrow keys and Enter. */
  pick?: { prompt: string; onPick: (p: PlanPoint) => void; onCancel: () => void } | null;
  ghost?: PlanFloor | null;
  traces?: PlanTraces | null;
  className?: string;
}

export const planHeight = (width: number) => Math.round(Math.min(560, Math.max(300, width * 0.75)));

export const planMetres = (mm: number) => `${(mm / 1000).toFixed(2)} m`;

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
};
export const arrowStep = (key: string): readonly [number, number] | undefined => ARROWS[key];

export function Crosshair({ at }: { at: PlanPoint }) {
  return (
    <g data-crosshair="" fill="none">
      {(['surface-solid', 'primary'] as const).map((role, i) => (
        <path
          key={role}
          d={`M${at.x - 14} ${at.y}H${at.x + 14}M${at.x} ${at.y - 14}V${at.y + 14}M${at.x - 6} ${at.y}a6 6 0 1 0 12 0a6 6 0 1 0 -12 0`}
          stroke={`var(--${role})`}
          strokeWidth={i === 0 ? 5 : 2}
        />
      ))}
    </g>
  );
}

export function PlanView({
  model,
  floorId,
  label,
  onMarkerPress,
  selectedMarkerId,
  countNoun,
  callouts,
  pick,
  ghost,
  traces,
  className,
}: PlanViewProps) {
  const found = model.floors.find((f) => f.id === floorId);
  const floor = found && finiteFloor(found);
  const { width, ref: measure } = useMeasuredWidth(640);
  const height = planHeight(width);
  const markers = model.markers.filter((m) => m.floorId === floorId);
  const bounds = floor ? floorBounds(floor, markers) : null;
  const fit = fitTransform(bounds, width, height);
  const pz = usePanZoom(fit, { width, height }, floorId);
  const t = pz.transform;
  const boxRef = useMergedRef<HTMLDivElement>(measure, pz.ref);

  const [buttons, setButtons] = useState<{ at: PlanPoint[]; half: number }>();

  /* picking */
  const surface = useRef<HTMLDivElement>(null);
  const [cross, setCross] = useState<PlanPoint | null>(null);
  const picking = Boolean(pick);
  const middle = () => {
    const p = screenToPlan(t, { x: width / 2, y: height / 2 });
    return { x: Math.round(p.x / 100) * 100, y: Math.round(p.y / 100) * 100 };
  };
  // the next pick starts from the middle again
  if (!picking && cross) setCross(null);
  useEffect(() => {
    if (picking) surface.current?.focus({ preventScroll: true });
  }, [picking]);
  const at = picking ? (cross ?? middle()) : null;

  const onKeyDown = (e: KeyboardEvent) => {
    if (!pick || !at) return;
    const step = arrowStep(e.key);
    if (e.key === 'Escape') {
      e.preventDefault();
      pick.onCancel();
    } else if (e.target !== surface.current) return;
    else if (step) {
      e.preventDefault();
      const by = e.shiftKey ? 10 : 100;
      const next = { x: at.x + step[0] * by, y: at.y + step[1] * by };
      setCross(next);
      pz.reveal(planToScreen(t, next));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick.onPick(at);
    }
  };
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!pick || pz.dragged() || e.detail === 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    const p = screenToPlan(t, { x: e.clientX - r.left, y: e.clientY - r.top });
    pick.onPick({ x: Math.round(p.x), y: Math.round(p.y) });
  };

  if (!floor)
    return (
      <Notice aria-label={label} className={className}>
        No plan for this floor.
      </Notice>
    );

  /* oxlint-disable jsx-a11y/no-static-element-interactions -- Escape cancels a pick from anywhere in the view; the Cancel button does the same */
  const names = placeAreaNames(floor, t, markers);
  const boxes = names.map((n) => n.box);
  const locks = placeLocks(floor, (_, p) => planToScreen(t, p), buttons, boxes, { width, height });
  // no button lies on a locked door's middle: that is where its lock is drawn
  const doors = lockDoors(floor, (_, p) => planToScreen(t, p));
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape cancels a pick from anywhere in the view; the Cancel button does the same
    <div
      className={cn('ui-plan-view flex min-w-0 flex-col gap-2', className)}
      onKeyDown={onKeyDown}
    >
      <PlanZoomBar pz={pz} />
      {pick && at && (
        <div className="flex flex-wrap items-center gap-2">
          <Text as="span" size="small">
            {pick.prompt}. Tap the plan, or use the arrow keys and Enter.
          </Text>
          <Button variant="ghost" size="sm" onClick={pick.onCancel}>
            Cancel
          </Button>
          <span role="status" className="ui-sr-only">
            {`Crosshair at ${planMetres(at.x)} across, ${planMetres(at.y)} up`}
          </span>
        </div>
      )}
      <div className="relative min-w-0">
        <div
          ref={boxRef}
          {...pz.handlers}
          className="relative w-full min-w-0 touch-pan-x touch-pan-y overflow-clip rounded-md border border-solid border-border-subtle bg-sunken"
        >
          {/* oxlint-disable jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- while picking it is a focusable application and Enter on it is handled by the view's key handler; otherwise a tap does nothing */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: a focusable application while picking */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: the view's key handler takes Enter */}
          <div
            ref={surface}
            data-surface=""
            {...(picking ? { role: 'application', tabIndex: 0, 'aria-label': pick?.prompt } : {})}
            onClick={onClick}
            className={cn(
              'relative rounded-md focus-visible:outline-none focus-visible:[box-shadow:inset_var(--ring)]',
              picking && 'cursor-crosshair',
            )}
          >
            <PlanDrawing
              floor={floor}
              transform={t}
              width={width}
              height={height}
              markers={markers}
              states
              ghost={ghost}
              traces={traces}
            >
              {at && <Crosshair at={planToScreen(t, at)} />}
            </PlanDrawing>
          </div>
          {/* oxlint-enable jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events */}
          <PlanLabels names={names} />
          <PlanMarkers
            label={label}
            markers={markers}
            project={(m) => parkOutside(planToScreen(t, m), width, height)}
            areaOf={(m) => screenArea(m, floor.areas, (p) => planToScreen(t, p))}
            onMarkerPress={onMarkerPress}
            selectedMarkerId={selectedMarkerId}
            countNoun={countNoun}
            onLayout={setButtons}
            keepClear={boxes}
            keepOff={doors}
            className={picking ? '[&_button]:pointer-events-none' : undefined}
            buttonProps={(m) => ({
              tabIndex: picking ? -1 : undefined,
              // keyboard focus only: a press must not move the button out from under the pointer
              onFocus: (e) => {
                if (e.currentTarget.matches(':focus-visible')) pz.reveal(planToScreen(t, m), 24);
              },
            })}
          />
          {/* after the buttons: a lock that would lie under one is drawn on its corner */}
          <PlanLocks locks={locks} />
        </div>
        {callouts && !picking && (
          <PlanCallouts
            callouts={callouts}
            markers={markers}
            project={(m) => parkOutside(planToScreen(t, m), width, height)}
            keepClear={solidOver(buttons, locks)}
          />
        )}
      </div>
      <ul className="ui-sr-only">
        {floor.areas.map((a) => (
          <li key={a.id}>
            {[
              areaName(a),
              a.kind === 'stairs' && a.label !== 'Stairs' && 'stairs',
              a.kind === 'outdoor' && 'outdoor',
              a.note,
              ...areaWords(a),
            ]
              .filter(Boolean)
              .join(', ')}
          </li>
        ))}
        {floor.openings
          .filter((o) => o.label || o.locked !== undefined)
          .map((o) => (
            <li key={o.id}>{openingName(o)}</li>
          ))}
      </ul>
      {floor.approximate && (
        <Text size="small" tone="muted">
          Sizes are approximate
        </Text>
      )}
    </div>
  );
  /* oxlint-enable jsx-a11y/no-static-element-interactions */
}

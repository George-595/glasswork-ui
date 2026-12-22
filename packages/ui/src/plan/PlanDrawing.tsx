/* The floor as SVG and its labels as HTML chips, shared by PlanView and PlanEditor. Both layers
   are hidden from assistive tech: the view lists areas in words, the editor in its side form. */
import { cssVar } from '@apps/colors';
import { useId } from 'react';
import { coneArc } from './cone';
import {
  labelPoint,
  type PlanTransform,
  planToScreen,
  pointAlong,
  wallDirection,
  wallLength,
  wallQuad,
  wallSegments,
} from './geometry';
import { placeLabel } from './labels';
import { CONE_WASH, PLAN_PAINT } from './paint';
import { PLAN_TONES } from './tones';
import type {
  PlanArea,
  PlanFloor,
  PlanMarker,
  PlanOpening,
  PlanPoint,
  PlanTraces,
  PlanWall,
} from './types';

const path = (t: PlanTransform, points: readonly PlanPoint[], close = true) =>
  points
    .map((p, i) => {
      const s = planToScreen(t, p);
      return `${i === 0 ? 'M' : 'L'}${s.x.toFixed(1)} ${s.y.toFixed(1)}`;
    })
    .join('') + (close ? 'Z' : '');

/* A wall end that meets another wall's end is drawn longer by half that wall, filling the corner. */
function joint(walls: readonly PlanWall[], wall: PlanWall, end: PlanPoint): number {
  let extra = 0;
  for (const other of walls) {
    if (other.id === wall.id) continue;
    for (const q of [other.a, other.b])
      if (Math.hypot(q.x - end.x, q.y - end.y) < 1) extra = Math.max(extra, other.thickness / 2);
  }
  return extra;
}

function WallShape({ t, floor, wall }: { t: PlanTransform; floor: PlanFloor; wall: PlanWall }) {
  const length = wallLength(wall);
  const before = joint(floor.walls, wall, wall.a);
  const after = joint(floor.walls, wall, wall.b);
  return wallSegments(wall, floor.openings, floor.height)
    .filter((s) => s.solid)
    .map((s) => (
      <path
        key={s.from}
        data-wall={wall.id}
        d={path(
          t,
          wallQuad(
            wall,
            s.from <= 0 ? -before : s.from,
            s.to >= length - 0.5 ? length + after : s.to,
          ),
        )}
        fill={cssVar(PLAN_PAINT.wall)}
      />
    ));
}

/* A door's leaf and its swing, a window's double line; a plain opening is only the gap. */
function OpeningShape({ t, wall, o }: { t: PlanTransform; wall: PlanWall; o: PlanOpening }) {
  const hinge = pointAlong(wall, o.offset - o.width / 2);
  const end = pointAlong(wall, o.offset + o.width / 2);
  const d = wallDirection(wall);
  const n = { x: -d.y, y: d.x };
  const stroke = o.tone && o.tone !== 'neutral' ? cssVar(o.tone) : undefined;
  if (o.kind === 'window') {
    const along = (offset: number) =>
      path(
        t,
        [hinge, end].map((p) => ({ x: p.x + n.x * offset, y: p.y + n.y * offset })),
        false,
      );
    const q = wall.thickness / 3;
    const lines = [q, -q].map(along);
    // 3 px past each face of the wall: on the floor or the page, which a tone reads against
    const beside = wall.thickness / 2 + 3 / t.scale;
    return (
      <g data-opening={o.id} strokeLinecap="square">
        {/* the glass is pale, so each line lies on a wider one in the wall's ink */}
        {lines.map((line) => (
          <path
            key={line}
            data-edge=""
            d={line}
            stroke={cssVar(PLAN_PAINT.glassEdge)}
            strokeWidth={4}
          />
        ))}
        {lines.map((line) => (
          <path key={line} d={line} stroke={cssVar(PLAN_PAINT.glass)} strokeWidth={2} />
        ))}
        {/* a tone never lies on the wall's ink, where it would not show */}
        {stroke &&
          [beside, -beside]
            .map(along)
            .map((line) => (
              <path key={line} data-tone="" d={line} stroke={stroke} strokeWidth={3} />
            ))}
      </g>
    );
  }
  if (o.kind !== 'door') return <g data-opening={o.id} />;
  const ink = stroke ?? cssVar(PLAN_PAINT.doorLeaf);
  if (o.state === 'closed')
    return (
      <g data-opening={o.id}>
        <path d={path(t, [hinge, end], false)} stroke={ink} strokeWidth={3} fill="none" />
      </g>
    );
  const tip = { x: hinge.x + n.x * o.width, y: hinge.y + n.y * o.width };
  const r = (o.width * t.scale).toFixed(1);
  const a = planToScreen(t, tip);
  const b = planToScreen(t, end);
  return (
    <g data-opening={o.id} stroke={ink} fill="none">
      <path d={path(t, [hinge, tip], false)} strokeWidth={2} />
      {/* from the leaf's tip round to the far jamb; screen y is down, so this turns clockwise */}
      <path
        d={`M${a.x} ${a.y}A${r} ${r} 0 0 1 ${b.x} ${b.y}`}
        stroke={stroke ?? cssVar(PLAN_PAINT.detail)}
        strokeWidth={1}
      />
    </g>
  );
}

/** A view cone: heading in degrees clockwise from plan +y. */
function cone(t: PlanTransform, m: PlanMarker): string | null {
  const arc = coneArc(m);
  return arc && path(t, [{ x: m.x, y: m.y }, ...arc]);
}

export interface PlanDrawingProps {
  floor: PlanFloor;
  transform: PlanTransform;
  width: number;
  height: number;
  markers?: readonly PlanMarker[];
  ghost?: PlanFloor | null;
  traces?: PlanTraces | null;
  children?: React.ReactNode;
}

export function PlanDrawing({
  floor,
  transform: t,
  width,
  height,
  markers = [],
  ghost,
  traces,
  children,
}: PlanDrawingProps) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const walls = new Map(floor.walls.map((w) => [w.id, w]));
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="100%"
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="ui-plan-drawing block"
    >
      <defs>
        <pattern id={`${id}-dots`} width="10" height="10" patternUnits="userSpaceOnUse">
          <circle cx="3" cy="3" r="1.25" fill={cssVar(PLAN_PAINT.detail)} />
        </pattern>
        <pattern id={`${id}-stairs`} width="9" height="9" patternUnits="userSpaceOnUse">
          <path d="M0 1H9" stroke={cssVar(PLAN_PAINT.detail)} strokeWidth="1" />
        </pattern>
      </defs>
      {floor.areas.map((area) => {
        const d = path(t, area.outline);
        return (
          <g key={area.id} data-area={area.id}>
            <path d={d} fill={PLAN_TONES[area.tone ?? 'neutral']} />
            {area.kind === 'outdoor' && <path d={d} fill={`url(#${id}-dots)`} />}
            {area.kind === 'stairs' && <path d={d} fill={`url(#${id}-stairs)`} />}
            <path
              data-outline=""
              d={d}
              fill="none"
              stroke={cssVar(PLAN_PAINT.outline)}
              strokeWidth={1}
            />
          </g>
        );
      })}
      {ghost && (
        <g data-ghost="" opacity={0.35}>
          {ghost.walls.map((w) => (
            <path
              key={w.id}
              d={path(t, wallQuad(w))}
              fill="none"
              stroke={cssVar('plan-wall')}
              strokeDasharray="4 3"
            />
          ))}
        </g>
      )}
      {traces && (
        <g data-traces="" opacity={0.5} fill="none" stroke={cssVar('fg-subtle')} strokeWidth={1}>
          {traces.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: guide lines have no identity and never reorder
            <path key={i} d={path(t, line, false)} />
          ))}
        </g>
      )}
      {markers.map((m) => {
        const d = cone(t, m);
        return (
          d && (
            <path
              key={m.id}
              data-cone={m.id}
              d={d}
              fill={cssVar(PLAN_PAINT.cone)}
              fillOpacity={CONE_WASH}
              stroke={cssVar(PLAN_PAINT.cone)}
              strokeWidth={1.5}
              strokeLinejoin="round"
            />
          )
        );
      })}
      {floor.walls.map((w) => (
        <WallShape key={w.id} t={t} floor={floor} wall={w} />
      ))}
      {floor.openings.map((o) => {
        const wall = walls.get(o.wallId);
        return wall && <OpeningShape key={o.id} t={t} wall={wall} o={o} />;
      })}
      {children}
    </svg>
  );
}

export const areaName = (a: PlanArea): string =>
  a.label || (a.kind === 'stairs' ? 'Stairs' : 'Unnamed area');

/** Each area's name and note on a solid chip, at the point furthest from its edges. */
export function PlanLabels({
  floor,
  transform,
  markers = [],
}: {
  floor: PlanFloor;
  transform: PlanTransform;
  markers?: readonly PlanMarker[];
}) {
  const taken = markers.map((m) => planToScreen(transform, m));
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-clip">
      {floor.areas.map((area) => {
        const stairs = area.kind === 'stairs';
        const text =
          stairs && area.label && area.label !== 'Stairs' ? `Stairs ${area.label}` : areaName(area);
        const place = placeLabel(
          area.outline.map((p) => planToScreen(transform, p)),
          planToScreen(transform, labelPoint(area.outline)),
          text,
          area.note,
          taken,
        );
        return (
          <span
            key={area.id}
            data-label={area.id}
            style={{ left: place.at.x, top: place.at.y, maxWidth: place.maxWidth }}
            className="absolute flex w-max -translate-x-1/2 -translate-y-1/2 flex-col items-center rounded-sm bg-surface-solid px-1.5 py-0.5 text-center text-fg [font:var(--t-small)]"
          >
            <span className="max-w-full truncate">{text}</span>
            {place.note && <span className="max-w-full truncate text-fg-muted">{area.note}</span>}
          </span>
        );
      })}
    </div>
  );
}

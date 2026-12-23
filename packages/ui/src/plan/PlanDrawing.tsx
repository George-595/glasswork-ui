/* The floor as SVG and its labels as HTML chips, shared by PlanView and PlanEditor. Both layers
   are hidden from assistive tech: the view lists areas in words, the editor in its side form. */
import { cssVar } from '@apps/colors';
import { Fragment, useId } from 'react';
import { Icon } from '../icons/Icon';
import { cn } from '../lib/cn';
import { areaOfMarker } from './cluster';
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
import { labelBox, placeLabel } from './labels';
import {
  edgeCover,
  GLOW_ALPHA,
  glowHue,
  glowHues,
  glowRadius,
  highlightAlpha,
  lockWord,
  openingName,
} from './live';
import type { LockPlace } from './locks';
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
function OpeningShape({
  t,
  wall,
  o,
  states,
}: {
  t: PlanTransform;
  wall: PlanWall;
  o: PlanOpening;
  states?: boolean;
}) {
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
  // not known to be open or shut: dashed, with a question mark, claiming neither
  const unknown = states && o.state === undefined;
  const dash = unknown ? '4 3' : undefined;
  const query = planToScreen(t, {
    x: hinge.x + (d.x + n.x) * o.width * 0.38,
    y: hinge.y + (d.y + n.y) * o.width * 0.38,
  });
  const a = planToScreen(t, tip);
  const b = planToScreen(t, end);
  return (
    <g data-opening={o.id} data-unknown={unknown ? '' : undefined} stroke={ink} fill="none">
      <path d={path(t, [hinge, tip], false)} strokeWidth={2} strokeDasharray={dash} />
      {/* from the leaf's tip round to the far jamb; screen y is down, so this turns clockwise */}
      <path
        d={`M${a.x} ${a.y}A${r} ${r} 0 0 1 ${b.x} ${b.y}`}
        stroke={stroke ?? cssVar(PLAN_PAINT.detail)}
        strokeWidth={1}
        strokeDasharray={dash}
      />
      {unknown && (
        <text
          x={query.x}
          y={query.y}
          textAnchor="middle"
          dominantBaseline="central"
          stroke="none"
          fill={ink}
          className="[font:var(--t-small)]"
        >
          ?
        </text>
      )}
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
  /** Draws what is known of things now: a door with no state is drawn as unknown. */
  states?: boolean;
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
  states,
  children,
}: PlanDrawingProps) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const walls = new Map(floor.walls.map((w) => [w.id, w]));
  const glowing = markers.filter((m) => m.glow);
  const clip = (area: PlanArea) => `${id}-in-${floor.areas.indexOf(area)}`;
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
        {glowHues(glowing).map((hue) => (
          <radialGradient key={hue} id={`${id}-glow-${hue}`}>
            <stop offset="0" stopColor={cssVar(hue)} stopOpacity={GLOW_ALPHA} />
            <stop offset="1" stopColor={cssVar(hue)} stopOpacity={0} />
          </radialGradient>
        ))}
        {(glowing.length > 0 || floor.areas.some((a) => a.outlined)) &&
          floor.areas.map((area) => (
            <clipPath key={area.id} id={clip(area)}>
              <path d={path(t, area.outline)} />
            </clipPath>
          ))}
      </defs>
      {floor.areas.map((area) => {
        const d = path(t, area.outline);
        return (
          <g key={area.id} data-area={area.id}>
            <path d={d} fill={PLAN_TONES[area.tone ?? 'neutral']} />
            {area.kind === 'outdoor' && <path d={d} fill={`url(#${id}-dots)`} />}
            {area.kind === 'stairs' && <path d={d} fill={`url(#${id}-stairs)`} />}
            {highlightAlpha(area.highlight) > 0 && (
              <path
                data-highlight=""
                d={d}
                fill={cssVar(PLAN_PAINT.live)}
                fillOpacity={highlightAlpha(area.highlight)}
              />
            )}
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
      {glowing.map((m) => {
        const at = planToScreen(t, m);
        const area = areaOfMarker(m, floor.areas);
        const glow = m.glow as NonNullable<typeof m.glow>;
        return (
          // light stops at its room's edge
          <g key={m.id} clipPath={area && `url(#${clip(area)})`}>
            <circle
              data-glow={m.id}
              cx={at.x}
              cy={at.y}
              r={glowRadius(glow.level) * t.scale}
              fill={`url(#${id}-glow-${glowHue(glow.role)})`}
            />
          </g>
        );
      })}
      {/* under the walls, and wide enough for 2 px to show inside their faces */}
      {floor.areas
        .filter((a) => a.outlined)
        .map((area) => (
          <g key={area.id} data-outlined={area.id} clipPath={`url(#${clip(area)})`}>
            {area.outline.map((a, i) => {
              const b = area.outline[(i + 1) % area.outline.length] as PlanPoint;
              return (
                <path
                  // biome-ignore lint/suspicious/noArrayIndexKey: an outline's edges are its corners' order
                  key={i}
                  d={path(t, [a, b], false)}
                  stroke={cssVar(PLAN_PAINT.live)}
                  strokeWidth={2 * (edgeCover(floor.walls, a, b) * t.scale + 2)}
                  strokeLinecap="square"
                />
              );
            })}
          </g>
        ))}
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
        return wall && <OpeningShape key={o.id} t={t} wall={wall} o={o} states={states} />;
      })}
      {children}
    </svg>
  );
}

export const areaName = (a: PlanArea): string =>
  a.label || (a.kind === 'stairs' ? 'Stairs' : 'Unnamed area');

/** A closed or open lock for each opening that says whether it is locked, where `placeLocks` put
    it. `named` gives each its words; without it they are hidden, for a view that lists its openings
    already. */
export function PlanLocks({ locks, named }: { locks: readonly LockPlace[]; named?: boolean }) {
  return locks.map(({ opening: o, at, from }) => (
    <Fragment key={o.id}>
      {from && (
        <svg
          aria-hidden="true"
          data-leader={o.id}
          className="pointer-events-none absolute inset-0 size-full overflow-visible"
        >
          <line x1={from.x} y1={from.y} x2={at.x} y2={at.y} stroke={cssVar('fg')} />
          <circle cx={from.x} cy={from.y} r={2.5} fill={cssVar('fg')} />
        </svg>
      )}
      <span
        data-lock={o.id}
        {...(named ? { role: 'img', 'aria-label': openingName(o) } : { 'aria-hidden': true })}
        style={{ left: at.x, top: at.y }}
        className="pointer-events-none absolute grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-solid border-border-strong bg-surface-solid text-fg"
      >
        <Icon name={o.locked ? 'lock' : 'lock-open'} size={12} />
      </span>
    </Fragment>
  ));
}

/** Where each area's chip goes, and the patch it takes. Worked out from where the markers truly
    are, so the buttons can then be kept off the chips without the two chasing each other. */
export function placeAreaNames(
  floor: PlanFloor,
  transform: PlanTransform,
  markers: readonly PlanMarker[],
) {
  const locks = floor.openings.flatMap((o) => {
    const wall = lockWord(o) && floor.walls.find((w) => w.id === o.wallId);
    return wall ? [planToScreen(transform, pointAlong(wall, o.offset))] : [];
  });
  const taken = [...markers.map((m) => planToScreen(transform, m)), ...locks];
  return floor.areas.map((area) => {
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
    return { area, text, place, box: labelBox(place, text, area.note) };
  });
}

/** Each area's name and note on a solid chip, at the point furthest from its edges. */
export function PlanLabels({ names }: { names: ReturnType<typeof placeAreaNames> }) {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-clip">
      {names.map(({ area, text, place }) => (
        <span
          key={area.id}
          data-label={area.id}
          style={{ left: place.at.x, top: place.at.y, maxWidth: place.maxWidth }}
          className="absolute flex w-max -translate-x-1/2 -translate-y-1/2 flex-col items-center rounded-sm bg-surface-solid px-1.5 py-0.5 text-center text-fg [font:var(--t-small)]"
        >
          <span className={cn('max-w-full', !place.wrap && 'truncate')}>{text}</span>
          {place.note && <span className="max-w-full truncate text-fg-muted">{area.note}</span>}
        </span>
      ))}
    </div>
  );
}

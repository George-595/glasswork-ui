/* What a plan shows of things as they are now: a light's glow, a locked door, an area that just
   saw something. Pure, shared by the flat plan and the 3D scene. Every field it reads is optional.
   A plan with none of them is drawn as it always was, but for one thing: on the flat plan a door
   with no state is drawn dashed with a question mark, and called unknown, on purpose, so that it
   is never taken to be shut. */
import type { Role } from '@glassyard/colors';
import { projectOnSegment, wallDirection } from './geometry';
import type { PlanArea, PlanMarker, PlanOpening, PlanPoint, PlanWall } from './types';

/** A glow's strength at its middle; it fades to nothing at its rim. */
export const GLOW_ALPHA = 0.55;
/** A highlight of 1 washes its area with this much of `info`. */
export const HIGHLIGHT_ALPHA = 0.25;

const unit = (n: number | undefined) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n ?? 0)) : 0);

export const highlightAlpha = (highlight: number | undefined) => HIGHLIGHT_ALPHA * unit(highlight);

/** A glow's radius on the floor, mm. */
export const glowRadius = (level: number) => 600 + 1200 * unit(level);

/* warm and cool white light: a status role's hue is an ink on a pale theme, not lamplight */
const WHITE_LIGHT: Partial<Record<Role, Role>> = {
  'warning-soft': 'plan-glow',
  'info-soft': 'plan-glow-cool',
};

/** The colour a glow is painted in. `warning-soft` and `info-soft` say warm and cool light; any
    other `-soft` role is a faint wash of its hue, and a glow, fading by itself, takes the hue. */
export const glowHue = (role: Role): Role =>
  WHITE_LIGHT[role] ?? (role.replace(/-soft$/, '') as Role);

/** The hues a set of markers glows in, each once, in order. */
export const glowHues = (markers: readonly PlanMarker[]): Role[] => [
  ...new Set(markers.flatMap((m) => (m.glow ? [glowHue(m.glow.role)] : []))),
];

/** What an area shows by colour or an edge, in words, where its note does not already say. */
export const areaWords = (a: PlanArea): string[] =>
  a.note
    ? []
    : [
        ...(highlightAlpha(a.highlight) > 0 ? ['highlighted'] : []),
        ...(a.outlined ? ['outlined'] : []),
      ];

/** "locked", "unlocked" or nothing, for an opening. Only a plain true or false is an answer: a
    `null` out of someone's JSON must not read as unlocked. */
export const lockWord = (o: PlanOpening): 'locked' | 'unlocked' | null =>
  typeof o.locked !== 'boolean' ? null : o.locked ? 'locked' : 'unlocked';

/** The opening in words: its label and state, and whether it is locked unless the label says. */
export function openingName(o: PlanOpening): string {
  const word = lockWord(o);
  const said = word && new RegExp(`\\b${word}\\b`, 'i').test(o.label ?? '');
  const door = o.kind === 'door' && (o.label || word);
  // a door nobody has a reading for is said to be unknown, never left to be taken as shut
  const unsaid = door && !/\b(open|closed|unknown)\b/i.test(o.label ?? '');
  const state = o.state ?? (unsaid ? 'state unknown' : undefined);
  return [o.label || (word ? 'Door' : ''), state, !said && word].filter(Boolean).join(', ');
}

/** How far a wall lying along the edge a to b reaches into the area from it, mm. */
export function edgeCover(walls: readonly PlanWall[], a: PlanPoint, b: PlanPoint): number {
  const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  let cover = 0;
  for (const wall of walls) {
    const d = wallDirection(wall);
    if (Math.abs(d.x * (b.y - a.y) - d.y * (b.x - a.x)) / length > 0.05) continue;
    if (projectOnSegment(middle, wall.a, wall.b).distance <= wall.thickness / 2)
      cover = Math.max(cover, wall.thickness / 2);
  }
  return cover;
}

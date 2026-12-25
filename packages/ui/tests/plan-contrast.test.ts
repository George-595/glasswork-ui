/* What the plan draws on what, measured from the real role values in every theme. A see-through
   role is composited first, over the card the plan lies on. */
import { contrast, flatten, type Role, THEMES } from '@glassyard/colors';
import { describe, expect, it } from 'vitest';
import { CONE_WASH, PLAN_PAINT } from '../src/plan/paint';
import { LIGHT_MIN } from '../src/plan/scene/shaders';

const TONES = ['brand-soft', 'info-soft', 'success-soft', 'warning-soft', 'danger-soft'] as const;

const channels = (colour: string) =>
  [1, 3, 5].map((i) => Number.parseInt(colour.slice(i, i + 2), 16));
const hex = (values: number[]) =>
  `#${values.map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`;

/** An opaque #rrggbb as the shader lights it: each channel by the factor. */
const lit = (colour: string, light: number) => hex(channels(colour).map((n) => n * light));

/** `over` at an opacity on an opaque ground. */
const mix = (ground: string, over: string, alpha: number) => {
  const top = channels(over);
  return hex(channels(ground).map((n, i) => n + ((top[i] ?? 0) - n) * alpha));
};

/** The lowest contrast of an ink over any of the grounds. */
const least = (on: readonly string[], ink: string) => Math.min(...on.map((c) => contrast(ink, c)));

describe.each(Object.entries(THEMES))('the plan in %s', (_name, theme) => {
  const { roles, backdropPeak } = theme;
  const cards = [
    roles['surface-solid'],
    flatten([roles.canvas, roles.surface]),
    flatten([roles.canvas, backdropPeak, roles.surface]),
  ];
  const floors = (role: Role) => cards.map((card) => flatten([card, roles[role]]));
  const floor = floors(PLAN_PAINT.floor);
  const toned = TONES.flatMap(floors);

  it.each([
    ['the edge of the glass', PLAN_PAINT.glassEdge],
    ['a wall', PLAN_PAINT.wall],
    ['a door leaf', PLAN_PAINT.doorLeaf],
    ['a view cone’s edge', PLAN_PAINT.cone],
    ['dots, stair lines and door swings', PLAN_PAINT.detail],
    ['a tread', PLAN_PAINT.tread],
    ['the outline', PLAN_PAINT.outline],
  ] as const)('shows %s on the floor, toned or not, at 3:1', (_what, ink) => {
    expect(least([...floor, ...toned], roles[ink])).toBeGreaterThanOrEqual(3);
  });

  // a toned door lies on a floor; a toned window's lines lie beside its wall, on floor or page
  it.each(['brand', 'info', 'success', 'warning', 'danger'] as const)(
    'shows the %s tone of a door or window at 3:1 on every floor and on the page',
    (tone) => {
      const page = [roles.canvas, flatten([roles.canvas, backdropPeak]), ...cards];
      expect(least([...floor, ...toned, ...page], roles[tone])).toBeGreaterThanOrEqual(3);
    },
  );

  it('shows the outline on the page at 3:1, so a room with no wall has an edge', () => {
    const page = [roles.canvas, flatten([roles.canvas, backdropPeak]), ...cards];
    expect(least(page, roles[PLAN_PAINT.outline])).toBeGreaterThanOrEqual(3);
  });

  it('shows a cone’s edge over its own wash at 3:1', () => {
    const cone = roles[PLAN_PAINT.cone];
    const washed = floor.map((ground) => mix(ground, cone, CONE_WASH));
    expect(least(washed, roles[PLAN_PAINT.cone])).toBeGreaterThanOrEqual(3);
  });

  it('shows the frame round a pane, and a step’s front edge on its tread, at 3:1', () => {
    expect(contrast(roles[PLAN_PAINT.glassEdge], roles[PLAN_PAINT.glass])).toBeGreaterThanOrEqual(
      3,
    );
    expect(contrast(roles[PLAN_PAINT.nosing], roles[PLAN_PAINT.tread])).toBeGreaterThanOrEqual(3);
  });

  // a lit face is the role times its light; the shaded side and the lit side both have to read
  it.each([LIGHT_MIN, 1])('shows a wall side lit at %s on the floor and under its top', (light) => {
    const side = lit(roles[PLAN_PAINT.wallSide], light);
    expect(least(floor, side)).toBeGreaterThanOrEqual(3);
    expect(contrast(roles[PLAN_PAINT.wallTop], side)).toBeGreaterThanOrEqual(3);
  });
});

/* The scene's colours as slots: each vertex holds a slot, and the shader holds what each slot's
   role resolves to, opacity included (the tone roles are washes). Tiny on purpose: PlanScene reads it without fetching the engine. */
import { PLAN_PAINT } from '../paint';

export const PALETTE_ROLES = [
  ...new Set([
    ...Object.values(PLAN_PAINT),
    'brand-soft' as const,
    'info-soft' as const,
    'success-soft' as const,
    'warning-soft' as const,
    'danger-soft' as const,
  ]),
];

export type PaletteRole = (typeof PALETTE_ROLES)[number];

export const slot = (role: PaletteRole): number => PALETTE_ROLES.indexOf(role);

/** Slots after the fixed ones, for the hues this model's markers glow in. */
export const GLOW_SLOTS = 12;
/** Added to a slot for a vertex that fades to nothing: a glow's rim. */
export const RIM = 128;

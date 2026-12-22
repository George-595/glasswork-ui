/* The scene's colours as slots: each vertex holds a slot, and the shader holds what each slot's
   role resolves to. Tiny on purpose: PlanScene reads it without fetching the engine. */
export const PALETTE_ROLES = [
  'plan-wall',
  'plan-wall-top',
  'plan-glass',
  'plan-cone',
  'plan-ground',
  'brand-soft',
  'info-soft',
  'success-soft',
  'warning-soft',
  'danger-soft',
] as const;

export type PaletteRole = (typeof PALETTE_ROLES)[number];

export const slot = (role: PaletteRole): number => PALETTE_ROLES.indexOf(role);

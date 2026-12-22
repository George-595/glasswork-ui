/* The scene's colours as slots: each vertex holds a slot, and the shader holds what each slot's
   role resolves to, opacity included (the tone roles are washes). Tiny on purpose: PlanScene reads it without fetching the engine. */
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
  // what a tone's wash lies on, as the 2D plan's does on its card
  'surface-solid',
] as const;

export type PaletteRole = (typeof PALETTE_ROLES)[number];

export const slot = (role: PaletteRole): number => PALETTE_ROLES.indexOf(role);

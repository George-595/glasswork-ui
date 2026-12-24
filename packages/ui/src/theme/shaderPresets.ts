/* The names of the shader backdrops: a reader's choice, kept in the theme cookie. What each one
   draws is in effects/shaders/presets.ts. */
export const SHADER_PRESETS = ['mesh', 'liquid-metal', 'aurora-noise', 'glass-caustics'] as const;
export type ShaderPreset = (typeof SHADER_PRESETS)[number];

export function isShaderPreset(value: unknown): value is ShaderPreset {
  return typeof value === 'string' && (SHADER_PRESETS as readonly string[]).includes(value);
}

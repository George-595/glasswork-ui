/* One program in GLSL ES 1.00 (WebGL 2 and 1 both run it). Each vertex names a palette slot;
   walls' upright faces are shaded by where they face, flat faces are not. Output is
   premultiplied. */
import { GLOW_SLOTS, PALETTE_ROLES } from './palette';

/** How much of its colour a wall face turned from the light keeps (one facing it keeps all).
    High enough that a shaded side is still 3:1 against the floor and against the cut top. */
export const LIGHT_MIN = 0.85;
const MID = (1 + LIGHT_MIN) / 2;

export const VERTEX_SHADER = `
attribute vec3 aPosition;
attribute vec3 aNormal;
attribute float aColour;
uniform mat4 uViewProjection;
uniform vec4 uPalette[${PALETTE_ROLES.length + GLOW_SLOTS}];
varying vec4 vColour;
void main() {
  // from LIGHT_MIN on the side turned away from the light to 1.0 on the side facing it
  float side = ${MID.toFixed(4)} + ${(1 - MID).toFixed(4)} * dot(aNormal.xz, vec2(-0.45, 0.89));
  float light = aNormal.y > 0.5 ? 1.0 : aNormal.y < -0.5 ? ${LIGHT_MIN} : side;
  // on a face that looks up, x is how far it has faded out: a glow's rim is 1, all else 0
  float fade = aNormal.y > 0.5 ? aNormal.x : 0.0;
  vec4 colour = uPalette[int(aColour + 0.5)];
  vColour = vec4(colour.rgb * light, colour.a * (1.0 - fade));
  gl_Position = uViewProjection * vec4(aPosition, 1.0);
}
`;

export const FRAGMENT_SHADER = `
precision mediump float;
uniform float uAlpha;
varying vec4 vColour;
void main() {
  float alpha = vColour.a * uAlpha;
  gl_FragColor = vec4(vColour.rgb * alpha, alpha);
}
`;

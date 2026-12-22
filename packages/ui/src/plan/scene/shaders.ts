/* One program in GLSL ES 1.00 (WebGL 2 and 1 both run it). Each vertex names a palette slot;
   walls' upright faces are shaded by where they face, flat faces are not. Output is
   premultiplied. */
import { PALETTE_ROLES } from './palette';

export const VERTEX_SHADER = `
attribute vec3 aPosition;
attribute vec3 aNormal;
attribute float aColour;
uniform mat4 uViewProjection;
uniform vec4 uPalette[${PALETTE_ROLES.length}];
varying vec4 vColour;
void main() {
  // 0.72 on the side turned away from the light to 1.0 on the side facing it
  float side = 0.86 + 0.14 * dot(aNormal.xz, vec2(-0.45, 0.89));
  float light = aNormal.y > 0.5 ? 1.0 : aNormal.y < -0.5 ? 0.72 : side;
  vec4 colour = uPalette[int(aColour + 0.5)];
  vColour = vec4(colour.rgb * light, colour.a);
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

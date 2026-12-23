/* One quad a splat, GLSL ES 3.00. A splat is a Gaussian in space: covariance R S Sᵀ Rᵀ from its
   rotation R and scale S. Near its centre the perspective divide is close to linear, so with J
   its Jacobian at the centre the splat on screen is the 2D Gaussian with covariance
   (J V R S)(J V R S)ᵀ, V being the view. The quad spans that Gaussian's two axes out to √8
   standard deviations; the fragment shader fills it. Output is premultiplied. */

/** The furthest a quad reaches from its centre, pixels: half of 1 024 across. */
export const MOST_REACH = 512;

export const SPLAT_VERTEX = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uSplats;
uniform mat4 uModel;
uniform mat4 uView;
uniform mat4 uProjection;
uniform vec2 uViewport;
uniform vec3 uMin;
uniform vec3 uRange;
uniform vec2 uLog;
uniform float uCut;
layout(location = 0) in uint aIndex;
out vec4 vColour;
out vec2 vDeviations;

void drop() {
  gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
}

void main() {
  uvec4 t = texelFetch(uSplats, ivec2(int(aIndex % 1024u), int(aIndex / 1024u)), 0);
  vec3 packed = vec3(float(t.x & 0xffffu), float(t.x >> 16), float(t.y & 0xffffu));
  vec4 world = uModel * vec4(uMin + packed / 65535.0 * uRange, 1.0);
  if (world.y > uCut) { drop(); return; }
  vec4 eye = uView * world;
  float away = -eye.z;
  if (away < 0.1) { drop(); return; }
  vec4 centre = uProjection * eye;
  if (abs(centre.x) > 1.5 * centre.w || abs(centre.y) > 1.5 * centre.w) { drop(); return; }

  vec3 scale = exp(uLog.x + vec3(float((t.y >> 16) & 255u), float(t.y >> 24), float(t.z & 255u))
    / 255.0 * uLog.y);
  // three signed bytes: shift each to the top, then back with its sign
  ivec3 turn = ivec3(int(t.z << 16), int(t.z << 8), int(t.z)) >> 24;
  vec3 q = clamp(vec3(turn) / 127.0, -1.0, 1.0);
  float w = sqrt(max(0.0, 1.0 - dot(q, q)));
  mat3 rotation = mat3(
    1.0 - 2.0 * (q.y * q.y + q.z * q.z), 2.0 * (q.x * q.y + w * q.z), 2.0 * (q.x * q.z - w * q.y),
    2.0 * (q.x * q.y - w * q.z), 1.0 - 2.0 * (q.x * q.x + q.z * q.z), 2.0 * (q.y * q.z + w * q.x),
    2.0 * (q.x * q.z + w * q.y), 2.0 * (q.y * q.z - w * q.x), 1.0 - 2.0 * (q.x * q.x + q.y * q.y));
  mat3 axes = mat3(uView) * mat3(uModel) * rotation
    * mat3(scale.x, 0.0, 0.0, 0.0, scale.y, 0.0, 0.0, 0.0, scale.z);

  vec2 focal = vec2(uProjection[0][0], uProjection[1][1]) * uViewport * 0.5;
  // J's two rows times the axes
  vec3 across = vec3(axes[0].x, axes[1].x, axes[2].x);
  vec3 up = vec3(axes[0].y, axes[1].y, axes[2].y);
  vec3 back = vec3(axes[0].z, axes[1].z, axes[2].z);
  vec3 u = focal.x / away * (across + eye.x / away * back);
  vec3 v = focal.y / away * (up + eye.y / away * back);
  // a third of a pixel of blur keeps a splat thinner than a pixel from flickering
  float a = dot(u, u) + 0.3;
  float b = dot(u, v);
  float c = dot(v, v) + 0.3;
  float middle = (a + c) * 0.5;
  float spread = length(vec2((a - c) * 0.5, b));
  float major = middle + spread;
  float minor = max(middle - spread, 0.1);
  vec2 first = abs(b) > 1e-6 ? normalize(vec2(b, major - a))
    : a >= c ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec2 second = vec2(-first.y, first.x);
  vec2 deviation = sqrt(vec2(major, minor));
  vec2 reach = min(deviation * sqrt(8.0), vec2(${MOST_REACH}.0));

  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  vec2 offset = first * corner.x * reach.x + second * corner.y * reach.y;
  vDeviations = corner * reach / deviation;
  vColour = vec4(float(t.w & 255u), float((t.w >> 8) & 255u), float((t.w >> 16) & 255u),
    float(t.w >> 24)) / 255.0;
  gl_Position = centre + vec4(offset / (uViewport * 0.5) * centre.w, 0.0, 0.0);
}
`;

export const SPLAT_FRAGMENT = `#version 300 es
precision mediump float;
in vec4 vColour;
in vec2 vDeviations;
out vec4 colour;

void main() {
  float squared = dot(vDeviations, vDeviations);
  if (squared > 8.0) discard;
  float alpha = vColour.a * exp(-0.5 * squared);
  colour = vec4(vColour.rgb * alpha, alpha);
}
`;

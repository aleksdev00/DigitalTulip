// Digital Tulip - particle fragment shader (GLSL ES 3.00), additive blending.
precision highp float;

in vec3  vColor;
in float vAlpha;

out vec4 fragColor;

void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(d, d);
  if (r2 > 1.0) discard;
  float core = exp(-r2 * 3.4);
  float halo = exp(-r2 * 1.15) * 0.34;
  float a = core + halo;
  fragColor = vec4(vColor * a, a * vAlpha);
}

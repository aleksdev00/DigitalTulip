// Digital Tulip - final composite: scene + bloom + atmosphere + grade.
precision highp float;

in vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uTime;
uniform float uAspect;
uniform float uBloomStrength;
uniform float uExposure;
uniform float uVignette;
uniform float uBgGlow;
out vec4 fragColor;

vec3 aces(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec2 uv = vUv;
  vec3 scene = texture(uScene, uv).rgb;
  vec3 bloom = texture(uBloom, uv).rgb;
  vec3 col = scene + bloom * uBloomStrength;

  // dark, slightly purple atmosphere around the flower
  vec2 dv = (uv - vec2(0.5, 0.46));
  dv.x *= uAspect;
  float radial = exp(-dot(dv, dv) * 2.4);
  col += PAL_BG * 1.4 + PAL_DEEP * radial * uBgGlow;

  col = aces(col * uExposure);

  // vignette
  vec2 q = (uv - 0.5);
  q.x *= uAspect * 0.85;
  float vig = smoothstep(0.95, 0.18, length(q));
  col *= mix(1.0 - uVignette, 1.0, vig);

  col = pow(max(col, 0.0), vec3(1.0 / 2.2));

  // subtle dither to avoid banding in the dark gradients
  float n = fract(sin(dot(uv * vec2(1920.0, 1080.0) + uTime, vec2(12.9898, 78.233))) * 43758.5453);
  col += (n - 0.5) * 0.010;

  fragColor = vec4(col, 1.0);
}

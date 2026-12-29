// Digital Tulip - particle vertex shader (GLSL ES 3.00).
// Shared verbatim by WebGL2 (Windows/web) and the Android WebView shell.
//
// Every particle is one point sprite. Its assembled position comes from the
// shared tulip geometry; its scattered state, drift, turbulence and burst are
// computed here on the GPU from a per-particle seed.

precision highp float;

layout(location = 0) in vec3 aTarget;   // normalized 0..1, decoded with uHalf
layout(location = 1) in vec4 aParams;   // x = seed, y = tint, z = order, w = size
layout(location = 2) in float aKind;    // 0 = flower head, 1 = stem/receptacle, 2 = leaf
layout(location = 3) in float aShade;   // baked light + occlusion, 0..1

uniform mat4  uViewProj;
uniform vec3  uHalf;        // decode half extent of the packed positions
uniform vec3  uCenter;      // flower center (burst origin)
uniform float uTime;
uniform float uForm;        // 0 = fully scattered, 1 = fully assembled
uniform float uBurst;       // 0..1 dispersal impulse
uniform float uReveal;      // 0..1 global visibility ramp
uniform float uProjScale;   // pixels per world unit at unit distance
uniform float uPointScale;  // quality / density scaling for point size
uniform float uGlow;        // extra emission when the flower completes

out vec3  vColor;
out float vAlpha;

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

void main() {
  float seed = aParams.x;
  float h1 = hash11(seed * 97.31 + 1.7);
  float h2 = hash11(seed * 51.77 + 5.3);
  float h3 = hash11(seed * 13.17 + 9.1);

  vec3 target = (aTarget - 0.5) * (uHalf * 2.0);

  // -------- scattered start position --------
  vec3 dir = vec3(h1 - 0.5, (h2 - 0.5) * 0.9, h3 - 0.5);
  float dl = length(dir);
  dir = dl > 0.0001 ? dir / dl : vec3(0.0, 0.0, 1.0);
  float scatterR = 1.15 + 2.6 * h1;
  vec3 scattered = uCenter + dir * scatterR;
  scattered.y *= 0.92;

  // -------- organic drift while scattered --------
  vec3 drift = vec3(
    sin(uTime * 0.41 + seed * 31.0),
    cos(uTime * 0.35 + seed * 17.0),
    sin(uTime * 0.29 + seed * 23.0)
  ) * (0.06 + 0.09 * h2);

  // -------- assembly timing (per particle order) --------
  // The latest delay plus the settle window stays below 1.0, so every particle
  // is fully in place when uForm reaches 1. Nothing is left behind.
  float delay = clamp(aParams.z * 0.58 + (h1 - 0.5) * 0.04, 0.0, 0.60);
  float local = clamp((uForm - delay) / 0.38, 0.0, 1.0);
  float form = local * local * (3.0 - 2.0 * local);

  // -------- dispersal impulse --------
  float b = clamp(uBurst * 1.25 - h2 * 0.28, 0.0, 1.0);
  vec3 radial = vec3(target.x - uCenter.x, (target.y - uCenter.y) * 0.55, target.z - uCenter.z);
  vec3 outDir = normalize(radial * 1.35 + vec3(h1 - 0.5, h2 * 0.8 - 0.15, h3 - 0.5) * 1.05 + vec3(0.0, 0.22, 0.0));
  float burstAmount = pow(b, 1.45) * (0.55 + 1.75 * h3);

  // -------- living flower: tiny tremble when assembled --------
  vec3 tremble = vec3(
    sin(uTime * 0.9 + seed * 40.0),
    sin(uTime * 0.72 + seed * 28.0),
    sin(uTime * 0.83 + seed * 36.0)
  ) * 0.0030 * (0.6 + 0.8 * h3);

  vec3 p = scattered + drift;
  p = mix(p, target + tremble, form);

  // curved approach path while assembling
  float arc = sin(3.14159265 * form) * (0.10 + 0.22 * h2);
  p += vec3(
    sin(seed * 41.0 + uTime * 0.8),
    cos(seed * 33.0 + uTime * 0.7),
    sin(seed * 27.0 + uTime * 0.6)
  ) * arc;

  p += outDir * burstAmount * 1.55;

  vec4 clip = uViewProj * vec4(p, 1.0);

  // -------- visibility --------
  float revealThresh = h3 * 0.72;
  float reveal = smoothstep(revealThresh, revealThresh + 0.30, uReveal);
  float flash = exp(-pow((local - 0.92) * 5.0, 2.0)) * mix(0.9, 0.30, aParams.z);

  // Cull hidden and off-screen particles by moving them out of the clip volume.
  // This skips their fragment work completely.
  bool hidden = reveal <= 0.001;
  bool outside = clip.w <= 0.01 || abs(clip.x) > clip.w * 1.08 || abs(clip.y) > clip.w * 1.08;
  if (hidden || outside) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vColor = vec3(0.0);
    vAlpha = 0.0;
    return;
  }
  gl_Position = clip;

  // -------- point size with perspective --------
  float worldSize = mix(0.0021, 0.0056, aParams.w);
  float dist = max(0.15, clip.w);
  gl_PointSize = clamp(worldSize * (uProjScale / dist) * uPointScale, 1.0, 18.0);

  float depthShade = mix(0.72, 1.0, smoothstep(2.2, 5.2, dist));
  float emission = reveal * (0.46 + 0.28 * h3) * depthShade + flash * reveal * 0.7 + uGlow * 0.10;
  // Final assembled tulip is 30% less bright.
  emission *= mix(1.0, 0.70, smoothstep(0.55, 0.98, uForm));

  vec3 baseColor;
  if (aKind < 0.5) {
    baseColor = palette(aParams.y);
    // Top part of the flower head is 25% darker purple.
    float top = smoothstep(0.58, 0.90, target.y);
    baseColor = mix(baseColor, PAL_DEEP, top * 0.45);
    baseColor *= mix(1.0, 0.75, top);
  } else if (aKind < 1.5) {
    baseColor = stemColor(aParams.y);
  } else if (aKind < 2.5) {
    baseColor = leafColor(aParams.y);
  } else {
    baseColor = palette(aParams.y);
  }

  // Baked light and ambient occlusion give the petals, stem and leaves volume.
  float shade = mix(0.42, 1.28, aShade);

  vColor = baseColor * (shade * emission);
  vAlpha = reveal;
}

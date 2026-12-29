// Digital Tulip - palette (linear color space constants).
// Prepended after "#version 300 es" by both the desktop and Android loaders.
//
// Iconic Purple   #8B5CF6
// Deep Purple     #5B21B6
// Light Purple    #C4B5FD
// Lavender        #A78BFA
// Background      #050308

const vec3 PAL_DEEP     = vec3(0.105, 0.015, 0.468); // #5B21B6
const vec3 PAL_PURPLE   = vec3(0.258, 0.107, 0.922); // #8B5CF6
const vec3 PAL_LAVENDER = vec3(0.386, 0.258, 0.956); // #A78BFA
const vec3 PAL_LIGHT    = vec3(0.552, 0.462, 0.982); // #C4B5FD
const vec3 PAL_BG       = vec3(0.00152, 0.00091, 0.00243); // #050308

// Stem and leaf greens
const vec3 PAL_STEM_DEEP = vec3(0.012, 0.170, 0.045);
const vec3 PAL_STEM      = vec3(0.030, 0.330, 0.090);
const vec3 PAL_LEAF_DEEP = vec3(0.025, 0.270, 0.065);
const vec3 PAL_LEAF      = vec3(0.105, 0.620, 0.160);

vec3 stemColor(float t) {
  return mix(PAL_STEM_DEEP, PAL_STEM, clamp(t * 2.2, 0.0, 1.0));
}

vec3 leafColor(float t) {
  return mix(PAL_LEAF_DEEP, PAL_LEAF, clamp(t * 1.7 + 0.05, 0.0, 1.0));
}

vec3 palette(float t) {
  t = clamp(t, 0.0, 1.0);
  if (t < 0.36) return mix(PAL_DEEP, PAL_PURPLE, t / 0.36);
  if (t < 0.68) return mix(PAL_PURPLE, PAL_LAVENDER, (t - 0.36) / 0.32);
  return mix(PAL_LAVENDER, PAL_LIGHT, (t - 0.68) / 0.32);
}

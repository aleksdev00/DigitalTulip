// Digital Tulip - bright pass for the bloom chain.
precision highp float;

in vec2 vUv;
uniform sampler2D uScene;
uniform vec2 uTexel;
uniform float uThreshold;
out vec4 fragColor;

void main() {
  vec3 c = texture(uScene, vUv + uTexel * vec2(-0.5, -0.5)).rgb;
  c += texture(uScene, vUv + uTexel * vec2(0.5, -0.5)).rgb;
  c += texture(uScene, vUv + uTexel * vec2(-0.5, 0.5)).rgb;
  c += texture(uScene, vUv + uTexel * vec2(0.5, 0.5)).rgb;
  c *= 0.25;
  float l = max(c.r, max(c.g, c.b));
  float w = smoothstep(uThreshold, uThreshold * 2.0, l);
  fragColor = vec4(c * w, 1.0);
}

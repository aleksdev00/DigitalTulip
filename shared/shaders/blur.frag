// Digital Tulip - separable gaussian blur (9 taps) for the bloom chain.
precision highp float;

in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uDirection; // texel step * radius
out vec4 fragColor;

void main() {
  // Taps at 0, +-1, +-2, +-3 and +-4 times uDirection. The weights follow a
  // gaussian with sigma = 2. Dense taps matter here: a sparse kernel leaves
  // visible gaps, and every gap becomes a stripe once the low resolution
  // bloom buffer is stretched back to full screen.
  vec3 sum = texture(uTex, vUv).rgb * 0.204164;
  sum += (texture(uTex, vUv + uDirection).rgb + texture(uTex, vUv - uDirection).rgb) * 0.180174;
  sum += (texture(uTex, vUv + uDirection * 2.0).rgb + texture(uTex, vUv - uDirection * 2.0).rgb) * 0.123863;
  sum += (texture(uTex, vUv + uDirection * 3.0).rgb + texture(uTex, vUv - uDirection * 3.0).rgb) * 0.066282;
  sum += (texture(uTex, vUv + uDirection * 4.0).rgb + texture(uTex, vUv - uDirection * 4.0).rgb) * 0.027631;
  fragColor = vec4(sum, 1.0);
}

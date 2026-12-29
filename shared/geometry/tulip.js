/**
 * Digital Tulip - shared procedural tulip geometry.
 *
 * This module is the single source of truth for the flower shape. It produces a
 * packed binary particle table that BOTH the Windows (Electron/WebGL2) app and
 * the Android (WebView/WebGL2) app consume, so the geometry is identical on
 * every platform.
 *
 * Packed record layout, 12 bytes per particle, little endian:
 *   [0..1]  uint16  x   (0..65535 maps to [-halfExtent.x, +halfExtent.x])
 *   [2..3]  uint16  y
 *   [4..5]  uint16  z
 *   [6]     uint8   seed  (random value, drives per particle variation)
 *   [7]     uint8   tint  (position on the palette for the particle kind)
 *   [8]     uint8   order (formation order, 0 = first, 255 = last)
 *   [9]     uint8   size  (relative particle size)
 *   [10]    uint8   kind  (0 = flower head, 1 = stem/receptacle, 2 = leaf)
 *   [11]    uint8   shade (baked light + ambient occlusion, 0 = dark, 255 = lit)
 *
 * File header, 24 bytes:
 *   0..7    magic "DTULIP1\0"
 *   8..11   uint32  particle count
 *   12..15  float32 half extent (cube half size, world units)
 *   16..23  uint32  reserved (0)
 */

export const RECORD_BYTES = 12;
export const HEADER_BYTES = 24;
export const MAGIC = 'DTULIP1\u0000';

const TAU = Math.PI * 2;

/* ------------------------------------------------------------------ */
/* small math helpers                                                  */
/* ------------------------------------------------------------------ */

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

const norm3 = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross3 = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** Smooth piecewise interpolation through [u, value] keys. */
function curve(keys, u) {
  const x = clamp(u, 0, 1);
  for (let i = 0; i < keys.length - 1; i++) {
    const [u0, v0] = keys[i];
    const [u1, v1] = keys[i + 1];
    if (x <= u1 || i === keys.length - 2) {
      const t = x <= u0 ? 0 : (x - u0) / Math.max(1e-6, u1 - u0);
      const s = t * t * (3 - 2 * t); // cosine-ish easing keeps the silhouette smooth
      return lerp(v0, v1, s);
    }
  }
  return keys[keys.length - 1][1];
}

/** Build a sampling CDF over a weight function of u. */
function buildCdf(weight, samples = 256) {
  const cdf = new Float64Array(samples + 1);
  let acc = 0;
  for (let i = 0; i < samples; i++) {
    const u = (i + 0.5) / samples;
    acc += Math.max(1e-6, weight(u));
    cdf[i + 1] = acc;
  }
  for (let i = 1; i <= samples; i++) cdf[i] /= acc;
  return (r) => {
    let lo = 0;
    let hi = samples;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] <= r) lo = mid; else hi = mid;
    }
    const span = cdf[lo + 1] - cdf[lo];
    const frac = span > 0 ? (r - cdf[lo]) / span : 0.5;
    return (lo + frac) / samples;
  };
}

/* ------------------------------------------------------------------ */
/* baked lighting                                                      */
/* ------------------------------------------------------------------ */

// Key light from the upper left, slightly in front of the flower.
const LIGHT = norm3([-0.42, 0.72, 0.55]);

/**
 * Baked brightness for a surface normal. The result is 0..1 and is stored in
 * the spare record byte, then used by the shader as a brightness multiplier.
 */
function shade01(normal, ao = 1, rim = 0) {
  const ndl = Math.max(0, dot3(normal, LIGHT));
  return clamp(0.18 + 0.70 * ndl + 0.14 * ao + rim, 0, 1);
}

/* ------------------------------------------------------------------ */
/* flower shape definition                                             */
/* ------------------------------------------------------------------ */

export const SHAPE = {
  // Flower head: a closed tulip cup made of six tepals (3 outer + 3 inner).
  headBaseY: 0.12,
  headHeight: 0.87,
  petalCount: 6,
  innerWhorlScale: 0.915,
  innerWhorlRise: 0.022,
  innerHeightScale: 1.03,
  petalWidthScale: 0.94,
  // Stem: slim, gently curved.
  stemBottomY: -1.14,
  stemTopY: 0.10,
  stemBaseRadius: 0.036,
  stemTopRadius: 0.028,
  // Leaves: two broad, arching, channeled blades that clasp the stem.
  leaves: [
    { attachT: 0.16, azimuth: -1.62, reach: 0.58, rise: 0.94, width: 0.118, curve: 0.10 },
    { attachT: 0.34, azimuth: 1.38, reach: 0.52, rise: 0.86, width: 0.108, curve: 0.09 },
  ],
};

/* ---------------- petal curves ---------------- */

// Radius of the cup wall at height parameter u (0 base .. 1 tip).
const PETAL_RADIUS = [
  [0.00, 0.058], [0.05, 0.098], [0.12, 0.150], [0.22, 0.206],
  [0.34, 0.248], [0.48, 0.274], [0.62, 0.282], [0.74, 0.272],
  [0.84, 0.252], [0.92, 0.232], [1.00, 0.214],
];

// Half angular width of one petal at u. Adjacent petals overlap slightly at
// mid height and close together at the base and at the pointed tip.
const PETAL_HALF_ANGLE = [
  [0.00, 0.50], [0.08, 0.60], [0.20, 0.64], [0.40, 0.63],
  [0.60, 0.61], [0.76, 0.57], [0.88, 0.48], [0.96, 0.32], [1.00, 0.09],
];

const petalRadius = (u) => curve(PETAL_RADIUS, u);
const petalHalfAngle = (u) => curve(PETAL_HALF_ANGLE, u);
/** Petal tips curl slightly outward (reflexed). */
const petalFlare = (u) => 0.016 * Math.pow(smoothstep(0.80, 1.0, u), 1.4);
/** Cross-petal bulge creates the rounded lobes visible in the silhouette. */
const petalBulge = (u) => smoothstep(0.06, 0.45, u) * (1 - 0.45 * smoothstep(0.82, 1.0, u));

// Subtle per-petal variation so the six tepals are not identical.
const PETAL_VARIATION = (() => {
  const rnd = mulberry32(0x2f6e2b1);
  return Array.from({ length: SHAPE.petalCount }, () => ({
    angleOffset: (rnd() - 0.5) * 0.05,
    radScale: 1 + (rnd() - 0.5) * 0.03,
    heightScale: 1 + (rnd() - 0.5) * 0.02,
  }));
})();

/**
 * Petal surface point.
 * @param {number} index petal index 0..5 (even = outer whorl, odd = inner)
 * @param {number} u     0 at the base, 1 at the tip
 * @param {number} v     -1..1 across the width
 * @param {number} jitter small radial offset for particle thickness
 */
function petalPoint(index, u, v, jitter = 0) {
  const whorl = index % 2;
  const vary = PETAL_VARIATION[index];
  const angle = (index * TAU) / SHAPE.petalCount + vary.angleOffset;
  const scale = (whorl ? SHAPE.innerWhorlScale : 1.0) * vary.radScale;
  const widthScale = whorl ? SHAPE.petalWidthScale : 1.0;
  const heightScale = (whorl ? SHAPE.innerHeightScale : 1.0) * vary.heightScale;

  // Round the top edge: the petal edge drops away from the midrib.
  const uEff = u * (1 - 0.17 * v * v);

  const halfAngle = petalHalfAngle(uEff) * widthScale;
  const ang = angle + v * halfAngle;

  const bulge = 1 + 0.058 * (1 - v * v) * petalBulge(uEff);
  let r = petalRadius(uEff) * scale * bulge + petalFlare(uEff) * (0.35 + 0.65 * (1 - v * v));
  r += jitter;

  const y = SHAPE.headBaseY + (whorl ? SHAPE.innerWhorlRise : 0) + SHAPE.headHeight * uEff * heightScale;
  return [Math.sin(ang) * r, y, Math.cos(ang) * r, ang];
}

/** Outward normal of the petal surface, from finite differences. */
function petalNormal(index, u, v) {
  const e = 1e-3;
  const p = petalPoint(index, u, v, 0);
  const pu = sub3(
    petalPoint(index, Math.min(1, u + e), v, 0),
    petalPoint(index, Math.max(0, u - e), v, 0),
  );
  const pv = sub3(
    petalPoint(index, u, Math.min(1, v + e), 0),
    petalPoint(index, u, Math.max(-1, v - e), 0),
  );
  let n = norm3(cross3(pu, pv));
  const outward = [Math.sin(p[3]), 0.18, Math.cos(p[3])];
  if (dot3(n, outward) < 0) n = [-n[0], -n[1], -n[2]];
  return n;
}

/* ---------------- stem ---------------- */

function stemPoint(t) {
  // Gentle lean so the stem does not look like a ruler.
  const x = 0.035 * Math.sin(Math.PI * t * 0.85) - 0.012 * t;
  const y = lerp(SHAPE.stemBottomY, SHAPE.stemTopY, t);
  const z = 0.018 * Math.sin(Math.PI * t * 0.8);
  return [x, y, z];
}

function stemRadius(t) {
  return lerp(SHAPE.stemBaseRadius, SHAPE.stemTopRadius, Math.pow(t, 0.9));
}

/* ---------------- leaves ---------------- */

// Half-width shape of a leaf (0 base .. 1 tip): clasping base, broad middle,
// pointed tip.
const LEAF_WIDTH = [
  [0.00, 0.26], [0.08, 0.60], [0.20, 0.86], [0.35, 1.00], [0.55, 0.97],
  [0.72, 0.82], [0.86, 0.56], [0.95, 0.26], [1.00, 0.03],
];
const leafWidth = (s) => curve(LEAF_WIDTH, s);
/** Arch of the leaf: rises, peaks around 78%, then the tip droops gently. */
const leafArch = (s) => Math.sin(Math.PI * 0.64 * s) / Math.sin(Math.PI * 0.64);

function makeLeafFrame(leaf) {
  const az = leaf.azimuth;
  const r = [Math.sin(az), 0, Math.cos(az)]; // outward from the stem
  let t = [r[2], 0, -r[0]];                  // sideways, turned toward the viewer
  if (t[2] < 0) t = [-t[0], 0, -t[2]];
  const base = stemPoint(leaf.attachT);
  const rad = stemRadius(leaf.attachT) * 0.72;
  return {
    r,
    t,
    base: [base[0] + r[0] * rad, base[1], base[2] + r[2] * rad],
    leaf,
  };
}

/** Leaf blade surface point. */
function leafPoint(frame, s, v) {
  const { r, t, base, leaf } = frame;
  const w = leaf.width * leafWidth(s);
  const sx = leaf.reach * Math.pow(s, 1.15);
  const sy = leaf.rise * leafArch(s);

  // Width direction: perpendicular to the spine tangent inside the leaf plane.
  const e = 1e-3;
  const tx = leaf.reach * (Math.pow(Math.min(1, s + e), 1.15) - Math.pow(Math.max(0, s - e), 1.15));
  const ty = leaf.rise * (leafArch(Math.min(1, s + e)) - leafArch(Math.max(0, s - e)));
  const tl = Math.hypot(tx, ty) || 1;
  const wx = -ty / tl;
  const wy = tx / tl;

  const along = sx + wx * (v * w);
  const up = sy + wy * (v * w);
  // Channeled blade: midrib groove, edges lifted, gentle arch and waviness.
  const depth =
    leaf.curve * Math.pow(s, 1.5) +
    0.30 * (v * v - 0.55) * w +
    0.045 * w * Math.sin(s * 10.0 + v * 2.0) * v * v;

  return [
    base[0] + r[0] * along + t[0] * depth,
    base[1] + up,
    base[2] + r[2] * along + t[2] * depth,
  ];
}

/** Leaf blade normal, from finite differences, facing the viewer side. */
function leafNormal(frame, s, v) {
  const e = 2e-3;
  const s0 = Math.max(0, s - e);
  const s1 = Math.min(1, s + e);
  const v0 = Math.max(-1, v - e);
  const v1 = Math.min(1, v + e);
  const ps = sub3(leafPoint(frame, s1, v), leafPoint(frame, s0, v));
  const pv = sub3(leafPoint(frame, s, v1), leafPoint(frame, s, v0));
  let n = norm3(cross3(ps, pv));
  if (dot3(n, frame.t) < 0) n = [-n[0], -n[1], -n[2]];
  return n;
}

/* ------------------------------------------------------------------ */
/* particle table                                                      */
/* ------------------------------------------------------------------ */

class Table {
  constructor(capacity) {
    this.capacity = capacity;
    this.count = 0;
    this.px = new Float32Array(capacity);
    this.py = new Float32Array(capacity);
    this.pz = new Float32Array(capacity);
    this.seed = new Uint8Array(capacity);
    this.tint = new Uint8Array(capacity);
    this.order = new Uint8Array(capacity);
    this.size = new Uint8Array(capacity);
    this.kind = new Uint8Array(capacity);
    this.shade = new Uint8Array(capacity);
  }
  push(x, y, z, seed, tint, order, size, kind = 0, shade = 1) {
    if (this.count >= this.capacity) return;
    const i = this.count++;
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
    this.seed[i] = (seed * 255) | 0;
    this.tint[i] = clamp((tint * 255) | 0, 0, 255);
    this.order[i] = clamp((order * 255) | 0, 0, 255);
    this.size[i] = clamp((size * 255) | 0, 0, 255);
    this.kind[i] = kind;
    this.shade[i] = clamp((shade * 255) | 0, 0, 255);
  }
}

/**
 * Build the tulip particle table. There are no free dust particles: every
 * particle belongs to the flower, so nothing is left behind around it.
 * @param {object} [options]
 * @param {number} [options.total] total particle count (default 160000)
 * @param {number} [options.seed]  generator seed
 */
export function generateTulip(options = {}) {
  const total = options.total ?? 160000;
  const rnd = mulberry32(options.seed ?? 0x7a3f19);
  const t = new Table(total);

  const mix = {
    petals: 0.605,
    receptacle: 0.015,
    stem: 0.09,
    leaves: 0.29,
  };
  const budget = Object.fromEntries(Object.entries(mix).map(([k, v]) => [k, Math.round(v * total)]));

  /* ---------------- petals ---------------- */
  const petalAreaWeight = (u) => petalRadius(u) * petalHalfAngle(u) + 1e-4;
  const sampleU = buildCdf(petalAreaWeight);
  const perPetal = Math.floor(budget.petals / SHAPE.petalCount);
  for (let p = 0; p < SHAPE.petalCount; p++) {
    const whorl = p % 2;
    for (let i = 0; i < perPetal; i++) {
      const u = clamp(sampleU(rnd()), 0, 1);
      let v = rnd() * 2 - 1;
      const pick = rnd();
      if (pick < 0.16) v = (v < 0 ? -1 : 1) * (0.84 + 0.16 * rnd()); // crisp petal margin
      else if (pick < 0.30) v *= 0.16;                                // midrib detail
      const innerFace = rnd() < 0.14 ? -0.010 : 0;                    // a little depth
      const jitter = (rnd() - 0.5) * 0.005 + innerFace;
      const [x, y, z, ang] = petalPoint(p, u, v, jitter);
      const n = petalNormal(p, u, v);

      const depth = 0.5 + 0.5 * Math.cos(ang); // 1 = facing the viewer
      const ao = (0.50 + 0.50 * smoothstep(0.015, 0.24, u)) * (whorl ? 0.86 : 1.0);
      const rim = 0.05 * smoothstep(0.86, 1.0, Math.abs(v)) * smoothstep(0.25, 0.7, u);
      const shade = shade01(n, ao, rim);
      const tint = clamp(
        0.27 + 0.36 * u + 0.16 * Math.pow(Math.abs(v), 1.6) + 0.10 * depth + (rnd() - 0.5) * 0.10,
        0.03, 1,
      );
      const order = 0.28 + 0.62 * Math.pow(u, 1.1) + 0.05 * rnd();
      const size = 0.40 + 0.45 * rnd() * (0.75 + 0.35 * u);
      t.push(x, y, z, rnd(), tint, order, size, 0, shade);
    }
  }

  /* ---------------- receptacle (green base under the petals) ---------------- */
  for (let i = 0; i < budget.receptacle; i++) {
    const v = rnd(); // 0 stem top .. 1 under the petals
    const y = SHAPE.stemTopY + 0.115 * v;
    const r = lerp(SHAPE.stemTopRadius, 0.088, smoothstep(0, 0.72, v)) * (0.95 + 0.05 * rnd());
    const a = rnd() * TAU;
    const n = norm3([Math.sin(a), 0.22, Math.cos(a)]);
    const ao = 0.72 + 0.28 * v;
    const shade = shade01(n, ao);
    const tint = clamp(0.30 + 0.30 * v + (rnd() - 0.5) * 0.10, 0.05, 1);
    t.push(
      Math.sin(a) * r, y, Math.cos(a) * r,
      rnd(), tint,
      0.22 + 0.18 * v + 0.04 * rnd(),
      0.34 + 0.30 * rnd(),
      1, shade,
    );
  }

  /* ---------------- stem ---------------- */
  for (let i = 0; i < budget.stem; i++) {
    const along = Math.pow(rnd(), 0.9);
    const [sx, sy, sz] = stemPoint(along);
    const rad = stemRadius(along);
    const a = rnd() * TAU;
    const onSurface = rnd() < 0.86;
    const rr = onSurface ? rad * (0.92 + 0.08 * rnd()) : rad * Math.sqrt(rnd()) * 0.88;
    const n = norm3([Math.sin(a), 0.06, Math.cos(a)]);
    const ao = 0.82 + 0.18 * Math.sin(Math.PI * along);
    const shade = shade01(n, ao);
    const tint = clamp(0.12 + 0.30 * along + (rnd() - 0.5) * 0.10, 0.03, 1);
    t.push(
      sx + Math.sin(a) * rr,
      sy,
      sz + Math.cos(a) * rr,
      rnd(), tint,
      0.02 + 0.20 * along + 0.05 * rnd(),
      0.40 + 0.38 * rnd(),
      1, shade,
    );
  }

  /* ---------------- leaves ---------------- */
  const leafCount = Math.floor(budget.leaves / SHAPE.leaves.length);
  for (const leaf of SHAPE.leaves) {
    const frame = makeLeafFrame(leaf);
    for (let i = 0; i < leafCount; i++) {
      const s = Math.pow(rnd(), 0.85); // 0 base .. 1 tip
      let v = rnd() * 2 - 1;
      const pick = rnd();
      if (pick < 0.16) v = (v < 0 ? -1 : 1) * (0.85 + 0.15 * rnd()); // leaf margin
      else if (pick < 0.30) v *= 0.10;                                // midrib
      const [x, y, z] = leafPoint(frame, s, v);
      const n = leafNormal(frame, s, v);
      const ao = 0.55 + 0.45 * smoothstep(0.0, 0.30, s);
      const rim = 0.05 * smoothstep(0.88, 1.0, Math.abs(v)) * smoothstep(0.2, 0.6, s);
      const shade = shade01(n, ao, rim);
      const tint = clamp(
        0.14 + 0.30 * s + 0.20 * Math.pow(Math.abs(v), 1.2) + (rnd() - 0.5) * 0.08,
        0.03, 1,
      );
      const order = 0.14 + 0.26 * s + 0.05 * rnd();
      const size = 0.40 + 0.42 * rnd();
      t.push(x, y, z, rnd(), tint, order, size, 2, shade);
    }
  }

  return t;
}

/* ------------------------------------------------------------------ */
/* packing                                                             */
/* ------------------------------------------------------------------ */

/** Pack the table into the shared binary format. */
export function packTulip(table, halfExtent = 2.0) {
  const buffer = new Uint8Array(HEADER_BYTES + table.count * RECORD_BYTES);
  const dv = new DataView(buffer.buffer);
  for (let i = 0; i < 8; i++) buffer[i] = MAGIC.charCodeAt(i);
  dv.setUint32(8, table.count, true);
  dv.setFloat32(12, halfExtent, true);
  dv.setUint32(16, 0, true);
  dv.setUint32(20, 0, true);

  const span = halfExtent * 2;
  const enc = (v) => clamp(Math.round(((v + halfExtent) / span) * 65535), 0, 65535);

  // Deterministic shuffle: every part of the flower is mixed through the
  // table, so rendering a prefix of the records still draws the whole tulip.
  // This is how lower-end devices use fewer particles of the same geometry.
  const order = new Uint32Array(table.count);
  for (let i = 0; i < table.count; i++) order[i] = i;
  const shuffleRnd = mulberry32(0x51f0c3);
  for (let i = table.count - 1; i > 0; i--) {
    const j = (shuffleRnd() * (i + 1)) | 0;
    const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
  }

  let o = HEADER_BYTES;
  for (let k = 0; k < table.count; k++) {
    const i = order[k];
    dv.setUint16(o, enc(table.px[i]), true);
    dv.setUint16(o + 2, enc(table.py[i]), true);
    dv.setUint16(o + 4, enc(table.pz[i]), true);
    buffer[o + 6] = table.seed[i];
    buffer[o + 7] = table.tint[i];
    buffer[o + 8] = table.order[i];
    buffer[o + 9] = table.size[i];
    buffer[o + 10] = table.kind[i];
    buffer[o + 11] = table.shade[i];
    o += RECORD_BYTES;
  }
  return buffer;
}

/** Convenience: full generation + packing. */
export function buildTulipBinary(options = {}) {
  const table = generateTulip(options);
  return { table, buffer: packTulip(table, options.halfExtent ?? 2.0) };
}

/**
 * Digital Tulip - shared procedural tulip geometry.
 *
 * This module is the single source of truth for the flower shape. It produces a
 * packed binary particle table that BOTH the Windows (Electron/WebGL2) app and
 * the Android (Kotlin/OpenGL ES 3.0) app consume, so the geometry is guaranteed
 * to be identical on every platform.
 *
 * Packed record layout, 12 bytes per particle (padded for GPU alignment), little endian:
 *   [0..1]  uint16  x   (0..65535 maps to [-halfExtent.x, +halfExtent.x])
 *   [2..3]  uint16  y
 *   [4..5]  uint16  z
 *   [6]     uint8   seed  (random value, drives per particle variation)
 *   [7]     uint8   tint  (position on the palette for the particle kind)
 *   [8]     uint8   order (formation order, 0 = first, 255 = last)
 *   [9]     uint8   size  (relative particle size)
 *   [10]    uint8   kind  (0 = flower head, 1 = stem, 2 = leaf, 3 = dust)
 *   [11]    uint8   padding (0)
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
/* deterministic randomness                                            */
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
/* flower shape definition                                             */
/* ------------------------------------------------------------------ */

export const SHAPE = {
  // Flower head (the cup of petals)
  headBaseY: 0.04,
  headHeight: 0.99,
  petalCount: 6,
  innerWhorlScale: 0.87,
  innerWhorlRise: 0.035,
  petalWidthScale: 0.9,
  // Stem
  stemBottomY: -1.12,
  stemTopY: 0.10,
  stemBaseRadius: 0.066,
  stemTopRadius: 0.05,
  // Leaves
  leaves: [
    { attachT: 0.20, side: -1, rise: 0.72, reach: 0.5, width: 0.115, zLean: 0.05 },
    { attachT: 0.42, side: 1, rise: 0.66, reach: 0.46, width: 0.105, zLean: 0.06 },
  ],
};

const PETAL_RADIUS = [
  [0.0, 0.05], [0.06, 0.115], [0.14, 0.19], [0.25, 0.25],
  [0.38, 0.298], [0.52, 0.325], [0.66, 0.336], [0.8, 0.326],
  [0.9, 0.303], [1.0, 0.279],
];

const PETAL_HALF_ANGLE = [
  [0.0, 0.14], [0.08, 0.36], [0.2, 0.62], [0.35, 0.8],
  [0.5, 0.9], [0.65, 0.92], [0.8, 0.83], [0.92, 0.58], [1.0, 0.02],
];

/** Radius of the petal shell at height parameter u (0 base .. 1 tip). */
const petalRadius = (u) => curve(PETAL_RADIUS, u);
/** Half angular width of a petal at u. */
const petalHalfAngle = (u) => curve(PETAL_HALF_ANGLE, u);
/** Petal tips curl slightly outward near the top. */
const petalFlare = (u) => 0.062 * Math.pow(smoothstep(0.68, 1.0, u), 1.5);
/** Cross-petal bulge so the cup looks rounded, not like a cone. */
const petalBulge = (u) => smoothstep(0.1, 0.55, u);

function stemPoint(t) {
  // Gentle lean so the stem does not look like a ruler.
  const x = 0.055 * Math.sin(Math.PI * t * 1.05) - 0.012 * t;
  const y = lerp(SHAPE.stemBottomY, SHAPE.stemTopY, t);
  const z = 0.02 * Math.sin(Math.PI * t * 0.9);
  return [x, y, z];
}

function stemRadius(t) {
  return lerp(SHAPE.stemBaseRadius, SHAPE.stemTopRadius, Math.pow(t, 0.8));
}

/**
 * Petal surface point.
 * @param {number} index petal index 0..5
 * @param {number} u     0 at the base, 1 at the tip
 * @param {number} v     -1..1 across the width
 * @param {number} jitter small radial offset for particle thickness
 */
function petalPoint(index, u, v, jitter = 0) {
  const whorl = index % 2; // 0 = outer whorl, 1 = inner whorl
  const angle = (index * TAU) / SHAPE.petalCount;
  const scale = whorl ? SHAPE.innerWhorlScale : 1.0;
  const widthScale = whorl ? SHAPE.petalWidthScale : 1.0;

  // Round off the top edge: only the mid line actually reaches full height.
  const uEff = u * (1 - 0.26 * v * v);

  const halfAngle = petalHalfAngle(uEff) * widthScale;
  const ang = angle + v * halfAngle;

  const bulge = 1 + 0.15 * (1 - v * v) * petalBulge(uEff);
  let r = petalRadius(uEff) * scale * bulge + petalFlare(uEff) * (0.5 + 0.5 * (1 - v * v));
  r += jitter;

  const y = SHAPE.headBaseY + (whorl ? SHAPE.innerWhorlRise : 0) + SHAPE.headHeight * uEff * (whorl ? 1.015 : 1);
  return [Math.sin(ang) * r, y, Math.cos(ang) * r, ang, r];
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
  }
  push(x, y, z, seed, tint, order, size, kind = 0) {
    if (this.count >= this.capacity) return;
    const i = this.count++;
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
    this.seed[i] = (seed * 255) | 0;
    this.tint[i] = clamp((tint * 255) | 0, 0, 255);
    this.order[i] = clamp((order * 255) | 0, 0, 255);
    this.size[i] = clamp((size * 255) | 0, 0, 255);
    this.kind[i] = kind;
  }
}

/**
 * Build the tulip particle table.
 * @param {object} [options]
 * @param {number} [options.total] total particle count (default 320000)
 * @param {number} [options.seed]  generator seed
 */
export function generateTulip(options = {}) {
  const total = options.total ?? 320000;
  const rnd = mulberry32(options.seed ?? 0x7a3f19);
  const t = new Table(total);

  const mix = {
    petals: 0.575,
    headCore: 0.05,
    stem: 0.095,
    leaves: 0.135,
    dust: 0.145,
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
      // keep the density higher along the petal mid rib and edges
      let v = rnd() * 2 - 1;
      const rib = rnd();
      if (rib < 0.16) v *= 0.13;                 // mid rib
      else if (rib < 0.24) v *= 0.06 + 0.12 * rnd(); // inner fold detail
      const thick = whorl ? 0.9 : 1.0;
      const inner = rnd() < 0.22 ? -0.012 : 0;   // inner face particles add depth
      const jitter = (rnd() - 0.5) * 0.006 * thick + inner;
      const [x, y, z, ang] = petalPoint(p, u, v, jitter);
      const depth = Math.cos(ang) * 0.5 + 0.5;   // 1 = facing viewer
      const tint = clamp(0.34 + 0.4 * u + 0.2 * depth + (rnd() - 0.5) * 0.16, 0.02, 1);
      const order = 0.36 + 0.5 * Math.pow(u, 1.15) + 0.045 * rnd();
      const size = 0.42 + 0.5 * rnd() * (0.7 + 0.5 * u);
      t.push(x, y, z, rnd(), tint, order, size, 0);
    }
  }

  /* ---------------- head core (calyx + receptacle) ---------------- */
  for (let i = 0; i < budget.headCore; i++) {
    const v = rnd();
    const y = SHAPE.headBaseY - 0.11 + 0.26 * v;
    const rMax = 0.13 * (0.45 + 0.75 * Math.sin(Math.PI * (0.15 + 0.7 * v)));
    const r = rMax * (0.35 + 0.65 * Math.sqrt(rnd()));
    const a = rnd() * TAU;
    const tint = clamp(0.18 + 0.3 * v + (rnd() - 0.5) * 0.12, 0.02, 1);
    t.push(Math.sin(a) * r, y, Math.cos(a) * r, rnd(), tint, 0.28 + 0.2 * v + 0.04 * rnd(), 0.5 + 0.4 * rnd(), 0);
  }

  /* ---------------- stem ---------------- */
  for (let i = 0; i < budget.stem; i++) {
    const along = Math.pow(rnd(), 0.85);
    const [sx, sy, sz] = stemPoint(along);
    const rad = stemRadius(along);
    const a = rnd() * TAU;
    const onSurface = rnd() < 0.78;
    const rr = onSurface ? rad * (0.94 + 0.06 * rnd()) : rad * Math.sqrt(rnd()) * 0.9;
    const tint = clamp(0.2 + 0.22 * along + (rnd() - 0.5) * 0.14, 0.02, 1);
    t.push(
      sx + Math.sin(a) * rr,
      sy,
      sz + Math.cos(a) * rr,
      rnd(), tint,
      0.02 + 0.2 * along + 0.05 * rnd(),
      0.42 + 0.4 * rnd(),
      1,
    );
  }

  /* ---------------- leaves ---------------- */
  const leafCount = Math.floor(budget.leaves / SHAPE.leaves.length);
  for (const leaf of SHAPE.leaves) {
    const [bx, by, bz] = stemPoint(leaf.attachT);
    for (let i = 0; i < leafCount; i++) {
      const s = Math.pow(rnd(), 0.8);            // 0 base .. 1 tip
      const v = rnd() * 2 - 1;
      const w = leaf.width * Math.pow(Math.sin(Math.PI * Math.pow(s, 0.72)), 0.8) * (1 - 0.18 * s);
      const spread = leaf.reach * (0.35 + 0.65 * Math.pow(s, 0.9));
      const cx = bx + leaf.side * spread;
      const cy = by + leaf.rise * Math.pow(s, 0.82) - 0.09 * Math.pow(s, 2.4);
      const cz = bz + leaf.zLean * Math.sin(Math.PI * s * 0.8) * leaf.side;

      const fold = 0.42 * Math.abs(v) * w * leaf.side;      // V crease towards the camera
      const curl = 0.5 * w * (1 - (2 * v) * (2 * v)) * 0.35; // blade curvature
      const x = cx - fold + (rnd() - 0.5) * 0.004;
      const y = cy + (rnd() - 0.5) * 0.004;
      const z = cz + v * w * 0.85 + curl;

      const tint = clamp(0.24 + 0.3 * Math.pow(s, 1.4) + (rnd() - 0.5) * 0.14, 0.02, 1);
      t.push(x, y, z, rnd(), tint, 0.18 + 0.2 * s + 0.05 * rnd(), 0.45 + 0.45 * rnd(), 2);
    }
  }

  /* ---------------- ambient dust ---------------- */
  for (let i = 0; i < budget.dust; i++) {
    // Concentrated around the flower, thinning out into the dark.
    const a = rnd() * TAU;
    const rad = 0.35 + 1.75 * Math.pow(rnd(), 0.75);
    const y = -1.45 + 2.7 * rnd() * (0.45 + 0.55 * rnd());
    const z = Math.cos(a) * rad * 0.55;
    const x = Math.sin(a) * rad * (0.65 + 0.35 * rnd());
    const tint = clamp(0.3 + 0.35 * rnd(), 0.02, 1);
    t.push(x, y, z, rnd(), tint, 0.1 + 0.85 * rnd(), 0.18 + 0.3 * rnd(), 3);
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
    buffer[o + 11] = 0;
    o += RECORD_BYTES;
  }
  return buffer;
}

/** Convenience: full generation + packing. */
export function buildTulipBinary(options = {}) {
  const table = generateTulip(options);
  return { table, buffer: packTulip(table, options.halfExtent ?? 2.0) };
}

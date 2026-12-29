#!/usr/bin/env node
/**
 * Builds assets/tulip.bin from the shared geometry module.
 * Both apps read this same binary, so the flower is identical everywhere.
 *
 * Usage: node tools/export-tulip.mjs [particleCount]
 */
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTulipBinary } from '../shared/geometry/tulip.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const config = JSON.parse(readFileSync(resolve(root, 'shared/configuration/experience.json'), 'utf8'));
const total = Number(process.argv[2] ?? config.quality.desktop.particles ?? 160000);

const started = Date.now();
const { table, buffer } = buildTulipBinary({ total, halfExtent: 2.0 });
mkdirSync(resolve(root, 'assets'), { recursive: true });
const out = resolve(root, 'assets/tulip.bin');
writeFileSync(out, buffer);

// quick silhouette preview so shape problems show up immediately
const W = 64, H = 34;
const grid = new Array(W * H).fill(0);
for (let i = 0; i < table.count; i++) {
  const x = (table.px[i] + 0.95) / 1.9;
  const y = (table.py[i] + 1.2) / 2.3;
  if (x < 0 || x >= 1 || y < 0 || y >= 1) continue;
  const gx = Math.min(W - 1, Math.floor(x * W));
  const gy = Math.min(H - 1, Math.floor((1 - y) * H));
  if (table.size[i] > 40) grid[gy * W + gx]++;
}
const chars = ' .:-=+*#%@';
console.log(`particles: ${table.count}, file: ${(buffer.length / 1048576).toFixed(2)} MB, ${Date.now() - started} ms`);
for (let y = 0; y < H; y++) {
  let line = '';
  for (let x = 0; x < W; x++) {
    const c = grid[y * W + x];
    const idx = c === 0 ? 0 : Math.min(9, 1 + Math.floor(Math.log2(c + 1)));
    line += chars[idx];
  }
  console.log(line);
}

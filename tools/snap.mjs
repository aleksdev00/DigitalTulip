#!/usr/bin/env node
/**
 * Captures a single deterministic frame of the web app.
 * Usage: node tools/snap.mjs [--t 23] [--yaw 0] [--pitch 0] [--w 720] [--h 1280] [--out dist/snap.png]
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { dirname, resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const T = Number(arg('t', 23));
const YAW = Number(arg('yaw', 0));
const PITCH = Number(arg('pitch', 0));
const WIDTH = Number(arg('w', 720));
const HEIGHT = Number(arg('h', 1280));
const OUT = resolve(root, arg('out', 'dist/snap.png'));

const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
if (!existsSync(chromePath)) {
  console.error('Chrome not found. Set CHROME_PATH.');
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glsl': 'text/plain; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    if (!rel) rel = 'index.html';
    const filePath = resolve(root, rel);
    if (filePath !== root && !filePath.startsWith(root + sep)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error('not a file');
    res.writeHead(200, { 'content-type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream' });
    createReadStream(filePath).pipe(res);
  } catch {
    res.writeHead(404).end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const browser = await puppeteer.launch({
  executablePath: chromePath,
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--force-color-profile=srgb',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
  ],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 });
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.text().startsWith('[digital-tulip]')) console.log('[page]', msg.text());
  });
  page.on('pageerror', (err) => console.error('[page error]', err.message));
  await page.goto(`http://127.0.0.1:${port}/index.html?capture=1`, { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction('window.__ready === true', { timeout: 180000 });
  await page.evaluate((t, yaw, pitch) => {
    window.__setRotation(yaw, pitch);
    window.__seek(t);
    return new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => res(true))));
  }, T, YAW, PITCH);
  await page.screenshot({ path: OUT, type: 'png' });
  console.log('saved', OUT);
} finally {
  await browser.close();
  server.close();
}

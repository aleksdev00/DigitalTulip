#!/usr/bin/env node
/**
 * Renders the 8 second seamless loop video of the finished tulip.
 *
 * Starts a local static server for the web app, opens it in Chrome with
 * ?loop=1, grabs 30 fps frames with a deterministic glow animation and pipes
 * them into ffmpeg (H.264 MP4, 1080x1920, yuv420p, faststart).
 *
 * Usage: node tools/render-loop.mjs [--seconds 8] [--fps 30] [--width 1080] [--height 1920]
 */
import { createServer } from 'node:http';
import { readFile, stat, mkdir, writeFile } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, resolve, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import ffmpegPath from 'ffmpeg-static';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const LOOP_SECONDS = Number(arg('seconds', 8));
const FPS = Number(arg('fps', 30));
const WIDTH = Number(arg('width', 1080));
const HEIGHT = Number(arg('height', 1920));
const OUT = resolve(root, arg('out', 'web/loop.mp4'));

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const chromePath = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!chromePath) {
  console.error('Chrome not found. Set CHROME_PATH to your Chrome executable.');
  process.exit(1);
}
if (!ffmpegPath || !existsSync(ffmpegPath)) {
  console.error('ffmpeg not found. Run: npm install (inside tools/)');
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glsl': 'text/plain; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    if (!rel) rel = 'index.html';
    const filePath = normalize(resolve(root, rel));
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

console.log(`rendering ${LOOP_SECONDS}s @ ${FPS} fps, ${WIDTH}x${HEIGHT} -> ${OUT}`);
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
    `--window-size=${WIDTH},${HEIGHT}`,
  ],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 });
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('[page]', msg.text());
  });
  page.on('pageerror', (err) => console.error('[page error]', err.message));

  await page.goto(`http://127.0.0.1:${port}/index.html?loop=1`, { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction('window.__loopReady === true', { timeout: 180000 });
  await page.evaluate(() => document.fonts && document.fonts.ready);

  const present = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => res(true))));
  const paint = async (t) => {
    await page.evaluate((time) => {
      window.__setLoop(time);
      return new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => res(true))));
    }, t);
  };

  // poster image (also serves as a quick visual check)
  await paint(0);
  await mkdir(resolve(root, 'dist'), { recursive: true });
  await page.screenshot({ path: resolve(root, 'dist/loop-poster.png'), type: 'png' });
  await mkdir(resolve(root, 'web'), { recursive: true });
  await page.screenshot({ path: resolve(root, 'web/loop-poster.jpg'), type: 'jpeg', quality: 86 });

  await mkdir(dirname(OUT), { recursive: true });
  const ffmpeg = spawn(ffmpegPath, [
    '-y',
    '-f', 'image2pipe',
    '-vcodec', 'png',
    '-framerate', String(FPS),
    '-i', '-',
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '20',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    '-r', String(FPS),
    OUT,
  ], { stdio: ['pipe', 'ignore', 'pipe'] });
  let ffmpegErr = '';
  ffmpeg.stderr.on('data', (d) => { ffmpegErr += d.toString(); });
  const ffmpegDone = new Promise((res, rej) => {
    ffmpeg.on('close', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg exited ${code}\n${ffmpegErr.slice(-2000)}`))));
    ffmpeg.on('error', rej);
  });

  const totalFrames = Math.round(LOOP_SECONDS * FPS);
  const started = Date.now();
  for (let i = 0; i < totalFrames; i++) {
    const t = i / FPS;
    await paint(t);
    const png = await page.screenshot({ type: 'png' });
    if (!ffmpeg.stdin.write(png)) {
      await new Promise((r) => ffmpeg.stdin.once('drain', r));
    }
    if (i % FPS === 0) {
      const elapsed = ((Date.now() - started) / 1000).toFixed(0);
      process.stdout.write(`\rframe ${i}/${totalFrames} (${elapsed}s)`);
    }
  }
  ffmpeg.stdin.end();
  await ffmpegDone;
  const size = (await stat(OUT)).size;
  console.log(`\ndone: ${OUT} (${(size / 1048576).toFixed(2)} MB, ${totalFrames} frames)`);
} finally {
  await browser.close();
  server.close();
}

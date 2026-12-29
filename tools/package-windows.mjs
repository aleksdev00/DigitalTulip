#!/usr/bin/env node
/**
 * Packages the Windows app with @electron/packager.
 *
 * The runtime code only needs Electron itself, so no node_modules are shipped.
 * The shared folders (assets, shared) are copied into resources/ and the
 * app:// protocol reads them from there (see main.js).
 *
 * Usage: node tools/package-windows.mjs [--out <dir>]
 */
import { cpSync, mkdirSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const appDir = resolve(root, 'desktop/windows');
const outIndex = process.argv.indexOf('--out');
const outDir = outIndex > -1 ? resolve(process.argv[outIndex + 1]) : resolve(root, 'dist/windows');
const stageDir = resolve(root, 'dist/.stage');

if (!existsSync(join(root, 'assets/tulip.bin'))) {
  console.error('assets/tulip.bin is missing. Run: node tools/export-tulip.mjs');
  process.exit(1);
}

const electronVersion = JSON.parse(
  readFileSync(join(appDir, 'node_modules/electron/package.json'), 'utf8'),
).version;

// The tooling is installed in desktop/windows/node_modules, so load it from
// there instead of the project root.
const packagerEntry = join(appDir, 'node_modules/@electron/packager/dist/index.js');
const { packager } = await import(pathToFileURL(packagerEntry).href);

// Stage only the runtime files. Keeps node_modules, screenshots and tools out.
// The folder layout must stay desktop/windows/... because the renderer and the
// app:// protocol use these paths on every platform.
const stageApp = join(stageDir, 'desktop/windows');
if (existsSync(stageDir)) rmSync(stageDir, { recursive: true, force: true });
mkdirSync(stageApp, { recursive: true });
for (const file of ['main.js', 'preload.js']) {
  cpSync(join(appDir, file), join(stageApp, file));
}
cpSync(join(appDir, 'renderer'), join(stageApp, 'renderer'), { recursive: true });
writeFileSync(
  join(stageDir, 'package.json'),
  JSON.stringify(
    {
      name: 'digital-tulip',
      productName: 'Digital Tulip',
      version: '1.0.0',
      description: 'A procedural particle tulip made of glowing purple particles.',
      author: 'Digital Tulip',
      license: 'MIT',
      main: 'desktop/windows/main.js',
    },
    null,
    2,
  ),
);

const started = Date.now();
console.log(`packaging with Electron ${electronVersion} -> ${outDir}`);
const paths = await packager({
  dir: stageDir,
  out: outDir,
  overwrite: true,
  platform: 'win32',
  arch: process.arch === 'arm64' ? 'arm64' : 'x64',
  name: 'Digital Tulip',
  appVersion: '1.0.0',
  electronVersion,
  asar: true,
  prune: false,
  extraResource: [join(root, 'shared'), join(root, 'assets')],
});

for (const appPath of paths) console.log(`packaged: ${appPath}`);
rmSync(stageDir, { recursive: true, force: true });
console.log(`done in ${((Date.now() - started) / 1000).toFixed(1)} s`);

#!/usr/bin/env node
/**
 * Builds and signs the Digital Tulip Android APK without Gradle.
 *
 * Uses the installed Android SDK build-tools directly:
 *   assets + manifest --aapt2--> base apk
 *   Java sources --javac + d8--> classes.dex
 *   base apk + dex --aapt add + zipalign + apksigner--> DigitalTulip.apk
 *
 * The APK is a WebView shell around the same shared WebGL2 app as the website.
 * Output: download/DigitalTulip.apk and dist/apk/DigitalTulip.apk
 *
 * Requirements: Android SDK (build-tools + platform), Java 17+.
 * Usage: node tools/build-android.mjs
 */
import { cpSync, mkdirSync, rmSync, existsSync, readdirSync, copyFileSync, statSync, createWriteStream } from 'node:fs';
import { spawnSync } from 'node:child_process';
import yazl from 'yazl';
import yauzl from 'yauzl';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const androidDir = resolve(root, 'android');
const buildDir = resolve(root, 'dist/android-build');
const genDir = resolve(buildDir, 'gen');
const classesDir = resolve(buildDir, 'classes');
const dexDir = resolve(buildDir, 'dex');
const assetsDir = resolve(buildDir, 'assets');

function findSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
    process.env.HOME && join(process.env.HOME, 'Android', 'Sdk'),
    process.env.HOME && join(process.env.HOME, 'Library', 'Android', 'sdk'),
    '/usr/local/lib/android/sdk',
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p));
}

const sdk = findSdk();
if (!sdk) {
  console.error('Android SDK not found. Set ANDROID_HOME.');
  process.exit(1);
}
const buildToolsRoot = join(sdk, 'build-tools');
const buildToolsVersion = readdirSync(buildToolsRoot).sort().pop();
const buildTools = join(buildToolsRoot, buildToolsVersion);
const platformsRoot = join(sdk, 'platforms');
const platform = readdirSync(platformsRoot).filter((p) => /^android-\d+$/.test(p)).sort((a, b) => Number(a.split('-')[1]) - Number(b.split('-')[1])).pop();
const androidJar = join(platformsRoot, platform, 'android.jar');

const aapt2 = join(buildTools, 'aapt2.exe');
const zipalign = join(buildTools, 'zipalign.exe');
const d8Jar = join(buildTools, 'lib', 'd8.jar');
const apksignerJar = join(buildTools, 'lib', 'apksigner.jar');
for (const [label, p] of Object.entries({ aapt2, zipalign, d8Jar, apksignerJar, androidJar })) {
  if (!existsSync(p)) {
    console.error(`Missing SDK tool (${label}): ${p}`);
    process.exit(1);
  }
}

function run(cmd, args, opts = {}) {
  console.log(`> ${cmd.split(/[\\/]/).pop()} ${args.filter((a) => !a.startsWith('-')).slice(0, 3).join(' ')} ...`);
  const res = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (res.status !== 0) {
    console.error(`Command failed (${res.status}): ${cmd}`);
    process.exit(res.status ?? 1);
  }
  return res;
}

/* ---------------- stage assets ---------------- */
if (existsSync(buildDir)) rmSync(buildDir, { recursive: true, force: true });
for (const dir of [genDir, classesDir, dexDir, assetsDir]) mkdirSync(dir, { recursive: true });

copyFileSync(resolve(root, 'index.html'), join(assetsDir, 'index.html'));
cpSync(resolve(root, 'web'), join(assetsDir, 'web'), {
  recursive: true,
  filter: (src) => {
    const name = src.replace(/\\/g, '/');
    return !name.endsWith('loop.mp4') && !name.endsWith('loop-poster.jpg');
  },
});
cpSync(resolve(root, 'shared'), join(assetsDir, 'shared'), { recursive: true });
cpSync(resolve(root, 'assets/tulip.bin'), join(assetsDir, 'assets/tulip.bin'));

if (!existsSync(resolve(root, 'assets/tulip.bin'))) {
  console.error('assets/tulip.bin is missing. Run: node tools/export-tulip.mjs');
  process.exit(1);
}

/* ---------------- aapt2 link (manifest + assets) ---------------- */
const baseApk = resolve(buildDir, 'base.apk');
// aapt2 on Windows stores the path separator it receives, so give it forward
// slashes. Otherwise APK entries end up as assets/shared\file instead of
// assets/shared/file and Android cannot find them.
run(aapt2, [
  'link',
  '-o', baseApk,
  '--manifest', resolve(androidDir, 'AndroidManifest.xml'),
  '-I', androidJar,
  '--java', genDir,
  '--min-sdk-version', '26',
  '--target-sdk-version', '36',
]);


/* ---------------- javac ---------------- */
function javaFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...javaFiles(p));
    else if (entry.name.endsWith('.java')) out.push(p);
  }
  return out;
}
const sources = [...javaFiles(resolve(androidDir, 'src')), ...javaFiles(genDir)];
run('javac', [
  '--release', '11',
  '-classpath', androidJar,
  '-d', classesDir,
  ...sources,
]);

/* ---------------- d8 -> classes.dex ---------------- */
function classFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...classFiles(p));
    else if (entry.name.endsWith('.class')) out.push(p);
  }
  return out;
}
const classes = classFiles(classesDir);
run('java', [
  '-cp', d8Jar,
  'com.android.tools.r8.D8',
  '--lib', androidJar,
  '--min-api', '26',
  '--output', dexDir,
  ...classes,
]);
const dexFile = join(dexDir, 'classes.dex');
if (!existsSync(dexFile)) {
  console.error('d8 did not produce classes.dex');
  process.exit(1);
}

/* ---------------- repack with forward-slash zip names + align + sign ---------------- */
// aapt2 on Windows writes asset entry names with backslashes, which Android
// cannot resolve. Repack the compiled manifest/resources together with the
// assets and classes.dex ourselves, with proper forward-slash names and an
// uncompressed, aligned resources.arsc (required for targetSdk 30+).
function readZip(file) {
  return new Promise((res, rej) => {
    const out = {};
    yauzl.open(file, { lazyEntries: true }, (err, zf) => {
      if (err) return rej(err);
      zf.readEntry();
      zf.on('entry', (entry) => {
        zf.openReadStream(entry, (e, rs) => {
          if (e) return rej(e);
          const chunks = [];
          rs.on('data', (c) => chunks.push(c));
          rs.on('end', () => {
            out[entry.fileName] = Buffer.concat(chunks);
            zf.readEntry();
          });
        });
      });
      zf.on('end', () => res(out));
      zf.on('error', rej);
    });
  });
}

function walk(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walk(p, base, out);
    else out.push({ abs: p, rel: p.slice(base.length + 1).replace(/\\/g, '/') });
  }
  return out;
}

const compiled = await readZip(baseApk);
const unsignedApk = resolve(buildDir, 'unsigned.apk');
const zip = new yazl.ZipFile();
zip.addBuffer(compiled['AndroidManifest.xml'], 'AndroidManifest.xml', { compress: true });
zip.addBuffer(compiled['resources.arsc'], 'resources.arsc', { compress: false });
for (const { abs, rel } of walk(assetsDir)) {
  zip.addFile(abs, `assets/${rel}`, { compress: true });
}
zip.addFile(dexFile, 'classes.dex', { compress: true });
await new Promise((res, rej) => {
  const out = createWriteStream(unsignedApk);
  out.on('close', res);
  out.on('error', rej);
  zip.outputStream.on('error', rej);
  zip.outputStream.pipe(out);
  zip.end();
});

const alignedApk = resolve(buildDir, 'aligned.apk');
run(zipalign, ['-f', '4', unsignedApk, alignedApk]);

const keystore = resolve(androidDir, 'debug.keystore');
if (!existsSync(keystore)) {
  run('keytool', [
    '-genkeypair', '-keystore', keystore,
    '-alias', 'digitaltulip',
    '-storepass', 'android', '-keypass', 'android',
    '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
    '-dname', 'CN=Digital Tulip, O=Digital Tulip, C=RS',
  ]);
}
const outApk = resolve(buildDir, 'DigitalTulip.apk');
run('java', [
  '-jar', apksignerJar,
  'sign',
  '--ks', keystore,
  '--ks-key-alias', 'digitaltulip',
  '--ks-pass', 'pass:android',
  '--key-pass', 'pass:android',
  '--min-sdk-version', '26',
  '--out', outApk,
  alignedApk,
]);
run('java', ['-jar', apksignerJar, 'verify', '--verbose', outApk]);

mkdirSync(resolve(root, 'download'), { recursive: true });
mkdirSync(resolve(root, 'dist/apk'), { recursive: true });
copyFileSync(outApk, resolve(root, 'download/DigitalTulip.apk'));
copyFileSync(outApk, resolve(root, 'dist/apk/DigitalTulip.apk'));
const mb = (statSync(outApk).size / 1048576).toFixed(2);
console.log(`APK ready: download/DigitalTulip.apk (${mb} MB)`);

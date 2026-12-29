/**
 * Digital Tulip - web renderer (WebGL2).
 *
 * Same pipeline as the Windows app: additive GPU point sprites -> HDR target
 * -> bright pass -> separable gaussian bloom -> filmic composite. This version
 * loads its assets over HTTP so it can be hosted on Vercel, and it is also the
 * renderer bundled into the Android APK.
 */
import { Experience } from '../shared/engine/experience.js';

const canvas = document.getElementById('scene');
const errorEl = document.getElementById('error');
const params = new URLSearchParams(location.search);
const CAPTURE_MODE = params.has('capture');
const LOOP_MODE = params.has('loop');
const ROOT = new URL('../', import.meta.url);
const assetURL = (path) => new URL(path, ROOT).href;
const IS_ANDROID_APP = /DigitalTulipAndroid/.test(navigator.userAgent);

if (LOOP_MODE) document.body.classList.add('loop-mode');
if (IS_ANDROID_APP) document.body.classList.add('android-app');

/* ------------------------------------------------------------------ */
/* page controls (loop video + APK download)                           */
/* ------------------------------------------------------------------ */

const loopBtn = document.getElementById('loopBtn');
const loopModal = document.getElementById('loopModal');
const loopVideo = document.getElementById('loopVideo');
const loopClose = document.getElementById('loopClose');
if (loopBtn && loopModal) {
  loopBtn.addEventListener('click', () => {
    loopModal.hidden = false;
    if (loopVideo) {
      loopVideo.currentTime = 0;
      loopVideo.play().catch(() => {});
    }
  });
  loopClose.addEventListener('click', () => {
    loopModal.hidden = true;
    if (loopVideo) loopVideo.pause();
  });
  loopModal.addEventListener('click', (e) => {
    if (e.target === loopModal) loopClose.click();
  });
}

function fail(message) {
  errorEl.style.display = 'grid';
  errorEl.textContent = message;
  throw new Error(message);
}

async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Cannot load ${url} (${res.status})`);
  return res.text();
}

/* ------------------------------------------------------------------ */
/* configuration + shared assets                                       */
/* ------------------------------------------------------------------ */

const config = JSON.parse(await fetchText(assetURL('shared/configuration/experience.json')));
const qualityCfg = config.quality.desktop;
document.title = 'Digital Tulip';

const PALETTE = await fetchText(assetURL('shared/shaders/palette.glsl'));
const shaderSource = async (file) =>
  `#version 300 es\nprecision highp float;\n${PALETTE}\n${await fetchText(assetURL(`shared/shaders/${file}`))}`;

const VS_PARTICLE = await shaderSource('particle.vert');
const FS_PARTICLE = await shaderSource('particle.frag');
const VS_FULLSCREEN = await shaderSource('fullscreen.vert');
const FS_BRIGHT = await shaderSource('bright.frag');
const FS_BLUR = await shaderSource('blur.frag');
const FS_COMPOSITE = await shaderSource('composite.frag');

/* ------------------------------------------------------------------ */
/* WebGL setup                                                         */
/* ------------------------------------------------------------------ */

const gl = canvas.getContext('webgl2', {
  antialias: false,
  alpha: false,
  depth: false,
  stencil: false,
  premultipliedAlpha: false,
  preserveDrawingBuffer: false,
  powerPreference: 'high-performance',
});
if (!gl) fail('This experience needs WebGL 2. Please open it in a newer browser.');

const hdrOK = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
const HDR = hdrOK
  ? { internal: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT }
  : { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE };

function compile(type, source, label) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    console.error(label, log, source.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n'));
    fail(`Shader error in ${label}: ${log}`);
  }
  return shader;
}

function program(vs, fs, label) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl.VERTEX_SHADER, vs, `${label}.vert`));
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs, `${label}.frag`));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    fail(`Program link error in ${label}: ${gl.getProgramInfoLog(p)}`);
  }
  const uniforms = {};
  const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const info = gl.getActiveUniform(p, i);
    uniforms[info.name] = gl.getUniformLocation(p, info.name);
  }
  return { handle: p, u: uniforms };
}

const particleProgram = program(VS_PARTICLE, FS_PARTICLE, 'particle');
const brightProgram = program(VS_FULLSCREEN, FS_BRIGHT, 'bright');
const blurProgram = program(VS_FULLSCREEN, FS_BLUR, 'blur');
const compositeProgram = program(VS_FULLSCREEN, FS_COMPOSITE, 'composite');

/* ------------------------------------------------------------------ */
/* shared tulip geometry                                               */
/* ------------------------------------------------------------------ */

const binRes = await fetch(assetURL('assets/tulip.bin'));
if (!binRes.ok) fail('Missing assets/tulip.bin. Run: node tools/export-tulip.mjs');
const bin = new Uint8Array(await binRes.arrayBuffer());
if (bin.length < 24) fail('Missing assets/tulip.bin. Run: node tools/export-tulip.mjs');
const header = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
const magic = String.fromCharCode(bin[0], bin[1], bin[2], bin[3], bin[4], bin[5], bin[6]);
if (magic !== 'DTULIP1') fail('assets/tulip.bin is not a Digital Tulip geometry file.');
const totalParticles = header.getUint32(8, true);
const halfExtent = header.getFloat32(12, true);

const emptyVao = gl.createVertexArray();
const vao = gl.createVertexArray();
gl.bindVertexArray(vao);
const vbo = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
gl.bufferData(gl.ARRAY_BUFFER, bin.subarray(24), gl.STATIC_DRAW);
const STRIDE = 12;
gl.enableVertexAttribArray(0);
gl.vertexAttribPointer(0, 3, gl.UNSIGNED_SHORT, true, STRIDE, 0); // aTarget
gl.enableVertexAttribArray(1);
gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, STRIDE, 6); // aParams
gl.enableVertexAttribArray(2);
gl.vertexAttribPointer(2, 1, gl.UNSIGNED_BYTE, false, STRIDE, 10); // aKind
gl.enableVertexAttribArray(3);
gl.vertexAttribPointer(3, 1, gl.UNSIGNED_BYTE, true, STRIDE, 11); // aShade
gl.bindVertexArray(null);

/* ------------------------------------------------------------------ */
/* render targets                                                      */
/* ------------------------------------------------------------------ */

function createTarget(w, h) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, HDR.internal, w, h, 0, HDR.format, HDR.type, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { tex, fbo, w, h };
}

function destroyTarget(t) {
  if (!t) return;
  gl.deleteTexture(t.tex);
  gl.deleteFramebuffer(t.fbo);
}

let sceneTarget = null;
let bloomA = null;
let bloomB = null;
let viewW = 1;
let viewH = 1;

/* ------------------------------------------------------------------ */
/* camera                                                              */
/* ------------------------------------------------------------------ */

const FOV = (36 * Math.PI) / 180;
const FIT_HEIGHT = 2.62;
let viewProj = new Float32Array(16);
let projScale = 1;

// Orbit controls: drag to rotate the flower around its stem. Pitch is relative
// to the original camera elevation.
const BASE_ELEV = Math.atan2(0.17, FIT_HEIGHT / (2 * Math.tan(FOV / 2)));
const PITCH_MIN = -0.42;
const PITCH_MAX = 0.80;
const ORBIT_SPEED = 0.0085;
const MAX_ANG_VEL = 5;
const clampPitch = (p) => (p < PITCH_MIN ? PITCH_MIN : p > PITCH_MAX ? PITCH_MAX : p);
let orbitYaw = 0;
let orbitPitch = 0;
let targetYaw = 0;
let targetPitch = 0;
let yawVel = 0;
let pitchVel = 0;

function mat4Perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function mat4LookAt(eye, center, up) {
  let zx = eye[0] - center[0];
  let zy = eye[1] - center[1];
  let zz = eye[2] - center[2];
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len; zy /= len; zz /= len;
  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz) || 1;
  xx /= len; xy /= len; xz /= len;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1,
  ]);
}

function mat4Multiply(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r] * b[c * 4] +
        a[4 + r] * b[c * 4 + 1] +
        a[8 + r] * b[c * 4 + 2] +
        a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function updateCamera() {
  const radius = FIT_HEIGHT / (2 * Math.tan(FOV / 2));
  const center = [0, -0.04, 0];
  const el = BASE_ELEV + orbitPitch;
  const ce = Math.cos(el);
  const se = Math.sin(el);
  const eye = [
    center[0] + Math.sin(orbitYaw) * ce * radius,
    center[1] + se * radius,
    center[2] + Math.cos(orbitYaw) * ce * radius,
  ];
  const view = mat4LookAt(eye, center, [0, 1, 0]);
  const proj = mat4Perspective(FOV, viewW / Math.max(1, viewH), 0.1, 40);
  viewProj = mat4Multiply(proj, view);
  projScale = (viewH * 0.5) / Math.tan(FOV / 2);
  return radius;
}

/** Ease the camera toward the drag target and apply inertia after release. */
function stepOrbit(dt) {
  if (dragId === null) {
    targetYaw += yawVel * dt;
    targetPitch = clampPitch(targetPitch + pitchVel * dt);
    const damp = Math.exp(-4.5 * dt);
    yawVel *= damp;
    pitchVel *= damp;
    if (Math.abs(yawVel) < 1e-4) yawVel = 0;
    if (Math.abs(pitchVel) < 1e-4) pitchVel = 0;
  }
  const k = 1 - Math.exp(-dt * 18);
  orbitYaw += (targetYaw - orbitYaw) * k;
  orbitPitch += (targetPitch - orbitPitch) * k;
}

/* ------------------------------------------------------------------ */
/* sizing + adaptive quality                                           */
/* ------------------------------------------------------------------ */

const qualityLevels = [
  { renderScale: 1.0, draw: 1.0, point: 1.0 },
  { renderScale: 0.85, draw: 1.0, point: 1.0 },
  { renderScale: 0.75, draw: 0.88, point: 0.95 },
  { renderScale: 0.68, draw: 0.72, point: 0.9 },
  { renderScale: 0.6, draw: 0.56, point: 0.85 },
  { renderScale: 0.5, draw: 0.44, point: 0.8 },
];
let qualityIndex = 0;
const maxPixelRatio = qualityCfg.pixelRatioCap ?? 1.5;
const maxParticles = Math.min(totalParticles, qualityCfg.particles ?? totalParticles);

function applyQuality() {
  const level = qualityLevels[qualityIndex];
  const ratio = Math.min(window.devicePixelRatio || 1, maxPixelRatio) * level.renderScale;
  viewW = Math.max(1, Math.round(canvas.clientWidth * ratio));
  viewH = Math.max(1, Math.round(canvas.clientHeight * ratio));
  if (canvas.width !== viewW || canvas.height !== viewH) {
    canvas.width = viewW;
    canvas.height = viewH;
  }
  destroyTarget(sceneTarget);
  destroyTarget(bloomA);
  destroyTarget(bloomB);
  sceneTarget = createTarget(viewW, viewH);
  const bw = Math.max(2, Math.floor(viewW / 4));
  const bh = Math.max(2, Math.floor(viewH / 4));
  bloomA = createTarget(bw, bh);
  bloomB = createTarget(bw, bh);
  updateCamera();
}

function resize() {
  applyQuality();
}

window.addEventListener('resize', resize);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) applyQuality();
});

/* ------------------------------------------------------------------ */
/* experience                                                          */
/* ------------------------------------------------------------------ */

const experience = new Experience(config);
let drawCount = Math.round(maxParticles * qualityLevels[qualityIndex].draw);
let sceneTime = 0;

function drawScene(time) {
  const s = experience.state;
  gl.bindFramebuffer(gl.FRAMEBUFFER, sceneTarget.fbo);
  gl.viewport(0, 0, viewW, viewH);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.useProgram(particleProgram.handle);
  const u = particleProgram.u;
  gl.uniformMatrix4fv(u.uViewProj, false, viewProj);
  gl.uniform3f(u.uHalf, halfExtent, halfExtent, halfExtent);
  gl.uniform3f(u.uCenter, 0.0, 0.18, 0.0);
  gl.uniform1f(u.uTime, time);
  gl.uniform1f(u.uForm, s.form);
  gl.uniform1f(u.uBurst, s.burst);
  gl.uniform1f(u.uReveal, s.reveal);
  gl.uniform1f(u.uProjScale, projScale);
  gl.uniform1f(u.uPointScale, qualityLevels[qualityIndex].point);
  gl.uniform1f(u.uGlow, s.glow);
  gl.bindVertexArray(vao);
  gl.drawArrays(gl.POINTS, 0, drawCount);
  gl.bindVertexArray(null);
  gl.disable(gl.BLEND);
}

function drawBloom(passes) {
  gl.disable(gl.BLEND);
  gl.bindVertexArray(emptyVao);

  // bright pass: scene -> bloomA
  gl.bindFramebuffer(gl.FRAMEBUFFER, bloomA.fbo);
  gl.viewport(0, 0, bloomA.w, bloomA.h);
  gl.useProgram(brightProgram.handle);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, sceneTarget.tex);
  gl.uniform1i(brightProgram.u.uScene, 0);
  gl.uniform2f(brightProgram.u.uTexel, 1 / viewW, 1 / viewH);
  gl.uniform1f(brightProgram.u.uThreshold, 0.42);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  // ping pong blur
  gl.useProgram(blurProgram.handle);
  gl.uniform1i(blurProgram.u.uTex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, bloomB.fbo);
  gl.viewport(0, 0, bloomB.w, bloomB.h);
  gl.bindTexture(gl.TEXTURE_2D, bloomA.tex);
  gl.uniform2f(blurProgram.u.uDirection, 1 / bloomA.w, 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  for (let i = 0; i < passes; i++) {
    const radius = 0.9 + i * 0.8;
    gl.bindFramebuffer(gl.FRAMEBUFFER, bloomA.fbo);
    gl.viewport(0, 0, bloomA.w, bloomA.h);
    gl.bindTexture(gl.TEXTURE_2D, bloomB.tex);
    gl.uniform2f(blurProgram.u.uDirection, 0, radius / bloomB.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, bloomB.fbo);
    gl.viewport(0, 0, bloomB.w, bloomB.h);
    gl.bindTexture(gl.TEXTURE_2D, bloomA.tex);
    gl.uniform2f(blurProgram.u.uDirection, radius / bloomA.w, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

function composite(time) {
  gl.disable(gl.BLEND);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, viewW, viewH);
  gl.useProgram(compositeProgram.handle);
  const u = compositeProgram.u;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, sceneTarget.tex);
  gl.uniform1i(u.uScene, 0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, bloomB.tex);
  gl.uniform1i(u.uBloom, 1);
  gl.uniform1f(u.uTime, time);
  gl.uniform1f(u.uAspect, viewW / Math.max(1, viewH));
  gl.uniform1f(u.uBloomStrength, 1.15);
  gl.uniform1f(u.uExposure, 1.12);
  gl.uniform1f(u.uVignette, 0.55);
  gl.uniform1f(u.uBgGlow, 0.045);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.activeTexture(gl.TEXTURE0);
}

function drawSceneState() {
  updateCamera();
  drawScene(sceneTime);
  gl.bindVertexArray(emptyVao);
  drawBloom(qualityCfg.bloomPasses ?? 3);
  composite(sceneTime);
}

function renderFrame(dt) {
  if (dt > 0) experience.update(dt);
  drawSceneState();
}

/* ------------------------------------------------------------------ */
/* loop mode + main loop                                               */
/* ------------------------------------------------------------------ */

const LOOP_SECONDS = 8;

if (LOOP_MODE) {
  applyQuality();
  window.__setLoop = (t) => {
    // Fully assembled flower with a breathing glow, 2 cycles over 8 seconds.
    // Particle time stays fixed so the last frame connects perfectly to the first.
    experience.state = {
      reveal: 1,
      form: 1,
      burst: 0,
      messageAlpha: 0,
      glow: 0.35 + 0.35 * Math.sin((2 * Math.PI * 2 * t) / LOOP_SECONDS),
    };
    sceneTime = 0;
    drawSceneState();
  };
  window.__setLoop(0);
  window.__loopReady = true;
} else {
  applyQuality();
  renderFrame(0);
}

let lastTime = performance.now();
let ema = 16.7;
let frameCounter = 0;
let cooldown = 0;

function frame(now) {
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;
  stepOrbit(dt);
  sceneTime += dt;
  renderFrame(dt);

  // simple frame budget governor
  ema = ema * 0.92 + (dt * 1000) * 0.08;
  frameCounter++;
  if (cooldown > 0) cooldown--;
  if (frameCounter >= 30 && cooldown === 0) {
    frameCounter = 0;
    if (ema > 19 && qualityIndex < qualityLevels.length - 1) {
      qualityIndex++;
      cooldown = 60;
      resize();
      drawCount = Math.round(maxParticles * qualityLevels[qualityIndex].draw);
    } else if (ema < 12.0 && qualityIndex > 0) {
      qualityIndex--;
      cooldown = 150;
      resize();
      drawCount = Math.round(maxParticles * qualityLevels[qualityIndex].draw);
    }
  }

  requestAnimationFrame(frame);
}

// Drag rotates the flower. A tap (no drag) disperses it; two quick taps
// restart the whole experience from the dark opening, so a single tap waits
// briefly to see if a second one follows.
const DOUBLE_CLICK_MS = 280;
let clickTimer = 0;
let dragId = null;
let lastX = 0;
let lastY = 0;
let lastT = 0;
let dragMoved = 0;

function restartExperience() {
  experience.reset();
  sceneTime = 0;
}

function tapCanvas() {
  if (clickTimer) {
    clearTimeout(clickTimer);
    clickTimer = 0;
    restartExperience();
    return;
  }
  clickTimer = setTimeout(() => {
    clickTimer = 0;
    experience.trigger();
  }, DOUBLE_CLICK_MS);
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (dragId !== null) return;
  dragId = e.pointerId;
  lastX = e.clientX;
  lastY = e.clientY;
  lastT = performance.now();
  dragMoved = 0;
  yawVel = 0;
  pitchVel = 0;
  canvas.classList.add('dragging');
  try { canvas.setPointerCapture(e.pointerId); } catch { /* not supported */ }
});

canvas.addEventListener('pointermove', (e) => {
  if (e.pointerId !== dragId) return;
  const now = performance.now();
  const dx = e.clientX - lastX;
  const dy = e.clientY - lastY;
  const dtP = Math.max(0.004, (now - lastT) / 1000);
  lastX = e.clientX;
  lastY = e.clientY;
  lastT = now;
  dragMoved += Math.abs(dx) + Math.abs(dy);
  if (dragMoved <= 6) return; // still a tap until the pointer moves enough
  const dYaw = -dx * ORBIT_SPEED;
  const dPitch = dy * ORBIT_SPEED * 0.75;
  targetYaw += dYaw;
  targetPitch = clampPitch(targetPitch + dPitch);
  yawVel = Math.max(-MAX_ANG_VEL, Math.min(MAX_ANG_VEL, dYaw / dtP));
  pitchVel = Math.max(-MAX_ANG_VEL, Math.min(MAX_ANG_VEL, dPitch / dtP));
});

function endPointer(e) {
  if (e.pointerId !== dragId) return;
  dragId = null;
  canvas.classList.remove('dragging');
  if (e.type === 'pointercancel' || dragMoved > 6) {
    yawVel = 0;
    pitchVel = 0;
    return;
  }
  tapCanvas();
}

canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

if (!CAPTURE_MODE && !LOOP_MODE) {
  requestAnimationFrame(frame);
}

/* ------------------------------------------------------------------ */
/* deterministic capture hooks                                         */
/* ------------------------------------------------------------------ */

window.__seek = (t) => {
  experience.seek(t);
  sceneTime = t;
  drawSceneState();
};
window.__click = () => {
  experience.trigger();
  drawSceneState();
};
window.__restart = () => {
  restartExperience();
  drawSceneState();
};
window.__setRotation = (yaw = 0, pitch = 0) => {
  orbitYaw = targetYaw = yaw;
  orbitPitch = targetPitch = clampPitch(pitch);
  yawVel = pitchVel = 0;
  drawSceneState();
};
window.__advance = (dt) => {
  experience.update(dt);
  sceneTime += dt;
  drawSceneState();
};
window.__status = () => ({
  totalParticles,
  halfExtent,
  hdr: hdrOK,
  quality: qualityIndex,
  drawCount,
  view: [viewW, viewH],
  form: experience.form,
  mode: experience.mode,
  yaw: orbitYaw,
  pitch: orbitPitch,
});
window.__ready = true;
console.log('[digital-tulip] ready', JSON.stringify(window.__status()));

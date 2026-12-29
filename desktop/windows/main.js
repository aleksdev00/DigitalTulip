// Digital Tulip - Electron main process.
// Fullscreen / windowed lifecycle, click-to-disperse input, app protocol and
// the deterministic screenshot tool used while tuning the visuals.

const { app, BrowserWindow, ipcMain, protocol } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

// In development the shared folders sit two levels up. In a packaged build the
// app code lives in resources/app.asar and the shared folders are copied into
// resources/, so the two roots are different.
const DEV_ROOT = path.resolve(__dirname, '..', '..');
const APP_ROOT = app.isPackaged ? path.join(process.resourcesPath, 'app.asar') : DEV_ROOT;
const ASSET_ROOT = app.isPackaged ? process.resourcesPath : DEV_ROOT;
const ASSET_BIN = path.join(ASSET_ROOT, 'assets', 'tulip.bin');
const SHOT_DIR = app.isPackaged
  ? path.join(app.getPath('temp'), 'digital-tulip-screenshots')
  : path.join(DEV_ROOT, 'screenshots');

const IS_CAPTURE = process.argv.includes('--capture');
const START_FULLSCREEN = process.argv.includes('--fullscreen');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glsl': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.bin': 'application/octet-stream',
};

function registerAppProtocol() {
  protocol.handle('app', async (request) => {
    try {
      const url = new URL(request.url);
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      for (const root of [APP_ROOT, ASSET_ROOT]) {
        const filePath = path.resolve(root, rel);
        if (filePath !== root && !filePath.startsWith(root + path.sep)) {
          return new Response('forbidden', { status: 403 });
        }
        try {
          const data = await fs.promises.readFile(filePath);
          return new Response(data, {
            headers: { 'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' },
          });
        } catch {
          // try the next root
        }
      }
      return new Response(`not found: ${rel}`, { status: 404 });
    } catch (err) {
      return new Response(`not found: ${err.message}`, { status: 404 });
    }
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 480,
    minHeight: 360,
    backgroundColor: '#050308',
    show: false,
    fullscreen: START_FULLSCREEN,
    autoHideMenuBar: true,
    title: 'Digital Tulip',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  const query = IS_CAPTURE ? '?capture=1' : '';
  win.loadURL(`app://tulip/desktop/windows/renderer/index.html${query}`);

  win.once('ready-to-show', () => {
    win.setMenuBarVisibility(false);
    win.show();
  });

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'Escape' && win.isFullScreen()) {
      win.setFullScreen(false);
      event.preventDefault();
    } else if (input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    } else if (input.key === 'F' && (input.control || input.meta)) {
      win.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    }
  });

  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('[digital-tulip] renderer gone:', details.reason);
  });

  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (typeof level === 'object' && level !== null) {
      console.log(`[renderer:${level.level}] ${level.message} (${level.sourceId}:${level.lineNumber})`);
    } else {
      console.log(`[renderer:${level}] ${message} (${sourceId}:${line})`);
    }
  });

  win.webContents.on('preload-error', (_e, preloadPath, error) => {
    console.error('[digital-tulip] preload error', preloadPath, error);
  });

  return win;
}

ipcMain.handle('tulip:geometry', async () => {
  const data = await fs.promises.readFile(ASSET_BIN);
  return new Uint8Array(data);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function saveShot(win, name) {
  await sleep(120);
  const image = await win.webContents.capturePage();
  fs.writeFileSync(path.join(SHOT_DIR, `${name}.png`), image.toPNG());
  const preview = image.resize({ width: 900, quality: 'good' });
  fs.mkdirSync(path.join(SHOT_DIR, 'preview'), { recursive: true });
  fs.writeFileSync(path.join(SHOT_DIR, 'preview', `${name}.png`), preview.toPNG());
  console.log('[capture]', name);
}

async function captureShots(win) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await sleep(1500);

  const shots = [
    ['01-darkness', 2.6],
    ['02-awakening', 9.0],
    ['03-formation-stem', 13.0],
    ['04-formation-leaf', 15.5],
    ['05-formation-petals', 19.0],
    ['06-formation-late', 22.5],
    ['07-complete', 33.0],
  ];

  for (const [name, t] of shots) {
    await win.webContents.executeJavaScript(
      `new Promise((res)=>{ window.__seek(${t}); requestAnimationFrame(()=>requestAnimationFrame(()=>res(true))); })`,
      true,
    );
    await saveShot(win, name);
  }

  // interaction: click on the finished flower, then fly outward and rebuild
  await win.webContents.executeJavaScript(`window.__seek(33); window.__click(); true`);
  for (const [name, dt] of [['08-disperse', 0.4], ['09-scattered', 1.4], ['10-reform', 3.6]]) {
    await win.webContents.executeJavaScript(
      `new Promise((res)=>{ window.__advance(${dt}); requestAnimationFrame(()=>requestAnimationFrame(()=>res(true))); })`,
      true,
    );
    await saveShot(win, name);
  }
  app.quit();
}

app.whenReady().then(async () => {
  registerAppProtocol();
  const win = createWindow();

  if (IS_CAPTURE) {
    win.webContents.once('did-finish-load', () => {
      captureShots(win).catch((err) => {
        console.error('[capture] failed:', err);
        app.exit(1);
      });
    });
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

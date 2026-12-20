'use strict';
// Desktop shell: tray app with a transparent always-on-top sphere widget and an
// idle-triggered fullscreen screensaver. The renderer is the same web app the
// browser uses, loaded with ?mode=widget | screensaver | (default) window.

const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  screen,
  ipcMain,
  session,
  desktopCapturer,
  powerMonitor,
  nativeImage,
  dialog,
  globalShortcut,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const updater = require('./updater.cjs');
const mediaKeys = require('./mediakeys.cjs');

const isDev = process.argv.includes('--dev');
// Dev runs keep their own settings/login and don't collide with an installed copy
// (the single-instance lock lives in the user-data folder).
if (isDev) app.setPath('userData', path.join(app.getPath('appData'), 'Sphere Visualizer (dev)'));
const DEV_URL = 'http://127.0.0.1:5173';
// Packaged app serves the built page itself. Spotify redirect URI for this: http://127.0.0.1:5174/callback
const PROD_PORT = 5174;
const DIST = path.join(__dirname, '..', 'dist');
const PRELOAD = path.join(__dirname, 'preload.cjs');
const ICON = path.join(__dirname, 'icon.png');
const WIDGET_SIZES = [
  ['Small', 240],
  ['Medium', 340],
  ['Large', 480],
  ['Huge', 680],
];
const SCREENSAVER_MINUTES = [0, 1, 3, 5, 10, 15, 30, 60];

let baseUrl = '';
let tray = null;
let widget = null;
let mainWin = null;
let settingsWin = null;
const LOCK_SHORTCUT = 'CommandOrControl+Alt+L';
const PIN_SHORTCUT = 'CommandOrControl+Alt+P';
// "Pin in place" lives in the pages' shared visual settings (localStorage);
// the windows report it here for the tray checkbox.
let pinned = true;

/** Ask one open window to flip "pin in place"; it syncs to the others itself. */
function togglePinned() {
  const target = [widget, mainWin, settingsWin, ...ssWindows].find((w) => w && !w.isDestroyed());
  target?.webContents.send('app:toggle-pin');
}
let ssWindows = [];
let ssStartedAt = 0;
let ssManual = false;
let widgetWasVisible = false;
const selfTesting = process.argv.some((a) => a.startsWith('--selftest='));

// ---------------- settings ----------------

const DEFAULTS = {
  widget: true,
  widgetSize: 340,
  widgetBounds: null,
  locked: false,
  screensaverMinutes: 10,
  firstRunDone: false,
};
let settings = { ...DEFAULTS };
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  try {
    settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) };
  } catch {
    settings = { ...DEFAULTS };
  }
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2));
  } catch (err) {
    console.error('Could not save settings', err);
  }
}

// ---------------- local server (packaged app) ----------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function serveDist() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let pathname;
      try {
        pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      } catch {
        res.writeHead(400).end();
        return;
      }
      // Album-art CORS fallback, same as the Vite dev proxy.
      if (pathname.startsWith('/art/')) {
        https
          .get(`https://i.scdn.co${pathname.slice(4)}`, (up) => {
            res.writeHead(up.statusCode || 502, { 'Content-Type': up.headers['content-type'] || 'image/jpeg' });
            up.pipe(res);
          })
          .on('error', () => res.writeHead(502).end());
        return;
      }
      let file = path.join(DIST, path.normalize(pathname).replace(/^[\\/]+/, ''));
      if (!file.startsWith(DIST)) {
        res.writeHead(403).end();
        return;
      }
      fs.stat(file, (err, st) => {
        if (err || !st.isFile()) file = path.join(DIST, 'index.html'); // SPA fallback (/callback)
        fs.readFile(file, (err2, data) => {
          if (err2) {
            res.writeHead(404).end();
            return;
          }
          res.writeHead(200, {
            'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
            'Cache-Control': 'no-cache',
          });
          res.end(data);
        });
      });
    });
    server.once('error', reject);
    server.listen(PROD_PORT, '127.0.0.1', () => resolve(`http://127.0.0.1:${PROD_PORT}`));
  });
}

// ---------------- widget ----------------

// The window is bigger than the sphere (widgetSize = the sphere's area) so
// stretched lines have room to reach the cursor instead of being clipped. The
// extra margin is transparent and click-through, and may hang off-screen.
// Keep in sync with WIDGET_PAD in src/main.ts.
const WIDGET_PAD = 1.75;
const windowSide = (size) => Math.round(size * WIDGET_PAD);

/**
 * At fractional display scaling (e.g. 125%) a DIP coordinate that doesn't land
 * on a whole physical pixel gets rounded, and Windows rounds the left and right
 * edges separately, so the window gains a pixel now and then. Snapping to the
 * smallest step that is a whole number of physical pixels (4 DIP at 125%) avoids it.
 */
function dipStep(cx, cy) {
  const scale = screen.getDisplayNearestPoint({ x: Math.round(cx), y: Math.round(cy) }).scaleFactor || 1;
  for (let k = 1; k <= 8; k++) if (Math.abs(k * scale - Math.round(k * scale)) < 1e-3) return k;
  return 1;
}
const snap = (v, step) => Math.round(v / step) * step;

/** Window bounds for a sphere area of `size` centered on (cx, cy). */
function widgetBoundsAt(cx, cy, size) {
  const step = dipStep(cx, cy);
  const side = snap(windowSide(size), step);
  return { x: snap(cx - side / 2, step), y: snap(cy - side / 2, step), width: side, height: side };
}

function defaultWidgetBounds(size) {
  const wa = screen.getPrimaryDisplay().workArea;
  return widgetBoundsAt(wa.x + wa.width - size / 2 - 24, wa.y + wa.height - size / 2 - 24, size);
}

/** Is the sphere (the middle of the window) on some screen? */
function boundsVisible(b) {
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return cx > a.x + 20 && cx < a.x + a.width - 20 && cy > a.y + 20 && cy < a.y + a.height - 20;
  });
}

function boundsVisible(b) {
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x < a.x + a.width - 60 && b.x + b.width > a.x + 60 && b.y < a.y + a.height - 60 && b.y + b.height > a.y + 60;
  });
}

function saveWidgetBounds() {
  if (!widget) return;
  settings.widgetBounds = widget.getBounds();
  saveSettings();
}

function applyLock() {
  if (!widget) return;
  // Locked: fully click-through (no hover toolbar). Unlocked: click-through
  // except over the sphere, which the renderer reports via widget:set-ignore.
  if (settings.locked) widget.setIgnoreMouseEvents(true);
  else widget.setIgnoreMouseEvents(true, { forward: true });
  widget.webContents.send('widget:locked', settings.locked);
}

/** What the settings window shows; sent to it whenever something changes. */
function appSettings() {
  return {
    locked: settings.locked,
    screensaverMinutes: settings.screensaverMinutes,
    widget: settings.widget,
    widgetSize: settings.widgetSize,
  };
}
function broadcastAppSettings() {
  settingsWin?.webContents.send('app:settings', appSettings());
}

function setLocked(locked) {
  settings.locked = Boolean(locked);
  saveSettings();
  applyLock();
  rebuildMenu();
  broadcastAppSettings();
}

function setWidgetShown(show) {
  settings.widget = Boolean(show);
  saveSettings();
  if (settings.widget) createWidget();
  else widget?.close();
  rebuildMenu();
  broadcastAppSettings();
}

function createWidget() {
  if (widget) {
    widget.showInactive();
    return;
  }
  const size = settings.widgetSize;
  const saved = settings.widgetBounds;
  // Saved bounds are re-centered, so older (smaller) saved windows migrate cleanly.
  const bounds =
    saved && boundsVisible(saved)
      ? widgetBoundsAt(saved.x + saved.width / 2, saved.y + saved.height / 2, size)
      : defaultWidgetBounds(size);
  widget = new BrowserWindow({
    ...bounds,
    transparent: true,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    show: false,
    title: 'Sphere',
    icon: ICON,
    webPreferences: { preload: PRELOAD },
  });
  widget.setAlwaysOnTop(true, 'floating');
  lockWidgetSize(bounds.width);
  widget.loadURL(`${baseUrl}/?mode=widget`);
  widget.once('ready-to-show', () => {
    if (!widget) return;
    widget.showInactive();
    applyLock();
  });
  widget.webContents.on('did-finish-load', applyLock);
  widget.on('moved', saveWidgetBounds);
  widget.on('closed', () => {
    widget = null;
  });
}

/** Pin the widget's size so moving it can't creep it by a pixel (fractional DPI). */
function lockWidgetSize(size) {
  if (!widget) return;
  widget.setMinimumSize(size, size);
  widget.setMaximumSize(size, size);
}

function setWidgetSize(size) {
  size = Math.round(Math.min(900, Math.max(160, size)));
  settings.widgetSize = size;
  if (widget) {
    const b = widget.getBounds();
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    widget.setMinimumSize(100, 100);
    widget.setMaximumSize(4000, 4000);
    const nb = widgetBoundsAt(cx, cy, size);
    widget.setBounds(nb);
    lockWidgetSize(nb.width);
    settings.widgetBounds = widget.getBounds();
  }
  saveSettings();
  rebuildMenu();
  broadcastAppSettings();
}

// ---------------- main window ----------------

function openMainWindow() {
  if (mainWin) {
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.show();
    mainWin.focus();
    return;
  }
  mainWin = new BrowserWindow({
    width: 1200,
    height: 800,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    icon: ICON,
    webPreferences: { preload: PRELOAD },
  });
  mainWin.loadURL(`${baseUrl}/`);
  mainWin.on('closed', () => {
    mainWin = null;
  });
}

function openSettingsWindow() {
  if (settingsWin) {
    if (settingsWin.isMinimized()) settingsWin.restore();
    settingsWin.show();
    settingsWin.focus();
    return;
  }
  settingsWin = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 760,
    minHeight: 520,
    title: 'Sphere Settings',
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    icon: ICON,
    webPreferences: { preload: PRELOAD },
  });
  settingsWin.loadURL(`${baseUrl}/settings.html`);
  settingsWin.on('closed', () => {
    settingsWin = null;
  });
}

// ---------------- screensaver ----------------

function startScreensaver(manual) {
  if (ssWindows.length) return;
  ssManual = manual;
  ssStartedAt = Date.now();
  widgetWasVisible = !!widget && widget.isVisible();
  widget?.hide();

  const primaryId = screen.getPrimaryDisplay().id;
  for (const display of screen.getAllDisplays()) {
    const primary = display.id === primaryId;
    const win = new BrowserWindow({
      ...display.bounds,
      frame: false,
      show: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      backgroundColor: '#000000',
      icon: ICON,
      webPreferences: { preload: PRELOAD },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    // Visualizer on the main display; other displays just go black.
    win.loadURL(
      primary
        ? `${baseUrl}/?mode=screensaver`
        : 'data:text/html,<html style="background:%23000;cursor:none;height:100%25"></html>',
    );
    win.once('ready-to-show', () => {
      win.setFullScreen(true);
      win.show();
      if (primary) win.focus();
    });
    win.on('closed', () => {
      ssWindows = ssWindows.filter((w) => w !== win);
    });
    ssWindows.push(win);
  }
}

function stopScreensaver() {
  if (!ssWindows.length) return;
  for (const w of [...ssWindows]) w.destroy();
  ssWindows = [];
  if (widgetWasVisible && widget) widget.showInactive();
}

function watchIdle() {
  setInterval(() => {
    if (selfTesting) return;
    const idle = powerMonitor.getSystemIdleTime(); // seconds since last input
    if (ssWindows.length) {
      // Any input (on any display) ends it, after a short grace period.
      const grace = ssManual ? 2500 : 1500;
      if (Date.now() - ssStartedAt > grace && idle < 1) stopScreensaver();
      return;
    }
    const minutes = settings.screensaverMinutes;
    if (minutes > 0 && idle >= minutes * 60 && powerMonitor.getSystemIdleState(1) !== 'locked') {
      startScreensaver(false);
    }
  }, 500);
}

// ---------------- tray ----------------

function rebuildMenu() {
  if (!tray) return;
  const loginArgs = { args: ['--hidden'] };
  const menu = Menu.buildFromTemplate([
    { label: 'Sphere Visualizer', enabled: false },
    ...updater.menuItems(),
    { type: 'separator' },
    {
      label: 'Settings…',
      click: openSettingsWindow,
    },
    { type: 'separator' },
    {
      label: 'Show desktop widget',
      type: 'checkbox',
      checked: settings.widget,
      click: (item) => setWidgetShown(item.checked),
    },
    {
      label: 'Pin in place (Ctrl+Alt+P)',
      type: 'checkbox',
      checked: pinned,
      click: togglePinned,
    },
    {
      label: 'Click-through widget (Ctrl+Alt+L)',
      type: 'checkbox',
      checked: settings.locked,
      click: (item) => setLocked(item.checked),
    },
    {
      label: 'Widget size',
      submenu: WIDGET_SIZES.map(([label, size]) => ({
        label,
        type: 'radio',
        checked: settings.widgetSize === size,
        click: () => setWidgetSize(size),
      })),
    },
    {
      label: 'Reset widget position',
      click: () => {
        settings.widgetBounds = null;
        if (widget) {
          const nb = defaultWidgetBounds(settings.widgetSize);
          widget.setMinimumSize(100, 100);
          widget.setMaximumSize(4000, 4000);
          widget.setBounds(nb);
          lockWidgetSize(nb.width);
        }
        saveSettings();
      },
    },
    { type: 'separator' },
    { label: 'Start screensaver now', click: () => startScreensaver(true) },
    {
      label: 'Screensaver after',
      submenu: SCREENSAVER_MINUTES.map((m) => ({
        label: m === 0 ? 'Never' : `${m} minute${m > 1 ? 's' : ''} idle`,
        type: 'radio',
        checked: settings.screensaverMinutes === m,
        click: () => {
          settings.screensaverMinutes = m;
          saveSettings();
          broadcastAppSettings();
        },
      })),
    },
    { type: 'separator' },
    { label: 'Open visualizer window (connect Spotify)', click: openMainWindow },
    {
      label: app.isPackaged ? 'Start with Windows' : 'Start with Windows (installed app only)',
      type: 'checkbox',
      enabled: app.isPackaged,
      checked: app.isPackaged && app.getLoginItemSettings(loginArgs).openAtLogin,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked, ...loginArgs }),
    },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

// ---------------- IPC from renderer ----------------

ipcMain.on('widget:set-ignore', (_e, ignore) => {
  if (!widget || settings.locked) return;
  if (ignore) widget.setIgnoreMouseEvents(true, { forward: true });
  else widget.setIgnoreMouseEvents(false);
});
ipcMain.on('widget:resize', (_e, delta) => {
  // Relative to the sphere size, not the window (which is bigger, for the stretch room).
  if (widget) setWidgetSize(settings.widgetSize + Number(delta || 0));
});
ipcMain.on('widget:hide', () => setWidgetShown(false));
// Music gestures fallback: press Windows media keys.
ipcMain.handle('media:key', (_e, action) => mediaKeys.press(String(action)));
app.on('will-quit', () => mediaKeys.dispose());

ipcMain.on('app:pinned', (_e, v) => {
  if (pinned === Boolean(v)) return;
  pinned = Boolean(v);
  rebuildMenu();
});

// Press-and-hold drag on the sphere moves the whole widget window.
let moveStart = null;
ipcMain.on('widget:move-start', () => {
  if (widget) moveStart = widget.getBounds();
});
ipcMain.on('widget:move-by', (_e, dx, dy) => {
  if (!widget || !moveStart) return;
  // Full bounds with the (locked) size: setPosition grows transparent windows on Windows.
  widget.setBounds({
    x: Math.round(moveStart.x + Number(dx)),
    y: Math.round(moveStart.y + Number(dy)),
    width: moveStart.width,
    height: moveStart.height,
  });
});
ipcMain.on('widget:move-end', () => {
  moveStart = null;
  if (widget) {
    // Settle on exact, pixel-aligned bounds so repeated moves never creep the size.
    const b = widget.getBounds();
    const nb = widgetBoundsAt(b.x + b.width / 2, b.y + b.height / 2, settings.widgetSize);
    widget.setMinimumSize(100, 100);
    widget.setMaximumSize(4000, 4000);
    widget.setBounds(nb);
    lockWidgetSize(nb.width);
  }
  saveWidgetBounds();
});

ipcMain.on('widget:set-locked', (_e, locked) => setLocked(locked));
ipcMain.on('app:open-settings', openSettingsWindow);
ipcMain.handle('app:get-settings', () => appSettings());
ipcMain.on('app:set-setting', (_e, key, value) => {
  if (key === 'locked') setLocked(value);
  else if (key === 'widget') setWidgetShown(value);
  else if (key === 'widgetSize' && Number.isFinite(Number(value))) setWidgetSize(Number(value));
  else if (key === 'screensaverMinutes' && SCREENSAVER_MINUTES.includes(Number(value))) {
    settings.screensaverMinutes = Number(value);
    saveSettings();
    rebuildMenu();
    broadcastAppSettings();
  }
});
ipcMain.on('screensaver:exit', stopScreensaver);
ipcMain.on('app:open-window', openMainWindow);

// ---------------- self-test (dev only) ----------------
// electron . --dev --selftest=<dir>: screenshots the widget + reports state, then quits.

function selfTest(dir) {
  setTimeout(async () => {
    const report = {};
    try {
      if (widget) {
        const img = await widget.webContents.capturePage();
        fs.writeFileSync(path.join(dir, 'widget.png'), img.toPNG());
        const { width, height } = img.getSize();
        const bmp = img.toBitmap(); // BGRA
        const px = (x, y) => {
          const i = (y * width + x) * 4;
          return { r: bmp[i + 2], g: bmp[i + 1], b: bmp[i], a: bmp[i + 3] };
        };
        report.widgetSize = { width, height };
        report.corner = px(2, 2);
        report.center = px(Math.floor(width / 2), Math.floor(height / 2));
        report.widgetState = JSON.parse(await widget.webContents.executeJavaScript('JSON.stringify(window.__sv || {})'));

        // Widget at low and default glow, to measure how far visible pixels reach.
        for (const g of [0.03, 0.35]) {
          await widget.webContents.executeJavaScript(`window.__svUpdate({ glow: ${g} })`);
          await new Promise((r) => setTimeout(r, 1200));
          fs.writeFileSync(path.join(dir, `widget-glow${g}.png`), (await widget.webContents.capturePage()).toPNG());
        }
        report.widgetRadiusPx = await widget.webContents.executeJavaScript('window.__svRadius ? window.__svRadius() : null');

        // Resize: smaller then back (sphere size, window = size × WIDGET_PAD).
        const s0 = settings.widgetSize;
        await widget.webContents.executeJavaScript('window.desktop.resizeWidget(-60)');
        await new Promise((r) => setTimeout(r, 300));
        const smaller = { size: settings.widgetSize, window: widget.getBounds().width };
        await widget.webContents.executeJavaScript('window.desktop.resizeWidget(60)');
        await new Promise((r) => setTimeout(r, 300));
        report.resizeTest = { start: s0, smaller, back: { size: settings.widgetSize, window: widget.getBounds().width } };

        // Drag test: grab the sphere's center and pull 320px left; it should
        // stretch, break loose and drag the window along.
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const b0 = widget.getBounds();
        const cx = b0.x + b0.width / 2;
        const cy = b0.y + b0.height / 2;
        const send = (type, sx, sy) => {
          const b = widget.getBounds();
          widget.webContents.sendInputEvent({
            type,
            x: Math.round(sx - b.x),
            y: Math.round(sy - b.y),
            globalX: Math.round(sx),
            globalY: Math.round(sy),
            button: 'left',
            clickCount: 1,
            modifiers: type === 'mouseUp' ? [] : ['leftButtonDown'],
          });
        };
        // Pinned (the default): pulling far stretches but must not move the window.
        await widget.webContents.executeJavaScript('window.__svUpdate({ pinned: true })');
        await sleep(100);
        send('mouseMove', cx, cy);
        send('mouseDown', cx, cy);
        for (let i = 1; i <= 40; i++) {
          await sleep(16);
          send('mouseMove', cx - i * 8, cy);
        }
        await sleep(300);
        send('mouseUp', cx - 320, cy);
        await sleep(300);
        report.pinnedDrag = { before: b0, after: widget.getBounds() };
        report.trayPinned = pinned;
        // Unpinned: the same pull breaks it loose and moves the window.
        await widget.webContents.executeJavaScript('window.__svUpdate({ pinned: false })');
        await sleep(100);
        send('mouseMove', cx, cy);
        send('mouseDown', cx, cy);
        const trace = [];
        for (let i = 1; i <= 40; i++) {
          await sleep(16);
          send('mouseMove', cx - i * 8, cy);
          if (i === 18) {
            // Mid-stretch (144px pull): lines should reach the cursor, not be clipped.
            await sleep(120);
            const img = await widget.webContents.capturePage();
            fs.writeFileSync(path.join(dir, 'widget-stretch.png'), img.toPNG());
          }
          if (i === 36) {
            report.movingState = JSON.parse(
              await widget.webContents.executeJavaScript('JSON.stringify({moving: window.__sv?.moving, activity: window.__sv?.activity})'),
            );
          }
          if (i % 4 === 0) {
            const b = widget.getBounds();
            trace.push([i * -8, b.x - b0.x, b.y - b0.y]);
          }
        }
        report.trace = trace;
        await sleep(500);
        send('mouseUp', cx - 320, cy);
        await sleep(300);
        const b1 = widget.getBounds();
        // Second drag from the new spot, to check the size doesn't creep.
        const c2x = b1.x + b1.width / 2;
        send('mouseMove', c2x, cy);
        send('mouseDown', c2x, cy);
        for (let i = 1; i <= 40; i++) {
          await sleep(16);
          send('mouseMove', c2x + i * 8, cy);
        }
        await sleep(500);
        send('mouseUp', c2x + 320, cy);
        await sleep(300);
        report.dragTest = { before: b0, afterFirst: b1, afterSecond: widget.getBounds() };
        await widget.webContents.executeJavaScript('window.__svUpdate({ pinned: true })');
        // Rings style with a custom line count (geometry rebuilt live).
        await widget.webContents.executeJavaScript("window.__svUpdate({ style: 'rings', rings: 14 })");
        await sleep(900);
        fs.writeFileSync(path.join(dir, 'widget-rings.png'), (await widget.webContents.capturePage()).toPNG());
        await widget.webContents.executeJavaScript("window.__svUpdate({ style: 'spiral', rings: 38 })");
        widget.setBounds(b0);
        saveWidgetBounds();
      }
      startScreensaver(true);
      await new Promise((r) => setTimeout(r, 5000));
      const ss = ssWindows[0];
      if (ss) {
        const img = await ss.webContents.capturePage();
        fs.writeFileSync(path.join(dir, 'screensaver.png'), img.toPNG());
        report.screensaverState = JSON.parse(await ss.webContents.executeJavaScript('JSON.stringify(window.__sv || {})'));
        report.screensaverWindows = ssWindows.length;
      }
      stopScreensaver();
      openSettingsWindow();
      await new Promise((r) => setTimeout(r, 4000));
      if (settingsWin) {
        // Wait for the page's script to build the controls (dev server can be slow).
        for (let i = 0; i < 40; i++) {
          const ready = await settingsWin.webContents
            .executeJavaScript('document.querySelectorAll("#look .row").length > 3 && !!document.getElementById("widget-size").value')
            .catch(() => false);
          if (ready) break;
          await new Promise((r) => setTimeout(r, 250));
        }
        await new Promise((r) => setTimeout(r, 500));
        // Defaults + presets: drive the real buttons and read back the settings.
        await settingsWin.webContents.executeJavaScript(
          "localStorage.removeItem('sv.presets'); localStorage.removeItem('sv.personalDefault'); localStorage.removeItem('sv.settingsCollapsed');",
        );
        settingsWin.webContents.reload();
        for (let i = 0; i < 40; i++) {
          await new Promise((r) => setTimeout(r, 250));
          const ok = await settingsWin.webContents
            .executeJavaScript('document.querySelectorAll("#look .row").length > 3 && !!document.querySelector("#presets input")')
            .catch(() => false);
          if (ok) break;
        }
        report.presetsTest = await settingsWin.webContents
          .executeJavaScript(
            `(async () => {
              window.confirm = () => true;
              const wait = (ms) => new Promise((r) => setTimeout(r, ms));
              const get = () => JSON.parse(localStorage.getItem('sv.visual') || '{}');
              const setGlow = (v) => {
                const el = document.querySelectorAll('#look input[type=range]')[0];
                el.value = String(v);
                el.dispatchEvent(new Event('input'));
              };
              const btn = (text) => [...document.querySelectorAll('#presets button')].find((b) => b.textContent === text);
              const options = () => [...document.querySelectorAll('#preset-select option')].map((o) => o.textContent);
              const out = {};
              // Personal default.
              setGlow(0.2);
              await wait(50);
              document.getElementById('save-default').click();
              setGlow(0.9);
              await wait(50);
              document.getElementById('reset-default').click();
              await wait(50);
              out.glowAfterResetToMyDefault = get().glow;
              // No presets yet: a name box and "Save current as preset", no dropdown.
              out.emptyState = !document.getElementById('preset-select') && !!btn('Save current as preset');
              document.querySelector('#presets input').value = 'Chill';
              btn('Save current as preset').click();
              await wait(50);
              out.afterFirstSave = options();
              // Change something: the preset is no longer "in use"; Load brings it back.
              setGlow(0.75);
              await wait(80);
              out.loadEnabledAfterChange = !btn('Load')?.disabled;
              btn('Load').click();
              await wait(80);
              out.glowAfterLoad = get().glow;
              // Save as new.
              const sel = document.getElementById('preset-select');
              sel.value = 'new';
              sel.dispatchEvent(new Event('change'));
              await wait(30);
              setGlow(0.5);
              await wait(30);
              document.querySelector('#presets input').value = 'Bright';
              btn('Save').click();
              await wait(80);
              out.afterSecondSave = options();
              out.selectedAfterSave = document.getElementById('preset-select').selectedOptions[0].textContent;
              // Rename, then delete.
              btn('Rename').click();
              await wait(30);
              document.querySelector('#presets input').value = 'Bright 2';
              btn('Save name').click();
              await wait(50);
              out.afterRename = options();
              btn('Delete').click();
              await wait(50);
              out.afterDelete = options();
              out.pinnedAfter = get().pinned;
              // Collapse "Reactivity".
              const sec = document.querySelector('section[data-key=reactivity]');
              sec.querySelector('.sec-toggle').click();
              out.reactivityCollapsed = sec.classList.contains('collapsed') && getComputedStyle(sec.querySelector('#reactivity')).display === 'none';
              out.collapsedRemembered = localStorage.getItem('sv.settingsCollapsed');
              sec.querySelector('.sec-toggle').click();
              // Leave a preset selected for the screenshot.
              document.querySelector('#presets input') || null;
              return out;
            })()`,
          )
          .catch((e) => ({ error: String(e) }));
        await new Promise((r) => setTimeout(r, 300));
        fs.writeFileSync(path.join(dir, 'settings-presets.png'), (await settingsWin.webContents.capturePage()).toPNG());
        report.settingsWidgetSize = await settingsWin.webContents
          .executeJavaScript('document.getElementById("widget-size-value").textContent')
          .catch(() => null);
        settingsWin.focus();
        let img = null;
        for (let i = 0; i < 4 && !img; i++) {
          try {
            img = await settingsWin.webContents.capturePage();
          } catch {
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
        if (img) fs.writeFileSync(path.join(dir, 'settings.png'), img.toPNG());
        report.settingsDesktopSection = await settingsWin.webContents.executeJavaScript(
          '!document.getElementById("desktop-section").hidden',
        );
      }
      if (widget) {
        report.widgetStateLater = JSON.parse(await widget.webContents.executeJavaScript('JSON.stringify(window.__sv || {})'));
      }
    } catch (err) {
      report.error = String(err && err.stack ? err.stack : err);
    }
    fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
    app.exit(0);
  }, 6000);
}

// ---------------- startup ----------------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (argv.includes('--screensaver')) startScreensaver(true);
    else openMainWindow();
  });

  // Stay alive in the tray when windows close.
  app.on('window-all-closed', () => {});

  app.whenReady().then(async () => {
    loadSettings();
    app.setAppUserModelId('com.sphere.visualizer');

    // System-audio loopback for getDisplayMedia: no picker in the desktop app.
    session.defaultSession.setDisplayMediaRequestHandler(
      (_request, callback) => {
        desktopCapturer
          .getSources({ types: ['screen'] })
          .then((sources) => callback({ video: sources[0], audio: 'loopback' }))
          .catch(() => callback({}));
      },
      { useSystemPicker: false },
    );

    try {
      baseUrl = isDev ? DEV_URL : await serveDist();
    } catch (err) {
      dialog.showErrorBox(
        'Sphere Visualizer',
        `Could not start the local server on port ${PROD_PORT} (${err.message}). Is another copy running?`,
      );
      app.quit();
      return;
    }

    const trayImage = nativeImage.createFromPath(path.join(__dirname, 'tray.png'));
    tray = new Tray(trayImage.resize({ width: 16, height: 16, quality: 'best' }));
    tray.setToolTip('Sphere Visualizer');
    tray.on('click', () => tray.popUpContextMenu());

    if (settings.widget) createWidget();
    rebuildMenu();
    // Escape hatch for click-through mode (the widget itself can't be clicked then).
    globalShortcut.register(LOCK_SHORTCUT, () => setLocked(!settings.locked));
    globalShortcut.register(PIN_SHORTCUT, togglePinned);
    app.on('will-quit', () => globalShortcut.unregisterAll());
    watchIdle();
    // Tell the user when a newer version is on GitHub (not in dev runs / self-tests).
    updater.onChange(rebuildMenu);
    if (!isDev && !selfTesting) updater.start();
    else if (process.argv.includes('--check-updates')) void updater.check(true);
    powerMonitor.on('lock-screen', stopScreensaver);
    powerMonitor.on('suspend', stopScreensaver);

    const selftestArg = process.argv.find((a) => a.startsWith('--selftest='));
    if (selftestArg) {
      selfTest(selftestArg.slice('--selftest='.length));
    } else if (process.argv.includes('--screensaver')) {
      startScreensaver(true);
    } else if (!settings.firstRunDone && !process.argv.includes('--hidden')) {
      // First launch: open the full window so Spotify can be connected.
      openMainWindow();
      settings.firstRunDone = true;
      saveSettings();
    }
  });
}

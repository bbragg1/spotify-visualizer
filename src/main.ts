import './style.css';
import { Vector3 } from 'three';
import { AudioAnalysis, FrameDelay } from './audio/bands';
import { AudioCapture } from './audio/capture';
import { DEFAULT_PALETTE, extractPalette, PaletteTween, type Palette } from './color/palette';
import { loadSettings, onSettingsChange, shareSphereColors, updateSettings } from './settings/store';
import { getAccessToken, handleCallback, hasClientId, isLoggedIn, login, logout, redirectUri } from './spotify/auth';
import { NowPlaying } from './spotify/nowPlaying';
import { Stage } from './stage';
import type { PullDir } from './interaction/spin';
import { control, failureMessage, type MusicAction } from './spotify/control';
import { Overlay } from './ui/overlay';

// ---------- mode ----------
// window      – the normal page (browser, or the desktop app's full window)
// widget      – desktop: transparent always-on-top window, only the sphere shows
// screensaver – desktop: fullscreen, exits on any input

type Mode = 'window' | 'widget' | 'screensaver';
const params = new URLSearchParams(location.search);
const modeParam = params.get('mode');
const mode: Mode = modeParam === 'widget' || modeParam === 'screensaver' ? modeParam : 'window';
const desktop = window.desktop;
document.body.classList.add(`mode-${mode}`);

// ---------- stage ----------

// The widget window is WIDGET_PAD × the sphere's area (room for the stretch),
// so the camera sits further back to keep the sphere the same size on screen.
// Keep in sync with WIDGET_PAD in electron/main.cjs.
const WIDGET_PAD = 1.75;
let wheelAccum = 0;
// Music gestures on the sphere (widget and window). The functions are defined
// further down, with the Spotify code.
const musicCallbacks = {
  onDoubleTap: () => void runMusic('toggle'),
  onPullPulse: (dir: PullDir, count: number) => pullPulse(dir, count),
  onPullRelease: (dir: PullDir, count: number) => pullRelease(dir, count),
  onHoldStill: () => showSongCard(),
};
const stage = new Stage(document.getElementById('app')!, {
  zoom: mode === 'widget' ? 3.35 * WIDGET_PAD : mode === 'screensaver' ? 4.6 : 4.4,
  edgeFade: mode === 'widget',
  callbacks:
    mode === 'widget' && desktop
      ? {
          // Widget: scroll resizes the window; pulling past the stretch drags the window.
          onWheel: (deltaY) => {
            wheelAccum += deltaY;
            if (Math.abs(wheelAccum) >= 50) {
              desktop.resizeWidget(wheelAccum < 0 ? 30 : -30);
              wheelAccum = 0;
            }
          },
          onMoveStart: () => desktop.moveWidgetStart(),
          onMove: (dx, dy) => desktop.moveWidgetBy(dx, dy),
          onMoveEnd: () => desktop.moveWidgetEnd(),
          ...musicCallbacks,
        }
      : mode === 'window'
        ? {
            // Full window: pulling past the stretch drags the sphere around; double-click recenters.
            onMoveStart: () => stage.beginMove(),
            onMove: (dx, dy) => stage.moveBy(dx, dy),
            onDoubleClick: () => stage.recenter(),
            ...musicCallbacks,
          }
        : {},
});
const { sphere } = stage;

let settings = loadSettings();
stage.applySettings(settings);
desktop?.reportPinned(settings.pinned);
onSettingsChange((s) => {
  if (s.pinned !== settings.pinned) desktop?.reportPinned(s.pinned);
  settings = s;
  stage.applySettings(s);
});

/** Pin in place on/off (M key, Ctrl+Alt+P in the desktop app, tray, settings). */
function togglePinned() {
  const s = updateSettings({ pinned: !settings.pinned });
  overlay.showToast(s.pinned ? 'Pinned in place' : 'Free to move: pull past the stretch to move it', 1800);
}
desktop?.onTogglePin(togglePinned);
// Test hooks for the desktop self-test.
(window as unknown as { __svRadius: () => number }).__svRadius = () => stage.sphereRadiusPx(1);
(window as unknown as { __svUpdate: typeof updateSettings }).__svUpdate = updateSettings;

const palette = new PaletteTween(DEFAULT_PALETTE);
const capture = new AudioCapture();
const analysis = new AudioAnalysis();
const syncDelay = new FrameDelay();
syncDelay.delayMs = Number(localStorage.getItem('sv.syncDelay')) || 0;
const overlay = new Overlay();
document.getElementById('redirect-uri')!.textContent = redirectUri();

function adjustSync(deltaMs: number) {
  syncDelay.delayMs = Math.min(600, Math.max(0, syncDelay.delayMs + deltaMs));
  localStorage.setItem('sv.syncDelay', String(syncDelay.delayMs));
  overlay.showToast(
    syncDelay.delayMs === 0 ? 'Sync: no delay (fastest)' : `Sync: visuals delayed ${syncDelay.delayMs} ms`,
    1500,
  );
}
// Keep the sync setting in step across desktop windows.
window.addEventListener('storage', (e) => {
  if (e.key === 'sv.syncDelay') syncDelay.delayMs = Number(e.newValue) || 0;
});

function openSettings() {
  if (desktop) desktop.openSettings();
  else if (!matchMedia('(any-pointer: fine)').matches) location.assign(`${import.meta.env.BASE_URL}settings.html`);
  else window.open(`${import.meta.env.BASE_URL}settings.html`, 'sv-settings');
}
overlay.onOpenSettings = openSettings;

// ---------- audio ----------

let audioError = '';
overlay.onStartAudio = async () => {
  try {
    await capture.start();
    overlay.setAudioActive(true);
    if (mode === 'window') overlay.showToast(AudioCapture.usesMicrophone ? 'Listening through the microphone' : 'Listening to system audio');
    keepAwake();
    showMicState();
  } catch (err) {
    const e = err as Error;
    audioError = `${e.name}: ${e.message}`;
    console.warn('Audio capture failed', e);
    // NotAllowedError = user closed the picker; don't nag.
    if (e.name !== 'NotAllowedError') overlay.showToast(e.message, 5000);
  }
};
// Phones: keep the screen on while the sphere is listening.
let wakeLock: WakeLockSentinel | null = null;
function keepAwake() {
  if (desktop || !('wakeLock' in navigator) || wakeLock || document.visibilityState !== 'visible') return;
  navigator.wakeLock
    .request('screen')
    .then((lock) => {
      wakeLock = lock;
      lock.addEventListener('release', () => (wakeLock = null));
    })
    .catch(() => {});
}
document.addEventListener('visibilitychange', () => {
  if (capture.active || AudioCapture.usesMicrophone) keepAwake();
});
// Phones: listening through the mic pauses music playing on the phone itself
// (iOS rule), so it's opt-in, explained, and easy to turn off again. Without
// it the sphere keeps breathing gently in the album's colors.
const micNote = document.getElementById('mic-note')!;
const micStop = document.getElementById('btn-mic-stop')!;
if (AudioCapture.usesMicrophone) {
  document.getElementById('btn-audio')!.textContent = 'Listen with mic';
  micNote.hidden = false;
  micStop.addEventListener('click', () => {
    capture.stop();
    overlay.setAudioActive(false);
    showMicState();
    overlay.showToast('Mic off. You can play music on this phone again');
  });
  // Keep the screen on in colors-only mode too.
  keepAwake();
  window.addEventListener('pointerdown', keepAwake);
}
function showMicState() {
  if (!AudioCapture.usesMicrophone) return;
  micNote.hidden = capture.active;
  micStop.hidden = !capture.active;
}

capture.onEnded = () => {
  overlay.setAudioActive(false);
  showMicState();
  overlay.showToast('Audio sharing stopped');
};
overlay.setAudioActive(false);

// Dev/preview switches: ?demo (synthetic beat), ?meters, ?art=<url>, ?pull=<n> (stretch test),
// ?swatches (show the album art next to the colors picked from it)
if (params.has('demo')) {
  capture.startDemo();
  overlay.setAudioActive(true);
  // Browsers start AudioContexts suspended until a click.
  window.addEventListener('pointerdown', () => void capture.resume(), { once: true });
} else if (desktop) {
  // The desktop app captures system audio directly; no picker, no click.
  void overlay.onStartAudio();
  // Windows' first screen-capture setup can be slow; retry if it hasn't come up.
  let tries = 0;
  const watchdog = window.setInterval(() => {
    if (capture.active || ++tries > 3) window.clearInterval(watchdog);
    else void overlay.onStartAudio();
  }, 10000);
}
if (params.get('style') === 'rings') sphere.applySettings({ ...settings, style: 'rings' });
if (params.has('meters')) overlay.toggleMeters();
const testArt = params.get('art');
if (testArt) {
  extractPalette(testArt)
    .then((p) => {
      palette.set(p);
      palette.snap(); // test/preview: show the result right away
      showSwatches(p, testArt);
    })
    .catch((e) => overlay.showToast(`Could not read ${testArt}: ${(e as Error).message}`, 5000));
}
// ?glow=0.05: preview a glow level without saving it.
if (params.has('glow')) stage.applySettings({ ...settings, glow: Number(params.get('glow')) });
const testPull = Number(params.get('pull'));
if (testPull) {
  // Pull the front of the sphere out toward the upper right, as if dragged.
  const v = new Vector3(0.8, 0.45, 0.4).normalize().multiplyScalar(testPull);
  stage.testPull = v;
}

function setPalette(p: Palette, art?: string) {
  palette.set(p);
  shareSphereColors(p); // so the settings preview matches
  showSwatches(p, art);
}

/** ?swatches: a strip with the cover, the picked colors (with weights) and the cover type. */
function showSwatches(p: Palette, art?: string) {
  if (!params.has('swatches')) return;
  let el = document.getElementById('swatches');
  if (!el) {
    el = document.createElement('div');
    el.id = 'swatches';
    el.style.cssText =
      'position:fixed;left:16px;bottom:16px;z-index:20;display:flex;gap:6px;align-items:center;padding:6px;' +
      'border-radius:10px;background:rgba(10,14,24,.8);font:11px system-ui;color:#cde;pointer-events:none';
    document.body.appendChild(el);
  }
  const hexOf = (c: number[]) => `rgb(${c.map((v) => Math.round(v * 255)).join(',')})`;
  const total = p.weights.reduce((a, b) => a + b, 0) || 1;
  el.innerHTML =
    (art ? `<img src="${art}" style="width:56px;height:56px;border-radius:4px;object-fit:cover">` : '') +
    p.colors
      .map(
        (c, i) =>
          `<div style="text-align:center"><div style="width:34px;height:34px;border-radius:4px;background:${hexOf(c)}"></div>` +
          `${Math.round((p.weights[i] / total) * 100)}%</div>`,
      )
      .join('') +
    `<div style="padding:0 6px">${p.kind}</div>`;
}

// ---------- Spotify ----------

let currentArt: string | null = null;
const nowPlaying = new NowPlaying({
  onTrack: (track) => {
    overlay.setTrack(track);
    if (track?.artUrl && track.artUrl !== currentArt) {
      currentArt = track.artUrl;
      extractPalette(track.artUrl)
        .then((p) => {
          if (currentArt === track.artUrl) setPalette(p, track.artUrl ?? undefined);
        })
        .catch((err) => console.warn('Palette extraction failed', err));
    }
  },
  onSignedOut: () => overlay.setSpotifyState('signed-out'),
  onError: (msg) => overlay.showToast(msg, 5000),
});

// ---------- music gestures ----------
// Spotify's Web API first (Premium). On the desktop, Windows media keys if
// that doesn't work, so it still controls the Spotify app.

const MUSIC_LABEL: Record<MusicAction, string> = {
  toggle: '⏯ Play / pause',
  play: '▶ Playing',
  pause: '⏸ Paused',
  next: '⏭ Next',
  previous: '⏮ Previous',
  restart: '↺ Restart',
  'volume-up': '🔊 Volume up',
  'volume-down': '🔉 Volume down',
};
// ?musictest: record actions instead of calling Spotify (automated tests).
const musicTest = params.has('musictest');
const musicLog: string[] = [];
(window as unknown as { __svMusicLog: string[] }).__svMusicLog = musicLog;
let mediaKeyHintShown = false;

async function runMusic(action: MusicAction): Promise<void> {
  if (musicTest) {
    musicLog.push(action);
    overlay.showToast(MUSIC_LABEL[action], 1200);
    return;
  }
  const res = await control(action);
  if (!res.failure) {
    const label =
      action === 'toggle'
        ? res.playing
          ? MUSIC_LABEL.play
          : MUSIC_LABEL.pause
        : res.volume !== undefined
          ? `Volume ${res.volume}%`
          : MUSIC_LABEL[action];
    overlay.showToast(label, 1200);
    nowPlaying.refresh();
    return;
  }
  // Desktop: fall back to the media keys (works with the Spotify app, no Premium needed).
  if (desktop && (await desktop.mediaKey(action).catch(() => false))) {
    let label = MUSIC_LABEL[action];
    if (res.failure === 'scope' && !mediaKeyHintShown) {
      mediaKeyHintShown = true;
      label += ' · reconnect Spotify for full control';
    }
    overlay.showToast(label, res.failure === 'scope' ? 2600 : 1200);
    nowPlaying.refresh(600);
    return;
  }
  overlay.showToast(failureMessage(res.failure), 3500);
  if (res.failure === 'scope') overlay.showReconnect();
}

/** Pulled and held: each pulse swells the sphere; some pulses do something. Return true to end the grab. */
function pullPulse(dir: PullDir, count: number): boolean {
  if (musicTest) musicLog.push(`pulse:${dir}${count}@${Math.round(performance.now())}`);
  stage.pulse(1);
  if (dir === 'right') {
    if (count < 2) {
      overlay.showToast('Next ●○', 900);
      return false;
    }
    stage.pulse(1.8);
    void runMusic('next');
    return true;
  }
  if (dir === 'left') {
    if (count < 3) {
      overlay.showToast(count === 1 ? 'Restart ●○○' : 'Let go: restart · hold: previous ●●○', 900);
      return false;
    }
    stage.pulse(1.8);
    void runMusic('previous');
    return true;
  }
  // Up / down: volume, one step per pulse for as long as it's held.
  void runMusic(dir === 'up' ? 'volume-up' : 'volume-down');
  return false;
}

/** Let go after pulsing: pulling left for two pulses restarts the song. */
function pullRelease(dir: PullDir, count: number): void {
  if (dir === 'left' && count === 2) {
    stage.pulse(1.8);
    void runMusic('restart');
  }
}

/** Hold the sphere still: show what's playing. */
function showSongCard(): void {
  stage.pulse(0.6);
  const track =
    nowPlaying.latest ??
    (musicTest
      ? { id: 't', name: 'Test song', artists: 'Test artist', artUrl: null, artUrlLarge: null, isPlaying: true,
          progressMs: 61_000, durationMs: 200_000, fetchedAt: performance.now() }
      : null);
  if (!track) {
    overlay.showToast(isLoggedIn() ? 'Nothing playing on Spotify' : 'Connect Spotify to see the song', 1800);
    return;
  }
  // Accent = the album's strongest color.
  let best = 0;
  for (let i = 1; i < palette.weights.length; i++) if (palette.weights[i] > palette.weights[best]) best = i;
  overlay.showSongCard(track, `#${palette.colors[best].getHexString()}`);
}

overlay.onConnect = () => void login().catch((e) => overlay.showToast((e as Error).message, 5000));
overlay.onLogout = () => {
  logout();
  nowPlaying.stop();
  currentArt = null;
  setPalette(DEFAULT_PALETTE);
  overlay.setSpotifyState('signed-out');
};

async function initSpotify() {
  if (!hasClientId()) {
    overlay.setSpotifyState('no-client-id');
    return;
  }
  const error = await handleCallback();
  if (error) overlay.showToast(error, 6000);
  if (isLoggedIn() && (await getAccessToken())) {
    overlay.setSpotifyState('signed-in');
    nowPlaying.start();
  } else {
    overlay.setSpotifyState('signed-out');
  }
}
void initSpotify();

// Logging in from one desktop window signs in the widget/screensaver too.
window.addEventListener('storage', (e) => {
  if (e.key !== 'sv.token' || !hasClientId()) return;
  if (isLoggedIn()) {
    overlay.setSpotifyState('signed-in');
    nowPlaying.start();
  } else {
    nowPlaying.stop();
    overlay.setSpotifyState('signed-out');
  }
});

// ---------- widget: click-through except over the sphere ----------

if (mode === 'widget' && desktop) {
  const bar = document.getElementById('widget-bar')!;
  let ignoring = true;
  let locked = false;
  let hideTimer: number | undefined;

  const setIgnore = (ignore: boolean) => {
    if (ignore !== ignoring) {
      ignoring = ignore;
      desktop.setIgnoreMouse(ignore);
    }
  };
  const showBar = (show: boolean) => {
    clearTimeout(hideTimer);
    if (show) document.body.classList.add('widget-hover');
    else hideTimer = window.setTimeout(() => document.body.classList.remove('widget-hover'), 900);
  };

  // Keep the toolbar just above the sphere (the window has margin around it).
  const placeBar = () => {
    bar.style.top = `${Math.max(4, Math.round(window.innerHeight / 2 - stage.sphereRadiusPx() - 15))}px`;
  };
  placeBar();
  window.addEventListener('resize', placeBar);

  window.addEventListener('mousemove', (e) => {
    if (locked) return;
    const inSphere =
      Math.hypot(e.clientX - window.innerWidth / 2, e.clientY - window.innerHeight / 2) < stage.sphereRadiusPx();
    const r = bar.getBoundingClientRect();
    const inBar =
      document.body.classList.contains('widget-hover') &&
      e.clientX >= r.left - 8 &&
      e.clientX <= r.right + 8 &&
      e.clientY >= r.top - 8 &&
      e.clientY <= r.bottom + 8;
    const interactive = inSphere || inBar || stage.spin.isDragging;
    setIgnore(!interactive);
    // Pinned: no toolbar, just the sphere to play with.
    showBar(interactive && !stage.spin.isDragging && !settings.pinned);
  });
  document.addEventListener('mouseleave', () => {
    if (!stage.spin.isDragging) {
      setIgnore(true);
      showBar(false);
    }
  });
  onSettingsChange((s) => {
    if (s.pinned) document.body.classList.remove('widget-hover');
  });
  desktop.onLocked((v) => {
    locked = v;
    ignoring = true;
    document.body.classList.remove('widget-hover');
    if (v) overlay.showToast('Click-through on · Ctrl+Alt+L to undo', 2500);
  });

  bar.addEventListener('click', (e) => {
    const action = (e.target as HTMLElement).closest('button')?.dataset.act;
    if (action === 'style') {
      const s = updateSettings({ style: settings.style === 'spiral' ? 'rings' : 'spiral' });
      overlay.showToast(s.style === 'spiral' ? 'Spiral' : 'Rings', 1000);
    } else if (action === 'smaller') desktop.resizeWidget(-60);
    else if (action === 'bigger') desktop.resizeWidget(60);
    else if (action === 'lock') desktop.setLocked(true);
    else if (action === 'settings') desktop.openSettings();
    else if (action === 'window') desktop.openWindow();
    else if (action === 'hide') desktop.hideWidget();
  });
}

// ---------- screensaver: any input exits ----------

if (mode === 'screensaver') {
  const started = performance.now();
  let origin: { x: number; y: number } | null = null;
  const exit = () => {
    if (performance.now() - started < 1500) return; // ignore the input that started it
    if (desktop) desktop.exitScreensaver();
    else window.close();
  };
  window.addEventListener('mousemove', (e) => {
    if (!origin) origin = { x: e.screenX, y: e.screenY };
    else if (Math.hypot(e.screenX - origin.x, e.screenY - origin.y) > 12) exit();
  });
  window.addEventListener('keydown', exit);
  window.addEventListener('pointerdown', exit);
  window.addEventListener('wheel', exit);
}

// ---------- keys ----------

window.addEventListener('keydown', (e) => {
  if (mode === 'screensaver') return;
  if (e.metaKey || e.ctrlKey || e.altKey || e.target instanceof HTMLInputElement) return;
  switch (e.key.toLowerCase()) {
    case 's': {
      const s = updateSettings({ style: settings.style === 'spiral' ? 'rings' : 'spiral' });
      overlay.showToast(s.style === 'spiral' ? 'Spiral' : 'Rings', 1200);
      break;
    }
    case 'p':
      updateSettings({ particles: !settings.particles });
      break;
    case 'm':
      togglePinned();
      break;
    case 'c':
      openSettings();
      break;
    case '[':
      adjustSync(-20);
      break;
    case ']':
      adjustSync(20);
      break;
    case 'd':
      overlay.toggleMeters();
      break;
    case 'h':
      overlay.toggleHidden();
      break;
    case 'f':
      if (mode !== 'window') break;
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen();
      break;
  }
});

// ---------- loop ----------

let last = performance.now();
let time = 0;
let bgTimer = 0;

function frame(now: number) {
  // rAF timestamps can be earlier than performance.now() taken at startup: never step backwards.
  const dt = Math.min(Math.max((now - last) / 1000, 0), 0.1);
  last = now;
  time += dt;

  const audio = syncDelay.push(analysis.update(capture.analyser, capture.sampleRate, dt, time), now);
  palette.update(dt);
  stage.render(audio, dt, time, palette);

  // Small debug surface for the desktop self-test (a few times a second).
  bgTimer -= dt;
  if (bgTimer <= 0) {
    bgTimer = 0.1;
    (window as unknown as { __sv: object }).__sv = { mode, audioActive: capture.active, audioError, energy: audio.energy, moving: stage.spin.isMoving, activity: stage.activityLevel };
  }

  overlay.drawMeters(audio);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

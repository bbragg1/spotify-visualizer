/**
 * Visual settings, shared by every page of the same origin (browser tabs, or the
 * desktop widget / screensaver / full window / settings window) via
 * localStorage. Changes from another window arrive through the "storage" event,
 * so sliders in the settings window update the widget live.
 */

export type LineStyle = 'spiral' | 'rings';

export interface VisualSettings {
  /** Reactivity multipliers, 1 = default, 0 = off, 2 = double. */
  bass: number;
  mids: number;
  treble: number;
  beat: number;
  wobble: number;
  /** Glow slider, 0..1 (shown as 0–100 %); Stage maps it through a response curve. */
  glow: number;
  /** Overall sphere opacity, 0.1..1. */
  opacity: number;
  /** Line thickness in CSS pixels. */
  lineWidth: number;
  /** Idle spin speed multiplier. */
  spinSpeed: number;
  /** How far lines stretch when you drag the sphere. */
  stretch: number;
  /** Number of rings in the rings style. */
  rings: number;
  particles: boolean;
  /** Pinned: drag to stretch and spin, but pulling never moves it across the screen. */
  pinned: boolean;
  /** Double-tap / pull-and-hold on the sphere controls the music. */
  musicGestures: boolean;
  style: LineStyle;
}

export const DEFAULT_SETTINGS: VisualSettings = {
  bass: 1,
  mids: 1,
  treble: 1,
  beat: 1,
  wobble: 1,
  glow: 0.35,
  opacity: 1,
  lineWidth: 1.5,
  spinSpeed: 1,
  stretch: 1,
  rings: 38,
  particles: true,
  pinned: true,
  musicGestures: true,
  style: 'spiral',
};

/** Slider ranges, used by the settings page and to sanitize stored values. */
export const RANGES: Record<
  Exclude<keyof VisualSettings, 'particles' | 'pinned' | 'musicGestures' | 'style'>,
  { min: number; max: number; step: number }
> = {
  bass: { min: 0, max: 2.5, step: 0.05 },
  mids: { min: 0, max: 2.5, step: 0.05 },
  treble: { min: 0, max: 2.5, step: 0.05 },
  beat: { min: 0, max: 2.5, step: 0.05 },
  wobble: { min: 0, max: 3, step: 0.05 },
  glow: { min: 0, max: 1, step: 0.01 },
  opacity: { min: 0.1, max: 1, step: 0.05 },
  lineWidth: { min: 0.5, max: 6, step: 0.1 },
  spinSpeed: { min: 0, max: 4, step: 0.05 },
  stretch: { min: 0, max: 2, step: 0.05 },
  rings: { min: 8, max: 90, step: 1 },
};

const KEY = 'sv.visual';
const listeners = new Set<(s: VisualSettings) => void>();

function readJson<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T | null) ?? fallback;
  } catch {
    return fallback; // corrupt value
  }
}

export function loadSettings(): VisualSettings {
  return sanitize(readJson<Partial<VisualSettings>>(KEY, {}));
}

/** Fill in missing values and clamp everything into range. */
function sanitize(stored: Partial<VisualSettings>): VisualSettings {
  const s: VisualSettings = { ...DEFAULT_SETTINGS, ...stored };
  for (const [key, r] of Object.entries(RANGES) as [keyof typeof RANGES, (typeof RANGES)[keyof typeof RANGES]][]) {
    const v = Number(s[key]);
    s[key] = Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, v)) : DEFAULT_SETTINGS[key];
  }
  s.rings = Math.round(s.rings);
  s.particles = Boolean(s.particles);
  s.pinned = Boolean(s.pinned);
  s.musicGestures = Boolean(s.musicGestures);
  if (s.style !== 'spiral' && s.style !== 'rings') s.style = DEFAULT_SETTINGS.style;
  return s;
}

// ---------- personal default and presets ----------
// Both store the look/reactivity only: "pin in place" and "music gestures" are
// left as they are when one is applied.

export type SphereLook = Omit<VisualSettings, 'pinned' | 'musicGestures'>;
export interface Preset {
  name: string;
  settings: SphereLook;
}
export const PRESET_SLOTS = 8;
const PERSONAL_KEY = 'sv.personalDefault';
const PRESETS_KEY = 'sv.presets';

function lookOf(s: VisualSettings): SphereLook {
  const { pinned: _pinned, musicGestures: _gestures, ...look } = s;
  return look;
}

/** Apply a saved look on top of the current settings (keeps "pin in place"). */
export function applyLook(look: Partial<VisualSettings>): VisualSettings {
  const current = loadSettings();
  const s = sanitize({ ...look, pinned: current.pinned, musicGestures: current.musicGestures });
  saveSettings(s);
  return s;
}

export function loadPersonalDefault(): SphereLook | null {
  const p = readJson<Partial<VisualSettings> | null>(PERSONAL_KEY, null);
  return p ? lookOf(sanitize(p)) : null;
}
export function savePersonalDefault(s: VisualSettings): void {
  localStorage.setItem(PERSONAL_KEY, JSON.stringify(lookOf(s)));
}

/** Always PRESET_SLOTS entries; null = empty slot. */
export function loadPresets(): (Preset | null)[] {
  const raw = readJson<unknown[]>(PRESETS_KEY, []);
  return Array.from({ length: PRESET_SLOTS }, (_, i) => {
    const p = (Array.isArray(raw) ? raw[i] : null) as Partial<Preset> | null;
    if (!p || typeof p !== 'object' || !p.settings) return null;
    return { name: String(p.name ?? '').slice(0, 40) || `Preset ${i + 1}`, settings: lookOf(sanitize(p.settings)) };
  });
}
export function savePreset(slot: number, name: string, s: VisualSettings): void {
  const all = loadPresets();
  all[slot] = { name: name.trim().slice(0, 40) || `Preset ${slot + 1}`, settings: lookOf(s) };
  localStorage.setItem(PRESETS_KEY, JSON.stringify(all));
}
export function renamePreset(slot: number, name: string): void {
  const all = loadPresets();
  const p = all[slot];
  if (!p) return;
  p.name = name.trim().slice(0, 40) || `Preset ${slot + 1}`;
  localStorage.setItem(PRESETS_KEY, JSON.stringify(all));
}
export function clearPreset(slot: number): void {
  const all = loadPresets();
  all[slot] = null;
  localStorage.setItem(PRESETS_KEY, JSON.stringify(all));
}

export function saveSettings(s: VisualSettings): void {
  localStorage.setItem(KEY, JSON.stringify(s));
  for (const cb of listeners) cb(s); // "storage" only fires in *other* windows
}

export function updateSettings(patch: Partial<VisualSettings>): VisualSettings {
  const s = { ...loadSettings(), ...patch };
  saveSettings(s);
  return s;
}

/** Called with fresh settings whenever they change in this or any other window. */
export function onSettingsChange(cb: (s: VisualSettings) => void): void {
  listeners.add(cb);
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) cb(loadSettings());
  });
}

// The current album palette, shared so the settings preview matches.
const PALETTE_KEY = 'sv.palette';
export function shareSphereColors(p: unknown): void {
  localStorage.setItem(PALETTE_KEY, JSON.stringify(p));
}
export function readSharedColors<T>(): T | null {
  try {
    return JSON.parse(localStorage.getItem(PALETTE_KEY) ?? 'null') as T | null;
  } catch {
    return null;
  }
}
export function onSharedColorsChange<T>(cb: (p: T) => void): void {
  window.addEventListener('storage', (e) => {
    if (e.key === PALETTE_KEY && e.newValue) cb(JSON.parse(e.newValue) as T);
  });
}

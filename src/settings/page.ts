import './settings.css';
import { AudioAnalysis } from '../audio/bands';
import { AudioCapture } from '../audio/capture';
import { normalizePalette, PaletteTween } from '../color/palette';
import { Stage } from '../stage';
import {
  applyLook,
  clearPreset,
  DEFAULT_SETTINGS,
  loadPersonalDefault,
  loadPresets,
  loadSettings,
  renamePreset,
  savePersonalDefault,
  savePreset,
  onSettingsChange,
  onSharedColorsChange,
  RANGES,
  readSharedColors,
  updateSettings,
  type VisualSettings,
} from './store';

type NumericKey = keyof typeof RANGES;

const pct = (v: number) => `${Math.round(v * 100)}%`;
const SLIDERS: Record<'reactivity' | 'look', { key: NumericKey; label: string; hint: string; fmt: (v: number) => string }[]> = {
  reactivity: [
    { key: 'bass', label: 'Bass', hint: 'Equator swells with kicks and bass', fmt: pct },
    { key: 'mids', label: 'Mids', hint: 'Middle bands bend with vocals and instruments', fmt: pct },
    { key: 'treble', label: 'Treble', hint: 'Poles shimmer with hi-hats and cymbals', fmt: pct },
    { key: 'beat', label: 'Beat kick', hint: 'Whole-sphere pulse and flash on each kick', fmt: pct },
    { key: 'wobble', label: 'Wobble', hint: 'Always-on organic drift', fmt: pct },
  ],
  look: [
    { key: 'glow', label: 'Glow', hint: '', fmt: pct },
    { key: 'opacity', label: 'Opacity', hint: 'See-through sphere, handy for the corner widget', fmt: pct },
    { key: 'lineWidth', label: 'Line thickness', hint: '', fmt: (v) => `${v.toFixed(1)} px` },
    { key: 'spinSpeed', label: 'Spin speed', hint: '', fmt: pct },
    { key: 'stretch', label: 'Stretchiness', hint: 'How far lines stretch when you drag', fmt: pct },
    { key: 'rings', label: 'Number of rings', hint: 'Rings style only', fmt: (v) => `${Math.round(v)}` },
  ],
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const inputs = new Map<NumericKey, { input: HTMLInputElement; value: HTMLElement; fmt: (v: number) => string }>();

// ---------- controls ----------

for (const [group, sliders] of Object.entries(SLIDERS)) {
  const host = $(group);
  for (const { key, label, hint, fmt } of sliders) {
    const r = RANGES[key];
    const row = document.createElement('label');
    row.className = 'row slider';
    row.innerHTML = `
      <span class="label">${label}${hint ? `<small>${hint}</small>` : ''}</span>
      <span class="value"></span>
      <input type="range" min="${r.min}" max="${r.max}" step="${r.step}" />`;
    const input = row.querySelector('input')!;
    const value = row.querySelector<HTMLElement>('.value')!;
    input.addEventListener('input', () => {
      value.textContent = fmt(Number(input.value));
      updateSettings({ [key]: Number(input.value) } as Partial<VisualSettings>);
    });
    // Double-click a slider to reset just that one.
    input.addEventListener('dblclick', () => updateSettings({ [key]: DEFAULT_SETTINGS[key] } as Partial<VisualSettings>));
    inputs.set(key, { input, value, fmt });
    host.appendChild(row);
  }
}

// ---------- master reactivity: scales the five reactivity sliders together ----------

const REACT_KEYS = SLIDERS.reactivity.map((s) => s.key);
const MASTER_MAX = 2.5;
const meanReactivity = (s: VisualSettings) => REACT_KEYS.reduce((sum, k) => sum + s[k], 0) / REACT_KEYS.length;
const master = (() => {
  const row = document.createElement('label');
  row.className = 'row slider master';
  row.innerHTML = `
    <span class="label">All reactivity<small>Moves every slider below at once, keeping their balance</small></span>
    <span class="value"></span>
    <input type="range" min="0" max="${MASTER_MAX}" step="0.05" />`;
  $('reactivity').prepend(row);
  return { input: row.querySelector('input')!, value: row.querySelector<HTMLElement>('.value')! };
})();
// Scale from the values at the start of the drag, so clamping one slider at its
// max/min doesn't permanently distort the others mid-drag.
let masterBase: VisualSettings | null = null;
master.input.addEventListener('input', () => {
  masterBase ??= loadSettings();
  const target = Number(master.input.value);
  const baseMean = meanReactivity(masterBase);
  const patch: Partial<Record<NumericKey, number>> = {};
  for (const k of REACT_KEYS) {
    const v = baseMean > 0.01 ? masterBase[k] * (target / baseMean) : target;
    const r = RANGES[k];
    patch[k] = Math.min(r.max, Math.max(r.min, Math.round(v / r.step) * r.step));
  }
  master.value.textContent = pct(target);
  updateSettings(patch as Partial<VisualSettings>);
});
master.input.addEventListener('change', () => (masterBase = null));
master.input.addEventListener('blur', () => (masterBase = null));
master.input.addEventListener('dblclick', () => {
  masterBase = null;
  updateSettings(Object.fromEntries(REACT_KEYS.map((k) => [k, DEFAULT_SETTINGS[k]])) as Partial<VisualSettings>);
});

const styleButtons = [...document.querySelectorAll<HTMLButtonElement>('#style button')];
styleButtons.forEach((b) =>
  b.addEventListener('click', () => updateSettings({ style: b.dataset.style as VisualSettings['style'] })),
);
const particles = $<HTMLInputElement>('particles');
particles.addEventListener('change', () => updateSettings({ particles: particles.checked }));
const pinned = $<HTMLInputElement>('pinned');
pinned.addEventListener('change', () => updateSettings({ pinned: pinned.checked }));
const musicGestures = $<HTMLInputElement>('music-gestures');
musicGestures.addEventListener('change', () => updateSettings({ musicGestures: musicGestures.checked }));
// ---------- collapsible sections (remembered) ----------

const COLLAPSED_KEY = 'sv.settingsCollapsed';
const collapsed = new Set<string>(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as string[]);
for (const section of document.querySelectorAll<HTMLElement>('#panel section[data-key]')) {
  const key = section.dataset.key!;
  const h2 = section.querySelector('h2')!;
  const toggle = el<HTMLButtonElement>('button', { className: 'sec-toggle', type: 'button' }, el('span', { textContent: h2.textContent ?? '' }), el('span', { className: 'chev', textContent: '▾' }));
  h2.replaceChildren(toggle);
  const apply = () => {
    const isClosed = collapsed.has(key);
    section.classList.toggle('collapsed', isClosed);
    toggle.setAttribute('aria-expanded', String(!isClosed));
  };
  toggle.addEventListener('click', () => {
    if (collapsed.has(key)) collapsed.delete(key);
    else collapsed.add(key);
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
    apply();
  });
  apply();
}

// ---------- defaults ----------

const status = $('status');
let statusTimer: number | undefined;
function say(msg: string) {
  status.textContent = msg;
  clearTimeout(statusTimer);
  statusTimer = window.setTimeout(() => (status.textContent = ''), 3000);
}
const resetDefault = $<HTMLButtonElement>('reset-default');
const refreshDefaultButton = () => {
  resetDefault.disabled = !loadPersonalDefault();
  resetDefault.title = resetDefault.disabled
    ? 'Save your default first'
    : 'Go back to the settings you saved as your default';
};
refreshDefaultButton();
$('save-default').addEventListener('click', () => {
  savePersonalDefault(loadSettings());
  refreshDefaultButton();
  say('Saved as your default.');
});
resetDefault.addEventListener('click', () => {
  const d = loadPersonalDefault();
  if (!d) return;
  applyLook(d);
  say('Back to your default.');
});
$('reset').addEventListener('click', () => {
  if (!confirm('Restore the factory settings? Your saved default and presets are kept.')) return;
  applyLook(DEFAULT_SETTINGS);
  say('Factory settings restored.');
});

// ---------- presets: dropdown of saved presets + "save as new" ----------

const presetHost = $('presets');
/** Selected slot index, or 'new' while naming a new preset. */
let selected: number | 'new' | null = null;
let renaming = false;

const sameLook = (a: object, b: object) => {
  const norm = (o: object) => JSON.stringify(Object.entries(o).filter(([k]) => k !== 'pinned' && k !== 'musicGestures').sort());
  return norm(a) === norm(b);
};

function el<T extends HTMLElement = HTMLElement>(tag: string, props: Record<string, unknown> = {}, ...kids: Node[]): T {
  const e = Object.assign(document.createElement(tag), props) as T;
  e.append(...kids);
  return e;
}

/** A name box + Save / Cancel, used for "save as new" and for renaming. */
function nameForm(value: string, placeholder: string, saveLabel: string, onSave: (name: string) => void, onCancel?: () => void) {
  const input = el<HTMLInputElement>('input', { type: 'text', maxLength: 40, spellcheck: false, value, placeholder });
  const save = el<HTMLButtonElement>('button', { className: 'primary', textContent: saveLabel });
  save.addEventListener('click', () => onSave(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') save.click();
    if (e.key === 'Escape') onCancel?.();
  });
  const row = el('div', { className: 'preset-actions' }, input, save);
  if (onCancel) {
    const cancel = el<HTMLButtonElement>('button', { textContent: 'Cancel' });
    cancel.addEventListener('click', onCancel);
    row.append(cancel);
  }
  // Only when the user just opened the form; focusing on page load would pop up a phone keyboard.
  if (onCancel) requestAnimationFrame(() => input.focus());
  return row;
}

function renderPresets() {
  const presets = loadPresets();
  const filled = presets.flatMap((p, i) => (p ? [{ ...p, slot: i }] : []));
  const free = presets.findIndex((p) => !p);
  const current = loadSettings();
  if (selected === 'new' && free < 0) selected = null;
  if (typeof selected === 'number' && !presets[selected]) selected = null;
  if (selected === null && filled.length) selected = filled[0].slot; // default: the first preset

  const saveNew = (name: string) => {
    savePreset(free, name, loadSettings());
    selected = free;
    renaming = false;
    renderPresets();
    say(`Saved "${loadPresets()[free]?.name}".`);
  };

  // No presets yet: just a way to save the first one.
  if (!filled.length) {
    presetHost.replaceChildren(
      el('p', { className: 'note', textContent: 'Save the current look and reactivity as a preset to switch back to it any time (up to 8).' }),
      nameForm('', 'Preset 1', 'Save current as preset', saveNew),
    );
    return;
  }

  const select = el<HTMLSelectElement>('select', { id: 'preset-select', title: 'Your presets' });
  for (const p of filled) {
    select.add(new Option(`${p.name}${sameLook(p.settings, current) ? '  · in use' : ''}`, String(p.slot)));
  }
  const sep = new Option('──────────', '');
  sep.disabled = true;
  select.add(sep);
  const add = new Option(free >= 0 ? '＋ Save as new preset…' : 'All 8 presets used: overwrite or delete one', 'new');
  add.disabled = free < 0;
  select.add(add);
  select.value = String(selected);
  select.addEventListener('change', () => {
    selected = select.value === 'new' ? 'new' : Number(select.value);
    renaming = false;
    renderPresets();
  });

  let actions: HTMLElement;
  if (selected === 'new') {
    const back = filled[0].slot;
    actions = nameForm('', `Preset ${free + 1}`, 'Save', saveNew, () => {
      selected = back;
      renderPresets();
    });
  } else {
    const slot = selected as number;
    const p = presets[slot]!;
    if (renaming) {
      actions = nameForm(p.name, `Preset ${slot + 1}`, 'Save name', (name) => {
        renamePreset(slot, name);
        renaming = false;
        renderPresets();
      }, () => {
        renaming = false;
        renderPresets();
      });
    } else {
      const inUse = sameLook(p.settings, current);
      const load = el<HTMLButtonElement>('button', { className: 'primary', textContent: inUse ? 'In use' : 'Load', disabled: inUse, title: 'Switch the sphere to this preset' });
      const overwrite = el<HTMLButtonElement>('button', { textContent: 'Overwrite', disabled: inUse, title: 'Replace this preset with the current settings' });
      const rename = el<HTMLButtonElement>('button', { textContent: 'Rename' });
      const del = el<HTMLButtonElement>('button', { className: 'danger', textContent: 'Delete' });
      load.addEventListener('click', () => {
        applyLook(p.settings);
        say(`Loaded "${p.name}".`);
      });
      overwrite.addEventListener('click', () => {
        if (!confirm(`Overwrite "${p.name}" with the current settings?`)) return;
        savePreset(slot, p.name, loadSettings());
        renderPresets();
        say(`Updated "${p.name}".`);
      });
      rename.addEventListener('click', () => {
        renaming = true;
        renderPresets();
      });
      del.addEventListener('click', () => {
        if (!confirm(`Delete "${p.name}"?`)) return;
        clearPreset(slot);
        selected = null;
        renderPresets();
        say(`Deleted "${p.name}".`);
      });
      actions = el('div', { className: 'preset-actions' }, load, overwrite, rename, del);
    }
  }
  presetHost.replaceChildren(select, actions);
}
renderPresets();

// Presets/default saved from another settings window.
window.addEventListener('storage', (e) => {
  if (e.key === 'sv.presets') renderPresets();
  if (e.key === 'sv.personalDefault') refreshDefaultButton();
});

function showSettings(s: VisualSettings) {
  for (const [key, { input, value, fmt }] of inputs) {
    if (document.activeElement !== input) input.value = String(s[key]);
    value.textContent = fmt(s[key]);
  }
  const mean = meanReactivity(s);
  if (document.activeElement !== master.input) master.input.value = String(Math.min(MASTER_MAX, mean));
  if (!masterBase) master.value.textContent = pct(mean);
  styleButtons.forEach((b) => b.classList.toggle('on', b.dataset.style === s.style));
  particles.checked = s.particles;
  pinned.checked = s.pinned;
  musicGestures.checked = s.musicGestures;
}

// ---------- preview ----------

const stage = new Stage($('preview'), {
  zoom: 4.1,
  callbacks: {
    onMoveStart: () => stage.beginMove(),
    onMove: (dx, dy) => stage.moveBy(dx, dy),
    onDoubleClick: () => stage.recenter(),
  },
});
const initial = loadSettings();
stage.applySettings(initial);
showSettings(initial);
onSettingsChange((s) => {
  stage.applySettings(s);
  showSettings(s);
  if (selected !== 'new' && !renaming) renderPresets(); // refresh the "in use" markers
});

// Colors follow the album playing in the main window/widget.
const palette = new PaletteTween(normalizePalette(readSharedColors()));
onSharedColorsChange((p) => palette.set(normalizePalette(p)));

// Audio: live system audio in the desktop app; a demo beat by default in the browser.
const capture = new AudioCapture();
const analysis = new AudioAnalysis();
const sourceButtons = [...document.querySelectorAll<HTMLButtonElement>('#source button')];
async function useSource(src: 'demo' | 'live') {
  if (src === 'live') {
    try {
      await capture.start();
    } catch (err) {
      console.warn('Live audio unavailable', err);
      src = 'demo';
    }
  }
  if (src === 'demo') {
    capture.startDemo();
    void capture.resume();
  }
  sourceButtons.forEach((b) => b.classList.toggle('on', b.dataset.src === src));
}
sourceButtons.forEach((b) => b.addEventListener('click', () => void useSource(b.dataset.src as 'demo' | 'live')));
void useSource(window.desktop ? 'live' : 'demo');
// Browsers keep AudioContexts suspended until a click.
window.addEventListener('pointerdown', () => void capture.resume(), { once: true });

// ---------- desktop-only settings ----------

const desktop = window.desktop;
// The phone web app opens settings in the same screen, so it needs a way back.
if (!desktop && !window.opener) $('back').hidden = false;
if (desktop) {
  $('desktop-section').hidden = false;
  const widgetOn = $<HTMLInputElement>('widget-on');
  const locked = $<HTMLInputElement>('locked');
  const screensaver = $<HTMLSelectElement>('screensaver');
  for (const m of [0, 1, 3, 5, 10, 15, 30, 60]) {
    screensaver.add(new Option(m === 0 ? 'Never' : `${m} minute${m > 1 ? 's' : ''} idle`, String(m)));
  }
  const widgetSize = $<HTMLInputElement>('widget-size');
  const widgetSizeValue = $('widget-size-value');
  const show = (s: DesktopAppSettings) => {
    if (document.activeElement !== widgetSize) widgetSize.value = String(s.widgetSize);
    widgetSizeValue.textContent = `${s.widgetSize} px`;
    widgetOn.checked = s.widget;
    locked.checked = s.locked;
    screensaver.value = String(s.screensaverMinutes);
  };
  void desktop.getAppSettings().then(show);
  desktop.onAppSettings(show);
  widgetOn.addEventListener('change', () => desktop.setAppSetting('widget', widgetOn.checked));
  locked.addEventListener('change', () => desktop.setAppSetting('locked', locked.checked));
  widgetSize.addEventListener('input', () => {
    widgetSizeValue.textContent = `${widgetSize.value} px`;
    desktop.setAppSetting('widgetSize', Number(widgetSize.value));
  });
  screensaver.addEventListener('change', () => desktop.setAppSetting('screensaverMinutes', Number(screensaver.value)));
}

// ---------- loop ----------

let last = performance.now();
let time = 0;
function frame(now: number) {
  // rAF timestamps can be earlier than performance.now() taken at startup: never step backwards.
  const dt = Math.min(Math.max((now - last) / 1000, 0), 0.1);
  last = now;
  time += dt;
  const audio = analysis.update(capture.analyser, capture.sampleRate, dt, time);
  palette.update(dt);
  stage.render(audio, dt, time, palette);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

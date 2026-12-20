import { Color, SRGBColorSpace } from 'three';

/** sRGB components, 0..1 */
export type RGB = [number, number, number];

/**
 * Album colors for the sphere. Each color gets a patch on the sphere sized by
 * its weight; neighbouring patches fade into each other.
 *   color  – a colorful cover: its main hues
 *   mono   – one hue: shades of it
 *   silver – black / gray / white cover: silver tones, so it still glows on black
 *   accent – mostly dark with vivid bits (e.g. a prism): silver plus the accents
 */
export interface Palette {
  colors: RGB[];
  weights: number[];
  kind: 'color' | 'mono' | 'silver' | 'accent';
}

const hex = (h: number): RGB => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];

/** Cyan/blue, like the reference images. Used before any track is known. */
export const DEFAULT_PALETTE: Palette = { colors: [hex(0x3fd8ff), hex(0x2f6bff)], weights: [0.5, 0.5], kind: 'color' };

/** Accepts the current format, or the old {primary, secondary} one (still in localStorage). */
export function normalizePalette(p: unknown): Palette {
  const isRgb = (c: unknown): c is RGB => Array.isArray(c) && c.length === 3 && c.every((v) => typeof v === 'number');
  const o = p as Partial<Palette> & { primary?: unknown; secondary?: unknown };
  if (o && Array.isArray(o.colors) && o.colors.length && o.colors.every(isRgb)) {
    const w = Array.isArray(o.weights) && o.weights.length === o.colors.length ? o.weights : o.colors.map(() => 1);
    return { colors: o.colors, weights: w.map((v) => (Number.isFinite(v) && v > 0 ? v : 0.01)), kind: o.kind ?? 'color' };
  }
  if (o && isRgb(o.primary) && isRgb(o.secondary)) return { colors: [o.primary, o.secondary], weights: [0.5, 0.5], kind: 'color' };
  return DEFAULT_PALETTE;
}

// ---------- image loading ----------

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load ${src}`));
    img.src = src;
  });
}

function readPixels(img: HTMLImageElement, size: number): Uint8ClampedArray {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, size, size);
  return ctx.getImageData(0, 0, size, size).data; // throws if the canvas is tainted (no CORS)
}

async function albumPixels(url: string): Promise<Uint8ClampedArray> {
  try {
    return readPixels(await loadImage(url), SAMPLE);
  } catch {
    // CORS fallback through the Vite dev-server proxy (/art -> https://i.scdn.co).
    const u = new URL(url);
    if (u.hostname !== 'i.scdn.co') throw new Error('Album art not readable');
    return readPixels(await loadImage(`/art${u.pathname}`), SAMPLE);
  }
}

// ---------- extraction ----------

const SAMPLE = 64; // px; album art is resampled to SAMPLE x SAMPLE
const DARK_L = 0.22; // OKLab lightness below this counts as black
const NEUTRAL_C = 0.035; // chroma below this counts as gray/white
const BINS = 36; // 10° hue bins
const MAX_HUES = 6;

const SILVER: RGB[] = [hex(0xe4e8ee), hex(0x9aa3b0), hex(0x5b636e)];

const lch = ([L, a, b]: RGB) => ({ L, C: Math.hypot(a, b), h: Math.atan2(b, a) });
const fromLch = (L: number, C: number, h: number): RGB => [L, C * Math.cos(h), C * Math.sin(h)];
const deltaE = (p: RGB, q: RGB) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

/**
 * Make an OKLab color glow-safe on black without changing its hue: lift dark
 * colors, keep a little chroma, and pull chroma in until it fits in sRGB.
 */
function glowSafe(lab: RGB, chromatic: boolean): RGB {
  let { L, C, h } = lch(lab);
  L = Math.min(0.86, Math.max(0.62, L));
  if (chromatic) C = Math.max(C, 0.07);
  for (let i = 0; i < 30 && !inGamut(fromLch(L, C, h)); i++) C *= 0.92;
  return oklabToSrgb(fromLch(L, C, h));
}

/** Silver tones, tinted slightly warm or cool to match a neutral cover. */
function silverSet(tintA: number, tintB: number): RGB[] {
  const t = Math.hypot(tintA, tintB);
  const k = t > 0.012 ? Math.min(1, 0.012 / t) : 1; // at most a faint tint
  return SILVER.map((c) => {
    const [L, a, b] = srgbToOklab(c);
    return oklabToSrgb([L, a + tintA * k, b + tintB * k]);
  });
}

/** Spread weights so every color keeps a visible patch, then normalize. */
function spreadWeights(w: number[], floor: number, total = 1): number[] {
  const sum = w.reduce((a, b) => a + b, 0) || 1;
  const f = w.map((v) => Math.max(v / sum, floor));
  const fs = f.reduce((a, b) => a + b, 0);
  return f.map((v) => (v / fs) * total);
}

/** Pull the sphere colors out of an album cover. */
export async function extractPalette(url: string): Promise<Palette> {
  return paletteFromPixels(await albumPixels(url));
}

/** Exposed for tests: RGBA pixel data -> palette. */
export function paletteFromPixels(data: Uint8ClampedArray): Palette {
  const cnt = new Float64Array(BINS); // pixels per hue bin
  const wgt = new Float64Array(BINS); // chroma-weighted, for finding peaks
  const sumL = new Float64Array(BINS);
  const sumA = new Float64Array(BINS);
  const sumB = new Float64Array(BINS);
  let total = 0;
  let dark = 0;
  let neutral = 0;
  let tintA = 0;
  let tintB = 0;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    total++;
    const lab = srgbToOklab([data[i] / 255, data[i + 1] / 255, data[i + 2] / 255]);
    const { L, C, h } = lch(lab);
    if (L < DARK_L || C < NEUTRAL_C) {
      if (L < DARK_L) dark++;
      else neutral++;
      tintA += lab[1];
      tintB += lab[2];
      continue;
    }
    const bin = Math.floor(((h / (2 * Math.PI) + 1) % 1) * BINS) % BINS;
    cnt[bin]++;
    wgt[bin] += C;
    // Chroma-weighted, so anti-aliased edges (half black) don't drag colors dark.
    sumL[bin] += L * C;
    sumA[bin] += lab[1] * C;
    sumB[bin] += lab[2] * C;
  }
  if (!total) return DEFAULT_PALETTE;
  const grayCount = dark + neutral;
  const tint: [number, number] = grayCount ? [tintA / grayCount, tintB / grayCount] : [0, 0];

  // Smooth the hue histogram (circular) and find its peaks.
  const at = (arr: Float64Array, i: number) => arr[(i + BINS) % BINS];
  const smooth = Array.from({ length: BINS }, (_, i) => at(wgt, i - 1) + 2 * wgt[i] + at(wgt, i + 1));
  const top = Math.max(...smooth);
  const peaks: { lab: RGB; share: number }[] = [];
  for (let i = 0; i < BINS; i++) {
    const v = smooth[i];
    if (v <= 0 || v < smooth[(i + BINS - 1) % BINS] || v <= smooth[(i + 1) % BINS]) continue;
    let n = 0, wsum = 0, L = 0, a = 0, b = 0;
    for (let d = -1; d <= 1; d++) {
      n += at(cnt, i + d);
      wsum += at(wgt, i + d);
      L += at(sumL, i + d);
      a += at(sumA, i + d);
      b += at(sumB, i + d);
    }
    const share = n / total;
    if (!(share >= 0.006 || (v >= 0.12 * top && share >= 0.003)) || wsum <= 0) continue;
    peaks.push({ lab: [L / wsum, a / wsum, b / wsum], share });
  }

  // Glow-safe colors, biggest first, merging near-duplicates.
  peaks.sort((p, q) => q.share - p.share);
  const hues: { lab: RGB; rgb: RGB; share: number }[] = [];
  for (const p of peaks) {
    const rgb = glowSafe(p.lab, true);
    const lab = srgbToOklab(rgb);
    const twin = hues.find((h) => deltaE(h.lab, lab) < 0.1);
    if (twin) twin.share += p.share;
    else if (hues.length < MAX_HUES) hues.push({ lab, rgb, share: p.share });
  }

  const chromaShare = 1 - grayCount / total;
  const grayShare = grayCount / total;

  // Black / gray / white cover: silver.
  if (!hues.length || (grayShare >= 0.85 && hues.every((h) => h.share < 0.01))) {
    return { colors: silverSet(...tint), weights: [0.45, 0.35, 0.2], kind: 'silver' };
  }
  // Mostly dark/neutral with vivid bits: silver base plus a patch per accent.
  if (grayShare >= 0.6 && chromaShare < 0.25) {
    const [bright, steel] = silverSet(...tint);
    const accents = hues.slice(0, 6);
    return {
      colors: [bright, steel, ...accents.map((h) => h.rgb)],
      weights: [0.33, 0.22, ...spreadWeights(accents.map((h) => h.share), 0.12, 0.45)],
      kind: 'accent',
    };
  }
  // One hue: a lighter and a darker shade of it so the sphere still has a fade.
  if (hues.length === 1) {
    const { L, C, h } = lch(hues[0].lab);
    const shade = (dL: number) => glowSafe(fromLch(L + dL, C * 0.85, h), true);
    return { colors: [hues[0].rgb, shade(0.08), shade(-0.08)], weights: [0.5, 0.25, 0.25], kind: 'mono' };
  }
  return { colors: hues.map((h) => h.rgb), weights: spreadWeights(hues.map((h) => h.share), 0.08), kind: 'color' };
}

// ---------- OKLab ----------

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

function srgbToOklab([r, g, b]: RGB): RGB {
  const R = toLinear(r), G = toLinear(g), B = toLinear(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToSrgb([L, a, b]: RGB): RGB {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return [
    clamp(toSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)),
    clamp(toSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)),
    clamp(toSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)),
  ];
}


/** Is an OKLab color inside the sRGB gamut (before clamping)? */
function inGamut([L, a, b]: RGB): boolean {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const ok = (v: number) => v >= -1e-4 && v <= 1 + 1e-4;
  return (
    ok(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s) &&
    ok(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s) &&
    ok(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  );
}

// ---------- tweening ----------

/** Colors the shader can show at once (one patch each). */
export const PALETTE_SLOTS = 8;

/**
 * Where each patch sits on the sphere: the corners of a cube (two interleaved
 * tetrahedra), so the 8 patches are evenly spread.
 */
export const PATCH_ANCHORS: RGB[] = (
  [
    [1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1],
    [-1, -1, -1], [-1, 1, 1], [1, -1, 1], [1, 1, -1],
  ] as RGB[]
).map((v) => v.map((c) => c / Math.sqrt(3)) as RGB);

/**
 * Spread a palette over the patches: each color gets a number of patches in
 * proportion to its weight (at least one), placed so the same color is as far
 * from itself as possible, so every view of the sphere shows several colors.
 * Returns the color index and weight for each slot.
 */
function layoutPatches(weights: number[]): { color: number; weight: number }[] {
  const n = Math.min(weights.length, PALETTE_SLOTS);
  const w = weights.slice(0, n);
  const sum = w.reduce((a, b) => a + b, 0) || 1;
  // Largest-remainder share of the slots, at least one each.
  const counts = new Array(n).fill(1);
  const ideal = w.map((v) => (v / sum) * PALETTE_SLOTS);
  for (let left = PALETTE_SLOTS - n; left > 0; left--) {
    let best = 0;
    for (let c = 1; c < n; c++) if (ideal[c] - counts[c] > ideal[best] - counts[best]) best = c;
    counts[best]++;
  }
  // Place colors greedily, biggest first, each on the free corner farthest from its own color.
  const slotColor = new Array<number>(PALETTE_SLOTS).fill(-1);
  const order = [...counts.keys()].sort((a, b) => w[b] - w[a]);
  const dot = (a: RGB, b: RGB) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (const c of order) {
    for (let k = 0; k < counts[c]; k++) {
      let best = -1;
      let bestScore = Infinity;
      for (let i = 0; i < PALETTE_SLOTS; i++) {
        if (slotColor[i] !== -1) continue;
        // Closest same-colored patch (higher dot = closer); lower is better.
        let near = -2;
        for (let j = 0; j < PALETTE_SLOTS; j++) if (slotColor[j] === c) near = Math.max(near, dot(PATCH_ANCHORS[i], PATCH_ANCHORS[j]));
        if (near < bestScore) {
          bestScore = near;
          best = i;
        }
      }
      slotColor[best] = c;
    }
  }
  return slotColor.map((c) => ({ color: c, weight: w[c] / sum / counts[c] }));
}

/**
 * Smoothly blends the sphere palette toward a target in OKLab space, spread
 * over PALETTE_SLOTS patches (see layoutPatches).
 */
export class PaletteTween {
  readonly colors: Color[] = Array.from({ length: PALETTE_SLOTS }, () => new Color());
  readonly weights = new Float32Array(PALETTE_SLOTS);
  private readonly cur: RGB[] = [];
  private readonly curW = new Float64Array(PALETTE_SLOTS);
  private readonly target: RGB[] = [];
  private readonly targetW = new Float64Array(PALETTE_SLOTS);
  private current: Palette;

  constructor(initial: Palette = DEFAULT_PALETTE, private readonly seconds = 0.45) {
    this.current = initial;
    this.fill(initial);
    for (let i = 0; i < PALETTE_SLOTS; i++) {
      this.cur[i] = [...this.target[i]];
      this.curW[i] = this.targetW[i];
    }
    this.apply();
  }

  /** The palette being blended toward (for sharing / debug display). */
  get palette(): Palette {
    return this.current;
  }

  set(p: Palette): void {
    this.current = p;
    this.fill(p);
    // A slot that was invisible takes its new color right away (no muddy blend).
    for (let i = 0; i < PALETTE_SLOTS; i++) if (this.curW[i] < 0.01) this.cur[i] = [...this.target[i]];
  }

  /** Jump straight to the target (no blend), e.g. for test screenshots. */
  snap(): void {
    for (let i = 0; i < PALETTE_SLOTS; i++) {
      this.cur[i] = [...this.target[i]];
      this.curW[i] = this.targetW[i];
    }
    this.apply();
  }

  private fill(p: Palette) {
    layoutPatches(p.weights).forEach(({ color, weight }, i) => {
      this.target[i] = srgbToOklab(p.colors[color]);
      this.targetW[i] = weight;
    });
  }

  /** The most prominent color as CSS rgba(), for the page background tint. */
  cssPrimary(alpha: number): string {
    let best = 0;
    for (let i = 1; i < PALETTE_SLOTS; i++) if (this.curW[i] > this.curW[best]) best = i;
    const [r, g, b] = oklabToSrgb(this.cur[best]).map((v) => Math.round(v * 255));
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  update(dt: number): void {
    if (!(dt > 0)) return;
    const k = 1 - Math.exp(-dt / this.seconds); // ~1.5 s to settle
    for (let c = 0; c < PALETTE_SLOTS; c++) {
      for (let i = 0; i < 3; i++) this.cur[c][i] += (this.target[c][i] - this.cur[c][i]) * k;
      this.curW[c] += (this.targetW[c] - this.curW[c]) * k;
    }
    this.apply();
  }

  private apply() {
    for (let i = 0; i < PALETTE_SLOTS; i++) {
      this.colors[i].setRGB(...oklabToSrgb(this.cur[i]), SRGBColorSpace);
      this.weights[i] = this.curW[i];
    }
  }
}

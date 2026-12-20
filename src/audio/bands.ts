/** What every visualizer receives each frame. All values are roughly 0..1. */
export interface AudioFrame {
  /** sub, bass, lowMid, mid, highMid, treble */
  bands: Float32Array;
  /** 64 log-spaced bins from ~30 Hz to ~16 kHz */
  spectrum: Float32Array;
  /** 1 on a detected kick, decays to 0 within ~0.3 s */
  beat: number;
  /** overall loudness */
  energy: number;
  /** false when no audio is being captured (idle animation) */
  active: boolean;
}

export const BAND_NAMES = ['sub', 'bass', 'low-mid', 'mid', 'high-mid', 'treble'] as const;
const BAND_RANGES: [number, number][] = [
  [20, 60],
  [60, 250],
  [250, 500],
  [500, 2000],
  [2000, 4000],
  [4000, 16000],
];
export const SPECTRUM_SIZE = 64;
const SPECTRUM_MIN_HZ = 30;
const SPECTRUM_MAX_HZ = 16000;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Turns a raw level into a 0..1 value where steady, loud music sits around
 * 0.35 and only sudden jumps above the recent average (kicks, drops) reach 1.
 * Auto-gains against slowly decaying peaks, then fast-attack / quick-release
 * smoothing (kept short so the visuals don't lag the music).
 */
class Follower {
  private avg = 0;
  private peak = 0.3;
  value = 0;

  constructor(
    private readonly attack = 0.012,
    private readonly release = 0.13,
  ) {}

  push(raw: number, dt: number): number {
    this.avg += (raw - this.avg) * (1 - Math.exp(-dt / 1.5));
    this.peak = Math.max(raw, this.peak * Math.exp(-dt / 8));
    const level = raw / Math.max(this.peak, 0.15); // where we are vs. recent loudest
    const surge = clamp01((raw - this.avg) / Math.max(this.peak - this.avg, 0.06)); // jump above normal
    const n = clamp01(0.4 * level + 0.6 * surge);
    const tau = n > this.value ? this.attack : this.release;
    this.value += (n - this.value) * (1 - Math.exp(-dt / tau));
    return this.value;
  }
}

export class AudioAnalysis {
  private readonly frame: AudioFrame = {
    bands: new Float32Array(BAND_NAMES.length),
    spectrum: new Float32Array(SPECTRUM_SIZE),
    beat: 0,
    energy: 0,
    active: false,
  };
  private readonly bandFollowers = BAND_NAMES.map(() => new Follower());
  private readonly specFollowers = Array.from({ length: SPECTRUM_SIZE }, () => new Follower(0.012, 0.12));
  private readonly energyFollower = new Follower(0.03, 0.25);
  private readonly specRaw = new Float32Array(SPECTRUM_SIZE);

  private data: Uint8Array<ArrayBuffer> | null = null;
  private prev: Float32Array | null = null;
  private binHz = 0;
  private specRanges: [number, number][] = [];
  private bandRanges: [number, number][] = [];
  private kickRange: [number, number] = [0, 0];

  private fluxHistory = new Float32Array(48);
  private fluxIndex = 0;
  private sinceBeat = 1;

  private configure(binCount: number, sampleRate: number) {
    this.data = new Uint8Array(binCount);
    this.prev = new Float32Array(binCount);
    this.binHz = sampleRate / (binCount * 2);
    const bin = (hz: number) => Math.min(binCount - 1, Math.max(1, Math.round(hz / this.binHz)));
    const range = (lo: number, hi: number): [number, number] => {
      const a = bin(lo);
      return [a, Math.max(a + 1, bin(hi))];
    };
    this.bandRanges = BAND_RANGES.map(([lo, hi]) => range(lo, hi));
    this.kickRange = range(35, 150);
    const ratio = SPECTRUM_MAX_HZ / SPECTRUM_MIN_HZ;
    this.specRanges = Array.from({ length: SPECTRUM_SIZE }, (_, i) =>
      range(SPECTRUM_MIN_HZ * ratio ** (i / SPECTRUM_SIZE), SPECTRUM_MIN_HZ * ratio ** ((i + 1) / SPECTRUM_SIZE)),
    );
  }

  private mean(lo: number, hi: number): number {
    const d = this.data!;
    let sum = 0;
    for (let i = lo; i < hi; i++) sum += d[i];
    return sum / ((hi - lo) * 255);
  }

  update(analyser: AnalyserNode | null, sampleRate: number, dt: number, time: number): AudioFrame {
    const f = this.frame;
    if (!(dt > 0)) return f; // filters assume time moves forward
    if (!analyser) return this.idle(dt, time);

    if (!this.data || this.data.length !== analyser.frequencyBinCount) {
      this.configure(analyser.frequencyBinCount, sampleRate);
    }
    analyser.getByteFrequencyData(this.data!);
    f.active = true;

    // Bands
    let energy = 0;
    for (let b = 0; b < this.bandRanges.length; b++) {
      const [lo, hi] = this.bandRanges[b];
      const raw = this.mean(lo, hi);
      f.bands[b] = this.bandFollowers[b].push(raw, dt);
      energy += raw;
    }
    f.energy = this.energyFollower.push(energy / this.bandRanges.length, dt);

    // Log spectrum, then blurred across neighbouring bins so lines that sweep
    // through many latitudes (the spiral) bend smoothly instead of zig-zagging.
    const raw = this.specRaw;
    for (let i = 0; i < SPECTRUM_SIZE; i++) {
      const [lo, hi] = this.specRanges[i];
      raw[i] = this.specFollowers[i].push(this.mean(lo, hi), dt);
    }
    const last = SPECTRUM_SIZE - 1;
    for (let i = 0; i < SPECTRUM_SIZE; i++) {
      const at = (j: number) => raw[j < 0 ? 0 : j > last ? last : j];
      f.spectrum[i] = (at(i - 2) + 2 * at(i - 1) + 3 * at(i) + 2 * at(i + 1) + at(i + 2)) / 9;
    }

    // Kick detection: spectral flux in the low end vs. its recent history.
    const d = this.data!;
    const prev = this.prev!;
    let flux = 0;
    const [klo, khi] = this.kickRange;
    for (let i = klo; i < khi; i++) {
      const v = d[i] / 255;
      flux += Math.max(0, v - prev[i]);
    }
    flux /= khi - klo;
    for (let i = 0; i < d.length; i++) prev[i] = d[i] / 255;

    const h = this.fluxHistory;
    let mean = 0;
    for (let i = 0; i < h.length; i++) mean += h[i];
    mean /= h.length;
    let variance = 0;
    for (let i = 0; i < h.length; i++) variance += (h[i] - mean) ** 2;
    const std = Math.sqrt(variance / h.length);
    h[this.fluxIndex] = flux;
    this.fluxIndex = (this.fluxIndex + 1) % h.length;

    this.sinceBeat += dt;
    f.beat *= Math.exp(-dt / 0.12);
    if (flux > mean + 1.5 * std && flux > 0.02 && this.sinceBeat > 0.24) {
      f.beat = 1;
      this.sinceBeat = 0;
    }
    return f;
  }

  /** Gentle synthetic "breathing" while no audio is captured. */
  private idle(dt: number, time: number): AudioFrame {
    const f = this.frame;
    f.active = false;
    for (let b = 0; b < f.bands.length; b++) {
      // Calmer toward the treble end so the poles don't jitter while idle.
      const amp = 1 - b * 0.15;
      const target = amp * (0.12 + 0.1 * Math.sin(time * (0.5 + b * 0.23) + b * 1.7));
      f.bands[b] += (target - f.bands[b]) * (1 - Math.exp(-dt / 0.3));
    }
    for (let i = 0; i < SPECTRUM_SIZE; i++) {
      const target = 0.08 + 0.06 * Math.sin(time * 0.8 + i * 0.35);
      f.spectrum[i] += (target - f.spectrum[i]) * (1 - Math.exp(-dt / 0.3));
    }
    f.energy += (0.15 - f.energy) * (1 - Math.exp(-dt / 0.5));
    f.beat *= Math.exp(-dt / 0.12);
    return f;
  }
}

function cloneFrame(f: AudioFrame): AudioFrame {
  return { bands: f.bands.slice(), spectrum: f.spectrum.slice(), beat: f.beat, energy: f.energy, active: f.active };
}

/**
 * Optionally holds frames back so the visuals match what you *hear*.
 * System-audio capture taps the sound before it reaches your speakers, so with
 * Bluetooth headphones (often 150–300 ms of latency) the sphere moves early.
 */
export class FrameDelay {
  delayMs = 0;
  private buffer: { t: number; frame: AudioFrame }[] = [];

  push(frame: AudioFrame, now: number): AudioFrame {
    if (this.delayMs <= 0) {
      this.buffer.length = 0;
      return frame;
    }
    this.buffer.push({ t: now, frame: cloneFrame(frame) });
    const target = now - this.delayMs;
    while (this.buffer.length > 1 && this.buffer[1].t <= target) this.buffer.shift();
    return this.buffer[0].frame;
  }
}

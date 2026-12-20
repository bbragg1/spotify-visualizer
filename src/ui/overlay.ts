import { BAND_NAMES, type AudioFrame } from '../audio/bands';
import type { TrackInfo } from '../spotify/nowPlaying';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export type SpotifyState = 'no-client-id' | 'signed-out' | 'signed-in';

export class Overlay {
  onConnect: () => void = () => {};
  onLogout: () => void = () => {};
  onStartAudio: () => void = () => {};
  onOpenSettings: () => void = () => {};

  private readonly hud = $('hud');
  private readonly track = $('track');
  private readonly art = $<HTMLImageElement>('art');
  private readonly title = $('title');
  private readonly artist = $('artist');
  private readonly btnConnect = $<HTMLButtonElement>('btn-connect');
  private readonly btnLogout = $<HTMLButtonElement>('btn-logout');
  private readonly btnAudio = $<HTMLButtonElement>('btn-audio');
  private readonly setup = $('setup');
  private readonly toast = $('toast');
  private readonly meters = $<HTMLCanvasElement>('meters');
  private readonly metersCtx = this.meters.getContext('2d')!;
  private toastTimer: number | undefined;
  private idleTimer: number | undefined;
  private hidden = false;

  constructor() {
    this.btnConnect.addEventListener('click', () => this.onConnect());
    this.btnLogout.addEventListener('click', () => this.onLogout());
    this.btnAudio.addEventListener('click', () => this.onStartAudio());
    $('btn-settings').addEventListener('click', () => this.onOpenSettings());

    // Fade the HUD out when the mouse is idle so the sphere has the stage.
    const wake = () => {
      document.body.classList.remove('idle');
      clearTimeout(this.idleTimer);
      this.idleTimer = window.setTimeout(() => document.body.classList.add('idle'), 3500);
    };
    window.addEventListener('pointermove', wake);
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    wake();
  }

  setSpotifyState(state: SpotifyState): void {
    this.setup.hidden = state !== 'no-client-id';
    this.btnConnect.hidden = state !== 'signed-out';
    this.btnLogout.hidden = state !== 'signed-in';
    if (state !== 'signed-in') {
      this.setTrack(null);
      this.title.textContent = 'Not connected';
      this.artist.textContent =
        state === 'no-client-id' ? 'Add your Spotify Client ID to color the sphere' : 'Connect Spotify to color the sphere';
    }
  }

  setTrack(track: TrackInfo | null): void {
    if (!track) {
      this.track.classList.add('empty');
      this.title.textContent = 'Nothing playing';
      this.artist.textContent = 'Play something on Spotify';
      this.art.removeAttribute('src');
      return;
    }
    this.track.classList.remove('empty');
    this.track.classList.toggle('paused', !track.isPlaying);
    this.title.textContent = track.name;
    this.artist.textContent = track.isPlaying ? track.artists : `${track.artists} · paused`;
    if (track.artUrl) this.art.src = track.artUrl;
  }

  setAudioActive(active: boolean): void {
    this.btnAudio.hidden = active;
    document.body.classList.toggle('audio-off', !active);
  }

  showToast(message: string, ms = 2200): void {
    this.toast.textContent = message;
    this.toast.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toast.classList.remove('show'), ms);
  }

  toggleHidden(): void {
    this.hidden = !this.hidden;
    this.hud.classList.toggle('hidden', this.hidden);
  }

  toggleMeters(): void {
    this.meters.hidden = !this.meters.hidden;
  }

  drawMeters(frame: AudioFrame): void {
    if (this.meters.hidden) return;
    const c = this.metersCtx;
    const w = this.meters.width;
    const h = this.meters.height;
    c.clearRect(0, 0, w, h);
    c.fillStyle = 'rgba(5,8,16,0.75)';
    c.fillRect(0, 0, w, h);

    // Band bars
    const bandW = (w - 20) / BAND_NAMES.length;
    c.font = '10px system-ui, sans-serif';
    c.textAlign = 'center';
    BAND_NAMES.forEach((name, i) => {
      const v = frame.bands[i];
      const x = 10 + i * bandW;
      const barH = v * 70;
      c.fillStyle = `hsl(${190 - i * 25}, 90%, 60%)`;
      c.fillRect(x + 4, 84 - barH, bandW - 8, barH);
      c.fillStyle = '#9ab';
      c.fillText(name, x + bandW / 2, 98);
    });

    // Spectrum
    const specW = (w - 20) / frame.spectrum.length;
    c.fillStyle = 'rgba(120,200,255,0.8)';
    for (let i = 0; i < frame.spectrum.length; i++) {
      const barH = frame.spectrum[i] * 50;
      c.fillRect(10 + i * specW, 160 - barH, Math.max(1, specW - 1), barH);
    }
    c.fillStyle = '#9ab';
    c.textAlign = 'left';
    c.fillText(frame.active ? `energy ${frame.energy.toFixed(2)}` : 'idle (no audio)', 10, 176);

    // Beat dot
    c.beginPath();
    c.arc(w - 18, 170, 6, 0, Math.PI * 2);
    c.fillStyle = `rgba(255,255,255,${0.15 + frame.beat * 0.85})`;
    c.fill();
  }
}

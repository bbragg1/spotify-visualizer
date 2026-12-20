/**
 * Captures what's playing:
 * - desktop app: system audio, directly;
 * - desktop browsers: system audio via screen-share ("Share system audio");
 * - phones/tablets (no screen-share): the microphone, i.e. music playing out loud.
 */
export class AudioCapture {
  analyser: AnalyserNode | null = null;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  onEnded: (() => void) | null = null;

  get active(): boolean {
    return this.analyser !== null;
  }

  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  /** True where system audio can't be captured, so we listen with the microphone. */
  static get usesMicrophone(): boolean {
    if (window.desktop) return false;
    const touchOnly = !matchMedia('(any-pointer: fine)').matches;
    return touchOnly || !navigator.mediaDevices?.getDisplayMedia;
  }

  async start(): Promise<void> {
    if (!navigator.mediaDevices) throw new Error('Audio capture needs a secure (https) page.');
    const stream = window.desktop
      ? await this.acquireDesktop()
      : AudioCapture.usesMicrophone
        ? await this.acquireMicrophone()
        : await this.acquireBrowser();
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('No audio was shared. Choose "Entire screen" and tick "Share system audio".');
    }

    this.stop();
    this.stream = stream;
    this.ctx = new AudioContext();
    const source = this.ctx.createMediaStreamSource(new MediaStream(audioTracks));
    const analyser = this.ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.15; // low: our own followers smooth, this only adds lag
    analyser.minDecibels = -90;
    analyser.maxDecibels = -15;
    source.connect(analyser); // not connected to destination: no echo
    this.analyser = analyser;

    // The user can stop sharing from Chrome's "sharing your screen" bar.
    for (const track of stream.getTracks()) {
      track.addEventListener('ended', () => {
        if (this.stream === stream) {
          this.stop();
          this.onEnded?.();
        }
      });
    }
  }

  /** Phones: listen to the room. Processing off, so music isn't filtered out as "noise". */
  private acquireMicrophone(): Promise<MediaStream> {
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (session) session.type = 'play-and-record';
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  }

  /** Browser: the user picks a screen and ticks "Share system audio". */
  private acquireBrowser(): Promise<MediaStream> {
    // Chrome requires a video track for display capture; keep it tiny and slow.
    const options = {
      video: { frameRate: { ideal: 1, max: 5 }, width: { ideal: 320 }, height: { ideal: 180 } },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: 'include',
      selfBrowserSurface: 'exclude',
      preferCurrentTab: false,
      surfaceSwitching: 'exclude',
    } as DisplayMediaStreamOptions;
    return navigator.mediaDevices.getDisplayMedia(options);
  }

  /**
   * Desktop app: the Electron shell answers getDisplayMedia with system-audio
   * loopback, no picker. Falls back to the legacy desktop-capture constraints.
   */
  private async acquireDesktop(): Promise<MediaStream> {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    } catch {
      const legacy = { mandatory: { chromeMediaSource: 'desktop' } };
      stream = await navigator.mediaDevices.getUserMedia({
        audio: legacy,
        video: { mandatory: { chromeMediaSource: 'desktop', maxWidth: 320, maxHeight: 180, maxFrameRate: 1 } },
      } as unknown as MediaStreamConstraints);
    }
    // Only the audio matters; slow the (required) video track right down.
    for (const v of stream.getVideoTracks()) {
      v.applyConstraints({ frameRate: 1, width: 320 }).catch(() => {});
    }
    return stream;
  }

  /**
   * Silent synthetic groove (kick, bass, hats, pad) fed straight into the
   * analyser. Lets you preview/tune the visualizer without screen sharing.
   * Enabled with ?demo in the URL.
   */
  startDemo(): void {
    this.stop();
    // iPhone: an "ambient" audio session mixes with other apps instead of pausing their music.
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (session) session.type = 'ambient';
    const ctx = new AudioContext();
    this.ctx = ctx;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.15; // low: our own followers smooth, this only adds lag
    analyser.minDecibels = -90;
    analyser.maxDecibels = -15;
    this.analyser = analyser;

    const noise = ctx.createBuffer(1, ctx.sampleRate * 0.2, ctx.sampleRate);
    const ch = noise.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;

    const env = (start: number, peak: number, decay: number) => {
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(peak, start + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, start + decay);
      g.connect(analyser);
      return g;
    };
    const beat = 60 / 118;
    const bassNotes = [41.2, 41.2, 49, 55];
    let step = 0;
    let next = ctx.currentTime + 0.1;

    const schedule = () => {
      while (next < ctx.currentTime + 0.3) {
        const t = next;
        const bar = Math.floor(step / 8);
        if (step % 2 === 0) {
          const kick = ctx.createOscillator();
          kick.frequency.setValueAtTime(140, t);
          kick.frequency.exponentialRampToValueAtTime(42, t + 0.14);
          kick.connect(env(t, 1, 0.35));
          kick.start(t);
          kick.stop(t + 0.4);

          const bass = ctx.createOscillator();
          bass.type = 'sawtooth';
          bass.frequency.value = bassNotes[bar % bassNotes.length] * 2;
          const lp = ctx.createBiquadFilter();
          lp.frequency.value = 400;
          bass.connect(lp).connect(env(t + beat / 2, 0.35, beat * 0.45));
          bass.start(t + beat / 2);
          bass.stop(t + beat);
        }
        const hat = ctx.createBufferSource();
        hat.buffer = noise;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 7000;
        hat.connect(hp).connect(env(t, step % 2 ? 0.5 : 0.2, 0.06));
        hat.start(t);
        if (step % 8 === 0) {
          for (const f of [220, 277.2, 329.6, 440 + (bar % 2) * 54]) {
            const pad = ctx.createOscillator();
            pad.type = 'triangle';
            pad.frequency.value = f;
            pad.connect(env(t, 0.12, beat * 4));
            pad.start(t);
            pad.stop(t + beat * 4);
          }
        }
        next += beat / 2;
        step++;
      }
    };
    schedule();
    this.demoTimer = window.setInterval(schedule, 100);
  }

  private demoTimer: number | undefined;

  resume(): Promise<void> {
    return this.ctx?.resume() ?? Promise.resolve();
  }

  stop(): void {
    clearInterval(this.demoTimer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.analyser = null;
    void this.ctx?.close();
    this.ctx = null;
  }
}

import { getAccessToken, isLoggedIn, refreshToken } from './auth';

export interface TrackInfo {
  id: string;
  name: string;
  artists: string;
  artUrl: string | null; // ~300px image, good for color extraction
  artUrlLarge: string | null;
  isPlaying: boolean;
  progressMs: number;
  durationMs: number;
  /** performance.now() when progressMs was read, to keep the progress ticking. */
  fetchedAt: number;
}

export interface NowPlayingEvents {
  onTrack: (track: TrackInfo | null) => void;
  onSignedOut: () => void;
  onError: (message: string) => void;
}

interface SpotifyImage {
  url: string;
  width: number | null;
  height: number | null;
}

const ENDPOINT = 'https://api.spotify.com/v1/me/player/currently-playing?additional_types=track,episode';
const POLL_MS = 3000;

function pickImages(images: SpotifyImage[] | undefined): { small: string | null; large: string | null } {
  if (!images?.length) return { small: null, large: null };
  // Spotify lists images largest first (640, 300, 64).
  const sorted = [...images].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
  const small = sorted.find((i) => (i.width ?? 0) <= 320 && (i.width ?? 0) >= 200) ?? sorted[sorted.length - 1];
  return { small: small.url, large: sorted[0].url };
}

/** Polls Spotify for the currently playing item and reports changes. */
export class NowPlaying {
  private timer: number | undefined;
  private lastKey = '';
  private running = false;
  /** The latest poll result (progress included), even when nothing changed. */
  latest: TrackInfo | null = null;

  constructor(private readonly events: NowPlayingEvents) {}

  /** Poll right away (after a music gesture changed something). */
  refresh(delayMs = 350): void {
    if (!this.running) return;
    if (this.polling) {
      this.refreshPending = true; // that poll may predate the change: poll again after it
      return;
    }
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.poll(), delayMs);
  }
  private polling = false;
  private refreshPending = false;

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.poll();
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.timer);
  }

  private schedule(ms: number) {
    this.polling = false;
    if (this.refreshPending) {
      this.refreshPending = false;
      ms = Math.min(ms, 350);
    }
    clearTimeout(this.timer);
    if (this.running) this.timer = window.setTimeout(() => void this.poll(), ms);
  }

  private emit(track: TrackInfo | null) {
    this.latest = track;
    const key = track ? `${track.id}|${track.isPlaying}` : 'none';
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.events.onTrack(track);
  }

  private async poll(): Promise<void> {
    this.polling = true;
    if (!isLoggedIn()) {
      this.polling = false;
      this.running = false;
      this.events.onSignedOut();
      return;
    }
    let delay = POLL_MS;
    try {
      const token = await getAccessToken();
      if (!token) {
        this.polling = false;
        this.running = false;
        this.events.onSignedOut();
        return;
      }
      const res = await fetch(ENDPOINT, { headers: { Authorization: `Bearer ${token}` } });

      if (res.status === 204) {
        this.emit(null); // nothing playing
      } else if (res.status === 401) {
        if (!(await refreshToken())) {
          this.polling = false;
          this.running = false;
          this.events.onSignedOut();
          return;
        }
        delay = 0;
      } else if (res.status === 429) {
        delay = (Number(res.headers.get('Retry-After')) || 10) * 1000;
      } else if (res.ok) {
        const data = await res.json();
        const item = data?.item;
        if (!item) {
          this.emit(null);
        } else {
          const isEpisode = item.type === 'episode';
          const images: SpotifyImage[] | undefined = isEpisode
            ? (item.images ?? item.show?.images)
            : item.album?.images;
          const { small, large } = pickImages(images);
          this.emit({
            id: item.id ?? item.uri ?? item.name,
            name: item.name,
            artists: isEpisode
              ? (item.show?.name ?? '')
              : (item.artists ?? []).map((a: { name: string }) => a.name).join(', '),
            artUrl: small,
            artUrlLarge: large,
            isPlaying: Boolean(data.is_playing),
            progressMs: Number(data.progress_ms) || 0,
            durationMs: Number(item.duration_ms) || 0,
            fetchedAt: performance.now(),
          });
        }
      } else if (res.status === 403) {
        this.events.onError(
          'Spotify refused the request (403). Make sure your account is added under User Management in the developer dashboard.',
        );
        delay = 15000;
      } else {
        this.events.onError(`Spotify API error ${res.status}`);
        delay = 8000;
      }
    } catch (err) {
      this.events.onError(`Network error talking to Spotify: ${(err as Error).message}`);
      delay = 8000;
    }
    this.schedule(delay);
  }
}

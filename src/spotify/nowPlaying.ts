import { getAccessToken, isLoggedIn, refreshToken } from './auth';

export interface TrackInfo {
  id: string;
  name: string;
  artists: string;
  artUrl: string | null; // ~300px image, good for color extraction
  artUrlLarge: string | null;
  isPlaying: boolean;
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

  constructor(private readonly events: NowPlayingEvents) {}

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
    if (this.running) this.timer = window.setTimeout(() => void this.poll(), ms);
  }

  private emit(track: TrackInfo | null) {
    const key = track ? `${track.id}|${track.isPlaying}` : 'none';
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.events.onTrack(track);
  }

  private async poll(): Promise<void> {
    if (!isLoggedIn()) {
      this.running = false;
      this.events.onSignedOut();
      return;
    }
    let delay = POLL_MS;
    try {
      const token = await getAccessToken();
      if (!token) {
        this.running = false;
        this.events.onSignedOut();
        return;
      }
      const res = await fetch(ENDPOINT, { headers: { Authorization: `Bearer ${token}` } });

      if (res.status === 204) {
        this.emit(null); // nothing playing
      } else if (res.status === 401) {
        if (!(await refreshToken())) {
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

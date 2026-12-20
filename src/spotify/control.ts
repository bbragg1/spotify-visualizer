// Playback control through the Spotify Web API (music gestures).
// Spotify only allows this for Premium accounts.
// https://developer.spotify.com/documentation/web-api/reference/pause-a-users-playback

import { canControl, getAccessToken, isLoggedIn, refreshToken } from './auth';

export type MusicAction = 'toggle' | 'play' | 'pause' | 'next' | 'previous' | 'restart' | 'volume-up' | 'volume-down';

/** Why an action didn't go through (null = it did). */
export type ControlFailure =
  | 'signed-out' // not connected to Spotify
  | 'scope' // connected before music gestures existed: needs a reconnect
  | 'premium' // Spotify refuses playback control for free accounts
  | 'no-device' // nothing is playing anywhere
  | 'no-volume' // the playing device doesn't allow volume changes (e.g. phones)
  | 'error';

export interface ControlResult {
  failure: ControlFailure | null;
  /** New volume (volume actions only). */
  volume?: number;
  /** Playing after the action (toggle only). */
  playing?: boolean;
}

const API = 'https://api.spotify.com/v1/me/player';
const VOLUME_STEP = 10;

async function call(method: string, path: string, retried = false): Promise<Response | ControlFailure> {
  const token = await getAccessToken();
  if (!token) return 'signed-out';
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, { method, headers: { Authorization: `Bearer ${token}` } });
  } catch {
    return 'error';
  }
  if (res.status === 401 && !retried) {
    if (await refreshToken()) return call(method, path, true);
    return 'signed-out';
  }
  if (res.ok) return res;
  if (res.status === 404) return 'no-device';
  if (res.status === 403) {
    const text = await res.text().catch(() => '');
    if (/premium/i.test(text)) return 'premium';
    if (/scope/i.test(text)) return 'scope';
    return 'error'; // e.g. "Restriction violated" (already paused, can't skip ads…)
  }
  return 'error';
}

/** The current player state, or why there isn't one. */
async function playerState(): Promise<{ is_playing?: boolean; device?: { volume_percent?: number; supports_volume?: boolean } } | ControlFailure> {
  const res = await call('GET', '');
  if (typeof res === 'string') return res;
  if (res.status === 204) return 'no-device';
  return (await res.json().catch(() => null)) ?? 'no-device';
}

async function toggle(): Promise<ControlResult> {
  const state = await playerState();
  if (typeof state === 'string') return { failure: state };
  const playing = !state.is_playing;
  const res = await call('PUT', playing ? '/play' : '/pause');
  return typeof res === 'string' ? { failure: res } : { failure: null, playing };
}

async function changeVolume(delta: number): Promise<ControlResult> {
  const state = await playerState();
  if (typeof state === 'string') return { failure: state };
  const device = state.device;
  if (!device) return { failure: 'no-device' };
  if (device.supports_volume === false || typeof device.volume_percent !== 'number') return { failure: 'no-volume' };
  const volume = Math.min(100, Math.max(0, Math.round((device.volume_percent + delta) / VOLUME_STEP) * VOLUME_STEP));
  const res = await call('PUT', `/volume?volume_percent=${volume}`);
  return typeof res === 'string' ? { failure: res } : { failure: null, volume };
}

/** Run a playback action on whatever device is playing Spotify. */
export async function control(action: MusicAction): Promise<ControlResult> {
  if (!isLoggedIn()) return { failure: 'signed-out' };
  if (!canControl()) return { failure: 'scope' };
  if (action === 'toggle') return toggle();
  if (action === 'volume-up') return changeVolume(VOLUME_STEP);
  if (action === 'volume-down') return changeVolume(-VOLUME_STEP);
  const [method, path] = {
    play: ['PUT', '/play'],
    pause: ['PUT', '/pause'],
    next: ['POST', '/next'],
    previous: ['POST', '/previous'],
    restart: ['PUT', '/seek?position_ms=0'],
  }[action];
  const res = await call(method, path);
  return { failure: typeof res === 'string' ? res : null };
}

/** A short explanation for a failure, for a toast. */
export function failureMessage(f: ControlFailure): string {
  switch (f) {
    case 'signed-out':
      return 'Connect Spotify to control music';
    case 'scope':
      return 'Reconnect Spotify to allow music controls';
    case 'premium':
      return 'Spotify only allows music controls with Premium';
    case 'no-device':
      return 'Start playing something on Spotify first';
    case 'no-volume':
      return "Spotify can't change the volume on this device";
    default:
      return "Couldn't reach Spotify";
  }
}

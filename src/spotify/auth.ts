// Spotify Authorization Code + PKCE flow, entirely client-side (no secret needed).
// https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow

const CLIENT_ID = (import.meta.env.VITE_SPOTIFY_CLIENT_ID ?? '').trim();
// BASE_URL is "/" for the desktop app and local dev, "/spotify-visualizer/" on GitHub Pages.
const BASE = import.meta.env.BASE_URL;
const REDIRECT_URI = `${location.origin}${BASE}callback`;
// user-modify-playback-state: music gestures (play/pause, skip, volume; Premium only).
const CONTROL_SCOPE = 'user-modify-playback-state';
const SCOPES = `user-read-currently-playing user-read-playback-state ${CONTROL_SCOPE}`;

const TOKEN_KEY = 'sv.token';
const VERIFIER_KEY = 'sv.pkce_verifier';
const STATE_KEY = 'sv.pkce_state';

interface StoredToken {
  access_token: string;
  refresh_token: string;
  expires_at: number; // epoch ms
  scope?: string; // what the user granted (missing on tokens from older versions)
}

export function hasClientId(): boolean {
  return CLIENT_ID.length > 0;
}

export function redirectUri(): string {
  return REDIRECT_URI;
}

function randomString(len: number): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function readToken(): StoredToken | null {
  try {
    const raw = localStorage.getItem(TOKEN_KEY);
    return raw ? (JSON.parse(raw) as StoredToken) : null;
  } catch {
    return null;
  }
}

function saveToken(
  json: { access_token: string; refresh_token?: string; expires_in: number; scope?: string },
  prev?: StoredToken | null,
) {
  const token: StoredToken = {
    access_token: json.access_token,
    refresh_token: json.refresh_token ?? prev?.refresh_token ?? '',
    expires_at: Date.now() + json.expires_in * 1000,
    scope: json.scope ?? prev?.scope,
  };
  localStorage.setItem(TOKEN_KEY, JSON.stringify(token));
}

export function isLoggedIn(): boolean {
  return readToken() !== null;
}

/** Whether the login allows controlling playback (older logins need a reconnect). */
export function canControl(): boolean {
  return (readToken()?.scope ?? '').split(' ').includes(CONTROL_SCOPE);
}

export function logout(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export async function login(): Promise<void> {
  if (!hasClientId()) throw new Error('VITE_SPOTIFY_CLIENT_ID is not set');
  const verifier = randomString(64);
  const state = randomString(16);
  localStorage.setItem(VERIFIER_KEY, verifier);
  localStorage.setItem(STATE_KEY, state);
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    scope: SCOPES,
    redirect_uri: REDIRECT_URI,
    code_challenge_method: 'S256',
    code_challenge: await sha256Base64Url(verifier),
    state,
  });
  location.assign(`https://accounts.spotify.com/authorize?${params}`);
}

/**
 * If we're on <base>callback, finish the login. Returns an error message on
 * failure, null otherwise. Leaves the URL at the app's base.
 */
export async function handleCallback(): Promise<string | null> {
  const callbackPaths = [`${BASE}callback`, `${BASE}callback/`, `${BASE}callback.html`];
  if (!callbackPaths.includes(location.pathname)) return null;
  const params = new URLSearchParams(location.search);
  history.replaceState({}, '', BASE);

  const error = params.get('error');
  if (error) return `Spotify login failed: ${error}`;

  const code = params.get('code');
  const verifier = localStorage.getItem(VERIFIER_KEY);
  const expectedState = localStorage.getItem(STATE_KEY);
  localStorage.removeItem(VERIFIER_KEY);
  localStorage.removeItem(STATE_KEY);
  if (!code || !verifier) return 'Spotify login failed: missing code or verifier';
  if (expectedState && params.get('state') !== expectedState) return 'Spotify login failed: state mismatch';

  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      code_verifier: verifier,
    }),
  });
  if (!res.ok) return `Spotify token exchange failed (${res.status})`;
  saveToken(await res.json());
  return null;
}

let refreshing: Promise<boolean> | null = null;

export function refreshToken(): Promise<boolean> {
  // Collapse concurrent refreshes into one request.
  refreshing ??= (async () => {
    const token = readToken();
    if (!token?.refresh_token) return false;
    try {
      const res = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: token.refresh_token,
          client_id: CLIENT_ID,
        }),
      });
      if (!res.ok) {
        // Another window (desktop widget / screensaver) may have refreshed first,
        // invalidating our refresh token. If so, its new token is already stored.
        const now = readToken();
        if (now && now.access_token !== token.access_token && now.expires_at > Date.now() + 60_000) return true;
        if (res.status === 400 || res.status === 401) logout();
        return false;
      }
      saveToken(await res.json(), token);
      return true;
    } catch {
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** A valid access token, refreshing it if it expires within a minute. */
export async function getAccessToken(): Promise<string | null> {
  let token = readToken();
  if (!token) return null;
  if (token.expires_at - 60_000 < Date.now()) {
    if (!(await refreshToken())) return readToken()?.access_token ?? null;
    token = readToken();
  }
  return token?.access_token ?? null;
}

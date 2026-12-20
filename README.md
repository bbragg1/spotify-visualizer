# Sphere Visualizer

A glowing 3D sphere of lines that dances to whatever is playing on your computer and takes its colors from the Spotify album cover. It sits on your desktop as a transparent widget, doubles as a screensaver, and you can grab it, stretch it and fling it around.

Windows 10 / 11.

## Download and install

1. **[Download the installer (SphereVisualizer-Setup.exe)](https://github.com/bbragg1/spotify-visualizer/releases/latest/download/SphereVisualizer-Setup.exe)**
   (or pick a version from the [releases page](https://github.com/bbragg1/spotify-visualizer/releases)).
2. Run it. Windows may show **"Windows protected your PC"** because the installer isn't code-signed. Click **More info → Run anyway**.
3. Follow the installer. It adds a desktop and Start-menu shortcut and starts the app when it finishes.

The app lives in the system tray (the sphere icon by the clock; click **^** if it's hidden). Right-click or left-click it for everything.

## First run: connect Spotify

The first time it starts, the full visualizer window opens.

1. Click **Connect Spotify** and log in. Spotify is only used to read the current song and its album cover (for the colors). You need a Spotify account the app allows, see [Spotify access](#spotify-access).
2. Play some music. The sphere reacts to your computer's sound directly, no setup or permissions needed, so it works with any player, not just Spotify.
3. Close the window whenever you like. The app keeps running in the tray with the desktop widget.

You can reopen the window from the tray: **Open visualizer window**.

## Using it

### The desktop widget

A transparent sphere that floats on top of your other windows. Only the sphere itself is clickable; everything around it clicks through to whatever is behind.

- **Play with it:** grab the sphere and drag. The lines stretch out to your cursor and snap back with a jiggle when you let go. Flick it to send it spinning.
- **Pin in place (on by default):** you can stretch and spin it, but it stays put, scrolling doesn't resize it, and it shows no menu. Press **Ctrl+Alt+P** (works anywhere) or use the tray to unpin it.
- **Move it (when unpinned):** keep pulling past the stretch and the sphere breaks loose and follows your cursor; it stays where you let go. When unpinned, hovering it also shows a small toolbar (move, style, size, click-through, settings, open window, hide).
- **Resize:** use the *Widget size* slider in Settings or tray → *Widget size*, or (when unpinned) scroll over the sphere.
- **Click-through:** makes the widget completely unclickable so you can work underneath it. Turn it on/off with **Ctrl+Alt+L**, the tray, or Settings.
- **Hide / show:** tray → *Show desktop widget*.

### Music controls

The sphere can also control your music. Normal stretching and spinning never does anything, only these deliberate gestures:

| Gesture | What it does |
| --- | --- |
| **Double-tap** (or double-click) the sphere | play / pause |
| **Pull right and hold** | the sphere pulses twice, then skips to the next song |
| **Pull left and hold** | let go after 2 pulses to restart the song; keep holding for a 3rd to go to the previous song |
| **Pull up / down and hold** | volume up / down 10% with every pulse, for as long as you hold |
| **Hold the sphere still** (no pulling) | shows the song, artist and how far in you are |

- **"Pull and hold":** grab the sphere, pull well outside it, then keep still. Pulses tell you it's about to act; let go or move to cancel.
- **Pinned only:** the pull gestures and the song card need *Pin in place* on (the default). Double-tap works either way.
- **Turning them off:** Settings → *Music gestures*.
- **Spotify Premium:** Spotify only lets apps control playback for Premium accounts. On the PC the app falls back to your keyboard's media keys, so it still works with the Spotify app without Premium. Volume then changes the Windows volume.
- **iPhone:** controls need Premium. The volume gesture doesn't work when the music is playing on the iPhone itself, because Spotify doesn't allow it there.
- **First time:** if you connected Spotify before music controls existed, reconnect once (the app will ask) so it's allowed to control playback.

### Settings

Tray → **Settings…** (or `C` in the visualizer window). Everything applies instantly to the widget, the window and the screensaver, with a live preview:

- **Reactivity:** how strongly the sphere reacts to bass, mids, treble, beat kicks and wobble, or all of them at once with *All reactivity*.
- **Look:** glow, opacity, line thickness, spin speed, stretchiness, line style (spiral or rings), number of rings, particles, pin in place, music gestures.
- **Desktop widget:** show/hide, click-through, widget size, screensaver delay.
- **Presets** (top of the window): save the current look and reactivity under a name, up to 8. Pick one from the dropdown to **Load**, **Overwrite**, **Rename** or **Delete** it; the one matching the sphere right now is marked *in use*. Choose **＋ Save as new preset…** in the dropdown to add another.
- **Your default:** **Save as my default** remembers the current settings; **Reset to my default** returns to them any time. **Restore factory settings** goes back to how the app shipped (your default and presets are kept).

Presets and defaults don't change *Pin in place* or *Music gestures*. Double-click any slider to reset just that one. Click a section title (Presets, Reactivity, Look, Desktop widget) to collapse or expand it.

### Screensaver

After 10 idle minutes (change it in Settings or tray → *Screensaver after*) the sphere goes fullscreen. Any mouse movement or key press ends it. Tray → *Start screensaver now* to try it. It only counts mouse and keyboard, so pick a longer delay or *Never* if you watch long videos.

### Start with Windows

Tray → **Start with Windows**.

### Shortcuts

| Keys | What |
| --- | --- |
| **Ctrl+Alt+P** | pin in place / free to move (works anywhere) |
| **Ctrl+Alt+L** | click-through on / off (works anywhere) |
| `C` | settings |
| `S` | switch line style (spiral ↔ rings) |
| `P` | particles on / off |
| `M` | pin in place / free to move |
| `[` / `]` | shift the visuals −/+ 20 ms to line up with what you hear (handy with Bluetooth headphones) |
| `F` | fullscreen |
| `H` | hide the on-screen text |
| `D` | sound meters |

The single-letter keys work in the visualizer window. Double-click empty space there to recenter the sphere.

### How it reads the music

- **Equator → bass:** big, slow swells.
- **Mid-latitudes → mids:** organic bending of the lines.
- **Poles → treble:** fine, fast shimmer.
- **Kicks:** the whole sphere pulses and flares.
- **Colors:** each main color of the album cover gets its own patch of the sphere, sized by how much of the cover it fills. Black, gray or white covers turn silver so the sphere stays visible; mostly dark covers with a splash of color (like *The Dark Side of the Moon*) become silver with patches of the accent colors.

## Updates

When a new version is published, the app tells you on startup (and checks every few hours while running). Click **Install update**: it downloads the new installer and runs it, and your settings and Spotify login are kept. You can also check yourself from the tray: **Check for updates**.

If you'd rather do it by hand, download the installer again from the link at the top and run it over the old version.

## iPhone (and other phones)

There's a web version you can put on your home screen like an app: **<https://bbragg1.github.io/spotify-visualizer/>**

1. Open that link in **Safari**.
2. Tap the **Share** button, then **Add to Home Screen**, then **Add**.
3. Open **Sphere** from your home screen, tap **Connect Spotify** and log in.
4. Tap **Start (microphone)** and allow microphone access.

On a phone the sphere listens through the **microphone**, so it reacts to music playing out loud (speakers, a TV, the phone's own speaker). iPhones don't let any app hear what other apps are playing, so it can't react to music in headphones. Album colors work either way, since those come from Spotify. The screen stays on while it's listening. The ⚙ button opens the same settings as the desktop app, but settings and presets are saved separately on each device.

Spotify still has to let your account in; see [Spotify access](#spotify-access).

## Uninstall

Windows **Settings → Apps → Installed apps → Sphere Visualizer → Uninstall**.

## Troubleshooting

- **The sphere doesn't react to music.** Make sure sound is actually playing through your speakers or headphones (the app listens to your computer's output, not the microphone). Quitting from the tray and starting it again re-connects the audio.
- **"Could not start the local server on port 5174."** Another copy is already running. Check the tray.
- **Spotify login fails or says the user isn't registered.** See [Spotify access](#spotify-access).
- **The widget is in a weird spot.** Tray → *Reset widget position*.
- **Can't click the widget.** Click-through is on: press **Ctrl+Alt+L**.

## Spotify access

The app uses a Spotify developer app in *development mode*, which only lets in accounts that are on its allow list (up to 25). The owner's account always works. To let someone else connect, the owner adds their Spotify email under the app's **User Management** at <https://developer.spotify.com/dashboard>. Without Spotify the sphere still reacts to sound; it just stays in its default blue colors.

---

## For the maintainer

### Building from source

Needs Node.js 22+.

1. Create an app at <https://developer.spotify.com/dashboard> (API: **Web API**) with the redirect URIs `http://127.0.0.1:5174/callback` (installed app), `http://127.0.0.1:5173/callback` (development) and `https://bbragg1.github.io/spotify-visualizer/callback` (web version).
2. Copy `.env.example` to `.env` and set `VITE_SPOTIFY_CLIENT_ID` to the app's Client ID. It gets built into the installer. (Never use or commit the client secret; the app doesn't need it.)
3. `npm install`
4. `npm run desktop:build` → `release/SphereVisualizer-Setup.exe`

Development: `npm run desktop:dev` runs the app against a hot-reloading dev server.

### Publishing an update

With the [GitHub CLI](https://cli.github.com) logged in (`gh auth login`):

```bash
npm run release -- 1.1.0 "What changed in this version"
```

This bumps the version, builds the installer, commits and pushes, publishes a GitHub release with the installer attached, and updates the web version. Every installed copy offers the update on its next start. Version numbers must go up (1.0.0 → 1.0.1 → 1.1.0 …).

### The web version

`npm run deploy-web` builds the web version and publishes it to GitHub Pages (the `gh-pages` branch). `npm run release` does this too. It needs:
- `.env`, as above;
- the redirect URI `https://bbragg1.github.io/spotify-visualizer/callback` on the Spotify app.

### Code map

| Path | What |
| --- | --- |
| `electron/main.cjs` | tray app, widget window, screensaver, shortcuts |
| `electron/updater.cjs` | update check against GitHub releases |
| `src/main.ts` | visualizer page (window / widget / screensaver modes) |
| `src/settings/` | settings window and shared settings store |
| `src/spotify/` | Spotify login (PKCE) and now-playing polling |
| `src/audio/` | system-audio capture, frequency bands, beat detection |
| `src/color/palette.ts` | album cover → colors |
| `src/visualizers/sphere/` | sphere geometry and shaders |
| `src/interaction/spin.ts` | grab, stretch, spin and move |

New visualizations implement the `Visualizer` interface in `src/visualizers/types.ts`.

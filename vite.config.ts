import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Spotify only accepts loopback-IP redirect URIs (not "localhost"), so pin the host.
const server = {
  host: '127.0.0.1',
  port: 5173,
  strictPort: true,
  // Fallback for album art if Spotify's image CDN ever stops sending CORS headers.
  proxy: {
    '/art': {
      target: 'https://i.scdn.co',
      changeOrigin: true,
      rewrite: (p: string) => p.replace(/^\/art/, ''),
    },
  },
};

export default defineConfig({
  // "/" for the desktop app and dev; the GitHub Pages build sets VITE_BASE=/spotify-visualizer/.
  base: process.env.VITE_BASE ?? '/',
  server,
  preview: server,
  build: {
    // Two pages: the visualizer and the settings window.
    rolldownOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        settings: fileURLToPath(new URL('./settings.html', import.meta.url)),
      },
    },
  },
});

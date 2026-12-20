// Generates the app/tray icons (a glowing ringed sphere) as PNGs with no dependencies.
// Usage: node scripts/make-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
function encodePng(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const smooth = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * opaque: draw on solid black with extra padding (home-screen icons, where the
 * OS adds rounded corners and transparency would turn black anyway).
 */
function drawSphere(size, rings, lineWidth, { opaque = false, pad = 1.12 } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = 4; // supersampling
  const tilt = 0.45;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (((px + (sx + 0.5) / ss) / size) * 2 - 1) * pad;
          const y = (((py + (sy + 0.5) / ss) / size) * 2 - 1) * pad;
          const d = Math.hypot(x, y);
          let intensity = 0;
          let lat = 0;
          if (d <= 1) {
            const z = Math.sqrt(1 - d * d);
            lat = -y * Math.cos(tilt) + z * Math.sin(tilt); // tilted latitude
            const band = (Math.asin(Math.max(-1, Math.min(1, lat))) / Math.PI + 0.5) * rings;
            const dist = Math.abs(band - Math.round(band)) / rings; // 0 on a ring
            const facing = 0.45 + 0.55 * z;
            intensity = (1 - smooth(lineWidth * 0.4, lineWidth, dist * Math.PI)) * facing;
          }
          // Rim + soft outer glow.
          intensity = Math.max(intensity, 1 - smooth(0, lineWidth * 1.2, Math.abs(d - 1)));
          if (d > 1) intensity += 0.3 * Math.exp(-(d - 1) * 9);
          intensity = Math.min(1, intensity);
          const t = Math.min(1, Math.max(0, (lat + 1) / 2));
          // Dark navy disc behind the lines so the icon reads on light and dark taskbars.
          const disc = 1 - smooth(0.985, 1.0, d);
          const lr = 47 + (63 - 47) * t, lg = 107 + (216 - 107) * t, lb = 255;
          const alpha = Math.max(disc, intensity);
          // premultiplied: line over disc
          r += lr * intensity + 6 * disc * (1 - intensity);
          g += lg * intensity + 12 * disc * (1 - intensity);
          b += lb * intensity + 28 * disc * (1 - intensity);
          a += alpha;
        }
      }
      const n = ss * ss;
      const i = (py * size + px) * 4;
      const alpha = a / n;
      if (opaque) {
        // Over black: the premultiplied color is the final color.
        rgba[i] = Math.min(255, r / n);
        rgba[i + 1] = Math.min(255, g / n);
        rgba[i + 2] = Math.min(255, b / n);
        rgba[i + 3] = 255;
        continue;
      }
      // Store un-premultiplied color.
      rgba[i] = alpha > 0 ? Math.min(255, r / a) : 0;
      rgba[i + 1] = alpha > 0 ? Math.min(255, g / a) : 0;
      rgba[i + 2] = alpha > 0 ? Math.min(255, b / a) : 0;
      rgba[i + 3] = Math.round(alpha * 255);
    }
  }
  return encodePng(size, size, rgba);
}

const outDir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'electron');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), drawSphere(256, 9, 0.05));
fs.writeFileSync(path.join(outDir, 'tray.png'), drawSphere(32, 4, 0.16));
// Web app (iPhone home screen / PWA).
const webDir = path.join(outDir, '..', 'public', 'icons');
fs.mkdirSync(webDir, { recursive: true });
const web = { opaque: true, pad: 1.45 };
fs.writeFileSync(path.join(webDir, 'apple-touch-icon.png'), drawSphere(180, 9, 0.05, web));
fs.writeFileSync(path.join(webDir, 'icon-192.png'), drawSphere(192, 9, 0.05, web));
fs.writeFileSync(path.join(webDir, 'icon-512.png'), drawSphere(512, 9, 0.04, web));
console.log('wrote electron/icon.png, electron/tray.png and public/icons/*.png');

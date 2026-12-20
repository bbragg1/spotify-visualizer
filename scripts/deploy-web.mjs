// Build the web version (the iPhone home-screen app) and publish it to GitHub
// Pages from the gh-pages branch: https://bbragg1.github.io/spotify-visualizer/
//
//   npm run deploy-web
//
// Needs: .env with VITE_SPOTIFY_CLIENT_ID, and git able to push to GitHub
// (gh auth setup-git). `npm run release` runs this too.

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const fail = (msg) => {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
};
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const repoUrl = pkg.repository.url;
const slug = repoUrl.match(/github\.com\/(.+?)(\.git)?$/)[1];
const base = `/${slug.split('/')[1]}/`;

if (!existsSync('.env') || !/VITE_SPOTIFY_CLIENT_ID=\S+/.test(readFileSync('.env', 'utf8'))) {
  fail('.env with VITE_SPOTIFY_CLIENT_ID is missing; the web app would have no Spotify login.');
}

// 1. Build into a temp folder with the Pages path as the base.
const dir = mkdtempSync(join(tmpdir(), 'sv-web-'));
const dist = join(dir, 'site');
execFileSync(`npx vite build --outDir "${dist}" --emptyOutDir`, {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, VITE_BASE: base },
});
// Spotify sends you back to /callback; Pages serves that from callback.html.
copyFileSync(join(dist, 'index.html'), join(dist, 'callback.html'));
copyFileSync(join(dist, 'index.html'), join(dist, '404.html'));
writeFileSync(join(dist, '.nojekyll'), '');

// 2. Replace the gh-pages branch with the new build.
const git = (args) => execFileSync('git', args, { cwd: dist, stdio: 'inherit' });
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
git(['init', '-q', '-b', 'gh-pages']);
git(['add', '-A']);
git(['commit', '-q', '-m', `Web app from ${commit} (v${pkg.version})`]);
git(['push', '-q', '--force', repoUrl, 'gh-pages']);
rmSync(dir, { recursive: true, force: true });

console.log(`\n✔ Web app deployed. It's live at https://${slug.split('/')[0]}.github.io${base} within a minute or two.\n`);

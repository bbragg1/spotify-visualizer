// Publish a new version: bumps the version, commits + pushes, builds the
// Windows installer and uploads it as a GitHub release, then redeploys the web
// app. Installed copies see the new release on their next start and offer to
// install it.
//
//   npm run release -- 1.1.0 "What changed in this version"
//
// Needs: the GitHub CLI (gh) logged in, and .env with VITE_SPOTIFY_CLIENT_ID
// (it gets baked into the installer).

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const [version, ...noteWords] = process.argv.slice(2);
const notes = noteWords.join(' ').trim();

const fail = (msg) => {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
};
// git and gh are real executables: run them directly so arguments with spaces
// stay intact. Only npm (npm.cmd on Windows) needs a shell.
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });
const out = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
const npm = (args) => execFileSync(`npm ${args.join(' ')}`, { stdio: 'inherit', shell: true });

if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) fail('Usage: npm run release -- <version like 1.1.0> "release notes"');
if (!notes) fail('Add a short note about what changed, e.g. npm run release -- 1.1.0 "Bigger glow slider"');

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const newer = (a, b) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i];
  return false;
};
if (!newer(version, pkg.version)) fail(`${version} must be newer than the current version ${pkg.version}.`);
if (!existsSync('.env') || !/VITE_SPOTIFY_CLIENT_ID=\S+/.test(readFileSync('.env', 'utf8'))) {
  fail('.env with VITE_SPOTIFY_CLIENT_ID is missing; the installer would have no Spotify login.');
}
try {
  out('gh', ['auth', 'status']);
} catch {
  fail('The GitHub CLI is not logged in. Run: gh auth login');
}

// 1. Bump the version (package.json + lockfile).
pkg.version = version;
writeFileSync('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
if (existsSync('package-lock.json')) {
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  lock.version = version;
  if (lock.packages?.['']) lock.packages[''].version = version;
  writeFileSync('package-lock.json', `${JSON.stringify(lock, null, 2)}\n`);
}

// 2. Build the installer first, so a broken build doesn't get committed/tagged.
npm(['run', 'desktop:build']);
const installer = 'release/SphereVisualizer-Setup.exe';
if (!existsSync(installer)) fail(`Build finished but ${installer} wasn't found.`);

// 3. Commit and push.
run('git', ['add', '-A']);
run('git', ['commit', '-m', `Release v${version}`, '-m', notes]);
run('git', ['push']);

// 4. Publish the release with the installer attached.
run('gh', ['release', 'create', `v${version}`, installer, '--title', `Sphere Visualizer ${version}`, '--notes', notes]);

// 5. Update the web version (iPhone app) too.
run('node', ['scripts/deploy-web.mjs']);

console.log(`\n✔ Released v${version}. Installed copies will offer the update on their next start.\n`);

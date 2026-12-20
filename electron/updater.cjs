'use strict';
// Update check: asks GitHub for the latest release of this app's repo (the
// "repository" field in package.json). If it's newer than the running version,
// it pops up a notice with "Install update" (downloads the new installer and
// runs it) and adds an item to the tray menu.

const { app, dialog, shell, net } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { spawn } = require('node:child_process');
const pkg = require('../package.json');

// Must match build.nsis.artifactName in package.json, so the newest installer
// always has the same download name.
const INSTALLER_NAME = 'SphereVisualizer-Setup.exe';
const FIRST_CHECK_MS = 8000;
const RECHECK_MS = 6 * 60 * 60 * 1000; // the tray app can run for days

/** "owner/repo" from package.json's repository field. */
function repoSlug() {
  const r = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  const m = /github\.com[/:]([^/]+\/[^/#?]+?)(?:\.git)?\/?$/.exec(r || '') || /^github:(.+)$/.exec(r || '');
  return m ? m[1] : null;
}

/** Is version a newer than b? ("1.2.0" vs "1.10.0" compares numerically.) */
function isNewer(a, b) {
  const pa = String(a).split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

/** The newer release, once found: { version, url, page, notes }. */
let available = null;
let busy = false;
const listeners = new Set();

function onChange(cb) {
  listeners.add(cb);
}
function notify() {
  for (const cb of listeners) cb();
}

/**
 * Check GitHub for a newer release. interactive = the user asked (tray menu):
 * also say when there's nothing new or the check failed.
 */
async function check(interactive = false) {
  const slug = repoSlug();
  if (!slug) {
    if (interactive) dialog.showMessageBox({ type: 'info', message: 'No update source is set for this build.' });
    return;
  }
  try {
    const res = await net.fetch(`https://api.github.com/repos/${slug}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'SphereVisualizer-updater' },
    });
    if (res.status === 404) throw new Error('No releases published yet.');
    if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
    const rel = await res.json();
    const version = String(rel.tag_name || '').replace(/^v/i, '');
    if (!version || !isNewer(version, app.getVersion())) {
      if (interactive) {
        dialog.showMessageBox({
          type: 'info',
          title: 'Sphere Visualizer',
          message: `You're up to date (version ${app.getVersion()}).`,
        });
      }
      return;
    }
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const asset = assets.find((a) => a.name === INSTALLER_NAME) || assets.find((a) => /\.exe$/i.test(a.name));
    const isNew = available?.version !== version;
    available = {
      version,
      url: asset ? asset.browser_download_url : null,
      page: rel.html_url || `https://github.com/${slug}/releases/latest`,
      notes: String(rel.body || '').trim(),
    };
    notify();
    // Pop up once per new version per run (and whenever the user asks).
    if (isNew || interactive) void prompt();
  } catch (err) {
    if (interactive) dialog.showErrorBox('Sphere Visualizer', `Couldn't check for updates: ${err.message}`);
  }
}

async function prompt() {
  if (!available) return;
  const notes = available.notes.length > 700 ? `${available.notes.slice(0, 700)}…` : available.notes;
  const { response } = await dialog.showMessageBox({
    type: 'info',
    title: 'Update available',
    message: `Sphere Visualizer ${available.version} is available`,
    detail:
      `You have version ${app.getVersion()}.` +
      (notes ? `\n\nWhat's new:\n${notes}` : '') +
      '\n\n"Install update" downloads the new installer and runs it. Sphere Visualizer closes while it installs; your settings are kept.',
    buttons: ['Install update', 'View release page', 'Later'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  if (response === 0) void install();
  else if (response === 1) void shell.openExternal(available.page);
}

/** Download the new installer to the temp folder, run it, and quit. */
async function install() {
  if (!available || busy) return;
  if (!available.url) {
    void shell.openExternal(available.page);
    return;
  }
  busy = true;
  notify();
  const file = path.join(app.getPath('temp'), `SphereVisualizer-Setup-${available.version}.exe`);
  try {
    const res = await net.fetch(available.url);
    if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file));
    spawn(file, [], { detached: true, stdio: 'ignore' }).unref();
    app.quit();
  } catch (err) {
    busy = false;
    notify();
    const { response } = await dialog.showMessageBox({
      type: 'error',
      title: 'Sphere Visualizer',
      message: "Couldn't download the update",
      detail: `${err.message}\n\nYou can download the installer from the release page instead.`,
      buttons: ['Open release page', 'Close'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response === 0) void shell.openExternal(available.page);
  }
}

/** Tray menu entries for updates. */
function menuItems() {
  const items = [];
  if (available) {
    items.push({
      label: busy ? `Downloading update ${available.version}…` : `Update available: ${available.version} (install)`,
      enabled: !busy,
      click: () => void install(),
    });
  }
  items.push({ label: `Check for updates (version ${app.getVersion()})`, click: () => void check(true) });
  return items;
}

/** Start checking: shortly after launch, then every few hours. */
function start() {
  setTimeout(() => void check(false), FIRST_CHECK_MS);
  setInterval(() => void check(false), RECHECK_MS);
}

module.exports = { start, check, menuItems, onChange, isNewer, repoSlug, INSTALLER_NAME };

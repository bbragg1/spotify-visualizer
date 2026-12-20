'use strict';
// Windows media keys, as a fallback for music gestures when Spotify's Web API
// can't do it (no Premium, nothing active, older login). Works with the Spotify
// desktop app and most other players. One hidden PowerShell process is started
// on first use and fed key codes over stdin, so presses are instant.
const { spawn } = require('node:child_process');

const VK = { 'play-pause': 0xb3, next: 0xb0, prev: 0xb1, 'vol-up': 0xaf, 'vol-down': 0xae };
// What each music action presses. The Spotify app restarts the song on one
// "previous" (when it's a few seconds in) and goes back a song on two.
const SEQUENCES = {
  toggle: ['play-pause'],
  next: ['next'],
  restart: ['prev'],
  previous: ['prev', 'prev'],
  'volume-up': Array(5).fill('vol-up'), // Windows steps 2 % per press
  'volume-down': Array(5).fill('vol-down'),
};

const SCRIPT = `
Add-Type -Name K -Namespace SV -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte b, byte s, uint f, UIntPtr e);'
while ($null -ne ($line = [Console]::In.ReadLine())) {
  foreach ($code in $line.Split(' ')) {
    if ($code -eq 'wait') { Start-Sleep -Milliseconds 120; continue }
    $vk = [byte][int]$code
    [SV.K]::keybd_event($vk, 0, 1, [UIntPtr]::Zero)
    [SV.K]::keybd_event($vk, 0, 3, [UIntPtr]::Zero)
  }
}
`;

let proc = null;

function helper() {
  if (proc && proc.exitCode === null && !proc.killed) return proc;
  const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64');
  proc = spawn('powershell.exe', ['-NoProfile', '-NoLogo', '-NonInteractive', '-EncodedCommand', encoded], {
    windowsHide: true,
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  proc.on('error', () => (proc = null));
  proc.on('exit', () => (proc = null));
  return proc;
}

/** Press the media key(s) for a music action. Returns false if unknown or not on Windows. */
function press(action) {
  const keys = SEQUENCES[action];
  if (!keys || process.platform !== 'win32') return false;
  // Space between keys; a short pause between the two "previous" presses.
  const line = keys.map((k) => VK[k]).join(action === 'previous' ? ' wait ' : ' ');
  try {
    helper().stdin.write(`${line}\n`);
    return true;
  } catch {
    return false;
  }
}

function dispose() {
  if (proc) {
    try {
      proc.stdin.end();
      proc.kill();
    } catch {}
    proc = null;
  }
}

module.exports = { press, dispose };

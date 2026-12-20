'use strict';
// Small, explicit bridge between the page and the desktop shell.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  isDesktop: true,
  setIgnoreMouse: (ignore) => ipcRenderer.send('widget:set-ignore', Boolean(ignore)),
  resizeWidget: (delta) => ipcRenderer.send('widget:resize', Number(delta)),
  hideWidget: () => ipcRenderer.send('widget:hide'),
  exitScreensaver: () => ipcRenderer.send('screensaver:exit'),
  openWindow: () => ipcRenderer.send('app:open-window'),
  onLocked: (cb) => ipcRenderer.on('widget:locked', (_e, locked) => cb(Boolean(locked))),
  moveWidgetStart: () => ipcRenderer.send('widget:move-start'),
  moveWidgetBy: (dx, dy) => ipcRenderer.send('widget:move-by', Number(dx), Number(dy)),
  moveWidgetEnd: () => ipcRenderer.send('widget:move-end'),
  setLocked: (locked) => ipcRenderer.send('widget:set-locked', Boolean(locked)),
  openSettings: () => ipcRenderer.send('app:open-settings'),
  getAppSettings: () => ipcRenderer.invoke('app:get-settings'),
  setAppSetting: (key, value) => ipcRenderer.send('app:set-setting', String(key), value),
  onAppSettings: (cb) => ipcRenderer.on('app:settings', (_e, s) => cb(s)),
  reportPinned: (pinned) => ipcRenderer.send('app:pinned', Boolean(pinned)),
  onTogglePin: (cb) => ipcRenderer.on('app:toggle-pin', () => cb()),
  mediaKey: (action) => ipcRenderer.invoke('media:key', String(action)),
});

'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopComputer', Object.freeze({
  getStatus: () => ipcRenderer.invoke('computer:status'),
  act: (action) => ipcRenderer.invoke('computer:act', action),
  getOpenAtLogin: () => ipcRenderer.invoke('computer:get-open-at-login'),
  setOpenAtLogin: (value) => ipcRenderer.invoke('computer:set-open-at-login', Boolean(value)),
  getUnconfinedR: () => ipcRenderer.invoke('computer:get-unconfined-r'),
  setUnconfinedR: (value) => ipcRenderer.invoke('computer:set-unconfined-r', Boolean(value)),
  onStatus: (listener) => {
    const handler = (_event, status) => listener(status);
    ipcRenderer.on('computer:status', handler);
    return () => ipcRenderer.removeListener('computer:status', handler);
  },
}));

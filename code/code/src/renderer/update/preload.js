'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('updatePrompt', {
  accept: () => ipcRenderer.send('dex:updater-dialog-action', 'accept'),
  dismiss: () => ipcRenderer.send('dex:updater-dialog-action', 'dismiss'),
  onState: callback => ipcRenderer.on('dex:updater-dialog-state', (_event, state) => callback(state)),
});

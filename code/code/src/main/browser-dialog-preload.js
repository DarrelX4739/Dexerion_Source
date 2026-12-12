'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('browserDialog', {
  receive: callback => ipcRenderer.once('dex:browser-dialog-data', (_event, data) => callback(data)),
  choose: index => ipcRenderer.send('dex:browser-dialog-action', index),
});

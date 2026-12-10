'use strict';
// The options surface can't invoke any browser/AI IPC directly.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('dexOptions', {
  onZoom: callback => {
    if (typeof callback !== 'function') return;
    ipcRenderer.on('dex:options-ui-zoom', (_event, level) => {
      if (Number.isInteger(level) && level >= 0 && level <= 10) callback(level);
    });
  },
  choose: action => ipcRenderer.send('dex:options-menu-choice', action),
});

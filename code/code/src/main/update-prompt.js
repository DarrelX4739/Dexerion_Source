'use strict';
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// Created only after the signature, platform and newer build are verified.
// The isolated local document cannot open a link, access the network or name
// an install target. Even Dexerion web pages cannot send consent to this host.
async function openUpdatePrompt(parent) {
  const { BrowserWindow, ipcMain } = require('electron');
  const dir = path.resolve(__dirname, '../renderer/update'), file = path.join(dir, 'index.html');
  const target = pathToFileURL(file).href;
  const win = new BrowserWindow({ parent, modal: true, show: false, width: 460, height: 320, useContentSize: true,
    resizable: false, maximizable: false, fullscreenable: false, frame: false, backgroundColor: '#101010',
    title: 'Dexerion Update', webPreferences: { preload: path.join(dir, 'preload.js'), partition:'dexerion-updater-ui',
      devTools: false, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } });
  win.removeMenu();
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({action:'deny'}));
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.on('will-attach-webview', e => e.preventDefault());
  wc.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  wc.session.setPermissionCheckHandler(() => false);
  const controller = new AbortController();
  let decide, accepted = false, last = -1;
  const consent = new Promise(resolve => { decide = resolve; });
  const send = state => { if (!win.isDestroyed()) wc.send('dex:updater-dialog-state', state); };
  const close = () => { if (!win.isDestroyed()) win.destroy(); };
  const respond = (e, action) => {
    if (e.sender !== wc || !e.senderFrame || e.senderFrame !== wc.mainFrame || e.senderFrame.url !== target) return;
    if (action === 'dismiss') close();
    else if (action === 'accept' && !accepted) {
      accepted = true; send({phase:'download',percent:0}); decide(true);
    }
  };
  ipcMain.on('dex:updater-dialog-action', respond);
  win.once('closed', () => { ipcMain.removeListener('dex:updater-dialog-action', respond); controller.abort(); decide(false); });
  wc.once('render-process-gone', close);
  try { await win.loadFile(file); if (!win.isDestroyed()) win.show(); } catch (error) { close(); throw error; }
  return { consent, signal:controller.signal, close, error:() => send({phase:'error'}),
    progress: fraction => { const percent=Math.floor(fraction*100);
      if (percent!==last && percent>=0 && percent<=100) {last=percent;send({phase:'download',percent});} } };
}
module.exports = { openUpdatePrompt };

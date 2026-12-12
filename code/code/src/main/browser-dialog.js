'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const uiZoom = require('./ui-zoom');

const file = path.join(__dirname, '../renderer/dialog.html');
const target = pathToFileURL(file).href;
const active = new WeakSet();
const DATA = 'dex:browser-dialog-data';
const ACTION = 'dex:browser-dialog-action';

async function showBrowserDialog(parent, options, appearance = {}) {
  const { BrowserWindow, ipcMain, screen } = require('electron');
  const buttons = options.buttons ?? ['OK'];
  const cancelId = options.cancelId ?? 0;
  const defaultId = options.defaultId ?? cancelId;
  const canceled = { response: cancelId };
  if (parent && (parent.isDestroyed() || parent.isMinimized() || !parent.isVisible() || active.has(parent))) return canceled;
  const area = (parent ? screen.getDisplayMatching(parent.getBounds()) : screen.getPrimaryDisplay()).workAreaSize;
  const { theme, accent, fontSize } = appearance;
  const zoomLevel = options.useElementSizing ? uiZoom.fromSettings(appearance) : undefined;
  const scale = zoomLevel === undefined ? 1 : uiZoom.scale(zoomLevel);
  const win = new BrowserWindow({
    ...(parent ? { parent, modal: true } : {}),
    width: Math.min(Math.round(470 * scale), area.width),
    height: Math.min(Math.round((options.detail ? 300 : 195) * scale), area.height),
    show: false, frame: false, resizable: false, maximizable: false, minimizable: false,
    fullscreenable: false, skipTaskbar: Boolean(parent),
    backgroundColor: theme === 'light' ? '#ffffff' : '#151515',
    title: options.title || 'Dexerion',
    webPreferences: {
      preload: path.join(__dirname, 'browser-dialog-preload.js'), partition: 'dexerion-dialog-ui',
      sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false,
    },
  });
  if (parent) active.add(parent);
  const wc = win.webContents;
  win.removeMenu();
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', event => event.preventDefault());
  wc.on('will-attach-webview', event => event.preventDefault());
  wc.session.setPermissionCheckHandler(() => false);
  wc.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

  return new Promise(resolve => {
    let response = cancelId;
    const close = () => { if (!win.isDestroyed()) win.destroy(); };
    const action = (event, index) => {
      const frame = event.senderFrame;
      if (event.sender !== wc || !frame || frame !== wc.mainFrame || frame.url !== target) return;
      if (!Number.isInteger(index) || index < 0 || index >= buttons.length) return;
      response = index;
      close();
    };
    ipcMain.on(ACTION, action);
    win.once('closed', () => {
      parent?.removeListener('closed', close);
      if (parent) active.delete(parent);
      ipcMain.removeListener(ACTION, action);
      resolve({ response });
    });
    parent?.once('closed', close);
    wc.once('render-process-gone', close);
    win.loadFile(file).then(() => {
      if (win.isDestroyed()) return;
      if (parent && (parent.isDestroyed() || parent.isMinimized() || !parent.isVisible())) { close(); return; }
      wc.send(DATA, {
        title: options.title || 'Dexerion', message: options.message, detail: options.detail,
        type: options.type, buttons, cancelId, defaultId, theme, accent, fontSize, uiZoom: zoomLevel,
      });
      win.show();
    }).catch(close);
  });
}

module.exports = { showBrowserDialog };

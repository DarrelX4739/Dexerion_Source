'use strict';

// Explicit executablePath bypasses Playwright's Electron loader. Preserve
// the app's own Chromium options but use Playwright's readiness handshake:
// the test driver attaches before the app creates or restores any windows.
const { app } = require('electron');
const nativeReady = app.whenReady();
const emit = app.emit.bind(app);
const isReady = app.isReady.bind(app);
const whenReady = app.whenReady.bind(app);
let readyArgs = [];
let release;
const gate = new Promise(resolve => { release = resolve; });

app.whenReady = () => gate;
app.isReady = () => false;
app.emit = (event, ...args) => {
  if (event !== 'ready') return emit(event, ...args);
  readyArgs = args;
  return app.listenerCount('ready') > 0;
};

globalThis.__playwright_run = async () => {
  const event = await nativeReady;
  app.emit = emit;
  app.isReady = isReady;
  app.whenReady = whenReady;
  release(event);
  emit('ready', ...readyArgs);
};

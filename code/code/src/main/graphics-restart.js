'use strict';

const path = require('node:path');
const QUIT_TIMEOUT_MS = 90000;

// Both startup and Settings can request a check while windows are closing.
// Keep one owner per app and ignore callbacks from a retired request.
const pending = new WeakMap();
const graphicsRestartPending = app => pending.has(app);

// Relaunch the installed executable (not a transient AppImage mount). Keep
// only the app entry in development, and the explicit current profile in all
// builds. Do not replay old external links or devtools/debugging flags.
function restartOptions({ packaged, profileDir, devEntry, appImage, platform }) {
  const args = [];
  if (!packaged && typeof devEntry === 'string' && devEntry) args.push(devEntry);
  if (typeof profileDir === 'string' && path.isAbsolute(profileDir))
    args.push('--user-data-dir=' + profileDir);
  if (platform === 'linux' && path.isAbsolute(appImage || '') && path.basename(appImage) === 'Dexerion.AppImage')
    return { args, execPath: appImage };
  return { args };
}

// Electron can cancel quit for an unsaved form/child window. Arm once for
// this exact attempt. Schedule relaunch only at will-quit, after normal window
// close and persistence, and never carry a cancelled request into a later quit.
function createGraphicsRestart(app, {
  options, allowed = () => true, prepare = () => true, onFailure = () => {},
  schedule = setTimeout, clear = clearTimeout,
}) {
  return function request() {
    if (graphicsRestartPending(app) || !allowed()) return false;
    const attempt = {};
    pending.set(app, attempt);
    // Own the restart before preparing the live session, but do not begin
    // shutdown until the preparation has confirmed it can be restored.
    try {
      if (!prepare()) { pending.delete(app); return false; }
    } catch { pending.delete(app); return false; }
    let began = false, timer;
    const disarm = () => {
      if (pending.get(app) !== attempt) return false;
      pending.delete(app);
      clear(timer);
      app.off('before-quit', before);
      app.off('will-quit', finish);
      return true;
    };
    const before = event => {
      if (began || event?.defaultPrevented) disarm();
      else began = true;
    };
    const finish = event => {
      if (!disarm() || !began || event?.defaultPrevented || !allowed()) return;
      try { app.relaunch(options()); }
      catch {
        event?.preventDefault?.();
        onFailure();
      }
    };
    app.on('before-quit', before);
    app.on('will-quit', finish);
    timer = schedule(disarm, QUIT_TIMEOUT_MS);
    timer?.unref?.();
    try { app.quit(); }
    catch { disarm(); return false; }
    return true;
  };
}

module.exports = { restartOptions, createGraphicsRestart, graphicsRestartPending };

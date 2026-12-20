'use strict';
const { graphicsRestartPending } = require('./graphics-restart');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { checkRelease, downloadInstaller, readBuildInfo } = require('./update-feed');

function nativeLaunch(app, platform, prepared) {
  const env = { ...process.env };
  for (const key of ['APPIMAGE', 'APPDIR', 'APPIMAGE_EXTRACT_AND_RUN', 'ELECTRON_RUN_AS_NODE',
    'ELECTRON_NO_ASAR', 'NODE_OPTIONS', 'NODE_PATH', 'CHROME_DEVEL_SANDBOX', 'LD_LIBRARY_PATH']) delete env[key];
  let installPath = app.getPath('exe');
  if (platform === 'linux-x64') {
    installPath = process.env.APPIMAGE || '';
    if (typeof installPath !== 'string' || !path.isAbsolute(installPath) || path.basename(installPath) !== 'Dexerion.AppImage') {
      throw Error('Open the installed Dexerion application to update it.');
    }
  }
  const args = ['--update', String(process.pid), installPath];
  return new Promise((resolve, reject) => {
    const child = spawn(prepared.file, args, { detached: true, stdio: 'ignore', env, cwd: prepared.dir });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

async function prepareCache(app) {
  const dir = path.join(app.getPath('userData'), 'updater-cache');
  await fs.mkdir(dir, { mode: 0o700, recursive: true });
  const st = await fs.lstat(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw Error('Unsafe update cache.');
  // Remove only completed staging directories belonging to this private cache.
  // The Windows wizard may still be running just after the browser relaunches.
  // Stale cleanup must not prevent a fresh download (e.g. Windows still
  // holds an old wizard open, or a directory vanished during enumeration).
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^dexerion-update-[A-Za-z0-9]{6}$/.test(entry.name)) continue;
    const target = path.join(dir, entry.name);
    const stat = await fs.lstat(target).catch(() => null);
    if (stat?.isDirectory() && Date.now() - stat.mtimeMs > 86400000) await fs.rm(target, { recursive: true, force: true }).catch(() => {});
  }
  return dir;
}

function createUpdater({ app, profile, info, platform = process.platform + '-' + process.arch, showRecovery, now = Date.now,
  openPrompt = require('./update-prompt').openUpdatePrompt, check = checkRelease, download = downloadInstaller, launch = nativeLaunch }) {
  const appImage = platform === 'linux-x64' && process.env.APPIMAGE || '';
  const enrolledImage = path.isAbsolute(appImage) && path.basename(appImage) === 'Dexerion.AppImage';
  const installed = platform === 'win32-x64' || enrolledImage;
  const stamped = app.isPackaged && installed ? readBuildInfo(info) : null;
  // The stamped release must identify the same version as the installed
  // package. Legacy stamps deliberately keep the original build-only check.
  const local = stamped?.version && app.getVersion?.() !== stamped.version ? null : stamped;
  let busy = false;
  let restart, nextRestart = 0;
  const restartStatus = () => restart ? { restart: { ...restart } } : {};
  const status = () => ({ supported: Boolean(local), build: local?.build ?? null, busy, ...restartStatus(),
    ...(local?.version ? { version: local.version } : {}) });

  // Launch only once Electron has agreed to close all windows (including
  // beforeunload prompts). Hold graceful exit until the OS accepts the
  // verified updater process; the native wizard waits for this PID to exit.
  async function handoff(prepared, expiresAt) {
    const attempt = restart = { id: ++nextRestart, state: 'pending' };
    let timeout, requested = false, launching = false;
    const cleanup = () => fs.rm(prepared.dir, { recursive: true, force: true }).catch(() => {});
    const disarm = () => {
      app.removeListener('before-quit', onBeforeQuit);
      app.removeListener('will-quit', onQuit);
      clearTimeout(timeout);
    };
    const cancel = () => {
      disarm();
      void cleanup().finally(() => {
        busy = false;
        attempt.state = 'canceled';
      });
    };
    const onBeforeQuit = () => {
      // A new before-quit means Electron abandoned the earlier attempt.
      // Consent for that attempted restart must not carry over to this quit.
      if (requested) cancel();
      else requested = true;
    };
    const onQuit = async event => {
      event.preventDefault();
      if (launching) return;
      launching = true;
      restart = undefined;
      // The consented quit reached will-quit; a new quit no longer means the
      // original was vetoed. Keep holding quit while spawn/recovery is pending.
      app.removeListener('before-quit', onBeforeQuit);
      clearTimeout(timeout);
      let failed = false;
      try {
        // Window close prompts can outlast the signed manifest.
        if (!(now() < expiresAt)) throw Error('The signed update expired before launch.');
        await launch(app, platform, prepared);
      } catch (error) {
        failed = true;
        await cleanup();
        try {
          await showRecovery?.(null, { type: 'error', title: 'Dexerion Update', message: 'The updater could not open.',
            detail: 'Your existing installation has not been changed.' });
        } catch (dialogError) {
          console.warn('[dexerion] could not show update recovery:', dialogError?.message);
        }
        // The windows have already closed. Start the unchanged app again.
        try {
          if (enrolledImage) {
            // Electron's default argv points at dexerion-bin inside the
            // AppImage's temporary mount/extraction, not the installed file.
            app.relaunch({ execPath: appImage, args: process.argv.slice(1) });
          } else {
            app.relaunch();
          }
        } catch (relaunchError) {
          console.warn('[dexerion] could not restart after update recovery:', relaunchError?.message);
        }
      } finally {
        // Electron clears its quitting flag only after the canceled will-quit
        // dispatch returns. A fast launch can resolve inside that dispatch.
        setImmediate(() => {
          disarm();
          if (failed) busy = false;
          app.quit();
        });
      }
    };
    app.on('before-quit', onBeforeQuit);
    app.on('will-quit', onQuit);
    timeout = setTimeout(cancel, 90000);
    timeout.unref?.();
    try {
      app.quit();
    } catch {
      // Once will-quit has taken ownership, only it may clean up the payload.
      if (!launching) {
        disarm();
        restart = undefined;
        await cleanup();
        return false;
      }
    }
    return true;
  }

  async function checkAndOffer(win, manual = false) {
    if (!local) return { state: 'unsupported' };
    if (busy) return { state: 'busy', ...restartStatus() };
    if (!manual && (profile.data.settings.autoUpdate === false || !win || win.isDestroyed())) return { state: 'disabled' };
    if (graphicsRestartPending(app)) return { state: 'graphics-restart' };
    busy = true;
    restart = undefined;
    let hold = false, prompt;
    try {
      const update = await check(local, platform);
      if (!update) return { state: 'current' };
      if (!manual && profile.data.settings.autoUpdate === false) return { state: 'disabled' };
      if (!win || win.isDestroyed()) return { state: 'dismissed' };
      prompt = await openPrompt(win);
      if (!await prompt.consent || prompt.signal.aborted) return { state: 'dismissed' };
      const prepared = await download(update, await prepareCache(app), undefined,
        { signal: prompt.signal, onProgress: prompt.progress });
      if (prompt.signal.aborted || !(now() < update.expiresAt)) {
        await fs.rm(prepared.dir, { recursive:true, force:true }).catch(() => {});
        if (!prompt.signal.aborted) throw Error('The signed update expired before restart.');
        return { state:'dismissed' };
      }
      prompt.close();
      // The prompt has already closed. A failed quit is not a user dismissal.
      if (!await handoff(prepared, update.expiresAt)) return { state: 'error' };
      hold = true;
      return { state: 'restarting', ...restartStatus() };
    } catch (error) {
      if (prompt?.signal.aborted) return { state: 'dismissed' };
      if (!manual) console.warn('[dexerion] update check or download:', error.message);
      // A failed download stays in the branded window for explicit dismissal.
      if (prompt && !prompt.signal.aborted) {
        try {
          prompt.error();
          if (!prompt.signal.aborted) {
            prompt.signal.addEventListener('abort', () => { busy = false; }, { once: true });
            hold = true;
          }
        } catch {
          // The renderer may have exited while the download was failing.
          prompt.close();
        }
      }
      return { state: 'error' };
    } finally {
      if (!hold) busy = false;
    }
  }

  return { status, checkAndOffer };
}

module.exports = { createUpdater };

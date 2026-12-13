'use strict';
// Launches the real Dexerion app for e2e tests.
//
// Every run gets a throwaway --user-data-dir (never the real profile) and the
// DEX_AI_TEST flag, which is the only way the NIM base can be redirected to
// the local mock. The shell window is returned first because it owns the
// trusted bridge the tests use to seed keys and open the sidebar.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron: electron } = require('@playwright/test');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A held CDP connection must not turn a shutdown regression into a five-minute
// fixture hang. Force only the disposable subprocess to stop after reporting
// failure. A timed-out close is never accepted as a successful restart.
async function closeFixtureApp(app, label, timeout=12000) {
  const child=app.process();
  let timer;
  try {
    await Promise.race([
      app.close(),
      new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new Error(label+': graceful Electron shutdown exceeded '+timeout+' ms')),timeout);
      }),
    ]);
  } catch(err) {
    if(child?.exitCode===null&&child?.signalCode===null)child.kill('SIGKILL');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// Tests opt in to a disposable real OS keyring. Setting an explicit
// executablePath avoids Playwright's default loader and its basic-store flag.
function keyringArgs() {
  return process.platform === 'linux' && process.env.DEX_TEST_OS_KEYRING === '1'
    ? ['--password-store=gnome-libsecret'] : [];
}

// Electron can expose the first visual tab or a welcome view before the
// shell's Page has finished navigating. Find the actual app chrome; waiting
// on whichever Page arrived first can never succeed in that case.
async function waitForShell(app, timeout) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const win = app.windows().find(page => {
      try {
        const u = new URL(page.url());
        return u.protocol === 'file:' && u.pathname.endsWith('/renderer/shell.html');
      } catch { return false; }
    });
    if (win) {
      await win.waitForLoadState('domcontentloaded', {timeout: Math.max(1,until-Date.now())});
      return win;
    }
    await sleep(50);
  }
  throw new Error('Dexerion shell did not load; pages: '+app.windows().map(page=>{
    try { const u=new URL(page.url()); return u.protocol==='file:'?path.basename(u.pathname):u.protocol; }
    catch { return 'unavailable'; }
  }).join(', '));
}

async function launchOnce(options, existingProfile) {
  const buildDir = path.join(__dirname, '..');
  const profile = existingProfile || options.profile || fs.mkdtempSync(path.join(os.tmpdir(), 'dexerion-e2e-'));
  const buildModules = path.join(buildDir, 'node_modules');
  const env = {
    ...process.env,
    // Source lives in ../code while dependencies live in build/node_modules.
    // Keep that search path here so the clean distributable needs no junction.
    NODE_PATH: process.env.NODE_PATH
      ? buildModules + path.delimiter + process.env.NODE_PATH
      : buildModules,
    DEX_AI_TEST: '1',
    ...(options.aiBase ? { DEX_AI_BASE: options.aiBase } : {}),
    ...(options.env || {}),
  };
  let app = null;
  try {
    // Generous: this is Chromium's cold start plus Playwright's CDP handshake,
    // and on a busy machine the handshake alone has been seen to exceed a
    // minute (measured app-side cold start is 12-15 s; the rest is contention).
    app = await electron.launch({
      executablePath: require('electron'),
      chromiumSandbox: options.chromiumSandbox === true,
      cwd: buildDir,
      // Throwaway-profile E2E only. Compositor timing inside a sandboxed
      // iframe was flaky with a real GPU, so the default harness forces
      // software compositing. Power benchmarks pass gpu:'adaptive' to launch
      // the shipped Adaptive GPU policy instead; it is not a user setting.
      args: ['.', '--user-data-dir=' + profile,
        ...(process.platform === 'linux' && options.checkWeakKeyring ? ['--password-store=basic'] : keyringArgs()),
        ...(options.gpu === 'adaptive' ? [] : ['--gpu=off']),
        ...([1.25,1.5].includes(options.deviceScaleFactor)
          ? ['--force-device-scale-factor='+options.deviceScaleFactor] : []), ...(options.args || [])],
      env,
      timeout: Number(process.env.E2E_LAUNCH_TIMEOUT_MS) || 120000,
    });
    const win = options.matchShell === true
      ? await waitForShell(app,Number(process.env.E2E_LAUNCH_TIMEOUT_MS) || 120000)
      : await app.firstWindow({ timeout: Number(process.env.E2E_LAUNCH_TIMEOUT_MS) || 120000 });
    if (!options.matchShell) await win.waitForLoadState('domcontentloaded');
    let restarted = false;
    return { app, win, profile, restart: async () => {
      // The only reusable path is the fixture created by this launcher.
      // Close gracefully so production shutdown code flushes its own state.
      if (restarted) throw new Error('This fixture has already restarted');
      restarted = true;
      await closeFixtureApp(app,'Restart fixture');
      return launchDexerionWithProfile(options, profile);
    } };
  } catch (err) {
    // Never leave a half-launched Electron behind: it would hold the DevTools
    // port and the next attempt would fail for the wrong reason.
    if (app) { try { await closeFixtureApp(app,'Failed launch cleanup'); } catch {} }
    if (!existingProfile && !options.profile) {
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
    }
    throw err;
  }
}

// Playwright attaches over CDP, and on a loaded machine that handshake can time
// out before the app has even finished booting (the app logs its own boot line
// while the attach is still waiting). Launching is not the thing under test, so
// it gets bounded retries. Fresh launches use a new profile for each attempt;
// a restart keeps its own fixture untouched on launcher failure.
async function launchDexerionWithProfile(options, existingProfile) {
  const attempts = Math.max(1, Math.min(4, Number(options.attempts) || 3));
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await launchOnce(options, existingProfile);
    } catch (err) {
      lastError = err;
      if (attempt < attempts) {
        console.warn('[e2e] launch attempt ' + attempt + ' failed (' +
          String(err && err.message || err).split('\n')[0] + '); retrying');
        await sleep(1500 * attempt);
      }
    }
  }
  throw lastError;
}

function launchDexerion(options = {}) {
  return launchDexerionWithProfile(options);
}

module.exports = { launchDexerion, keyringArgs, waitForShell, closeFixtureApp };

'use strict';
// Launches the real Dexerion app for e2e tests.
//
// Every run gets a throwaway --user-data-dir (never the real profile).
// Source runs enable local mock configuration; installed runs use the
// packaged app and its own dependencies. The first window is the shell.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron: electron, test } = require('@playwright/test');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { performance } = require('node:perf_hooks');
const startupLabels = new Set(['bookmark:fresh', 'bookmark:restart', 'search:fresh', 'search:restart', 'bookmark-one:fresh', 'bookmark-one:restart', 'popup:fresh', 'popup:restart']);
let startupLaunchOrdinal = 0;
function startupScope(label) {
  if (process.env.DEX_E2E_STARTUP_DETAIL !== '1') return null;
  const full = process.env.DEX_E2E_STARTUP_FULL === '1';
  if (!full && !startupLabels.has(label)) return null;
  let worker = 0;
  if (full || process.env.DEX_E2E_BOOKMARK_LIFECYCLE === '1') {
    try {
      const meta = test.info();
      worker = meta.workerIndex;
      if (full && !startupLabels.has(label)) {
        const base = path.basename(meta.file);
        label = /^[a-z0-9][a-z0-9-]{0,66}\.spec\.js$/.test(base) ? 'suite:' + base.slice(0, -8) : 'suite:unknown';
      }
    } catch { if (full) label = 'suite:unknown'; }
  }
  return { label, worker, launch: ++startupLaunchOrdinal };
}
function recordStartup(scope, attempt, phase, elapsedMs) {
  if (!scope) return;
  console.error('[startup-phase] ' + JSON.stringify({ ...scope, attempt, phase, elapsedMs: Math.round(elapsedMs) }));
}

// Hosted Linux verification opts into its disposable real Secret Service.
// The explicit weak policy is only for tests verifying failure-closed behavior.
function keyringArgs({ checkWeakKeyring = false } = {}) {
  if (process.platform !== 'linux') return [];
  if (checkWeakKeyring) return ['--password-store=basic'];
  return process.env.DEX_TEST_OS_KEYRING === '1' || process.env.DEX_E2E_REQUIRE_OS_VAULT === '1'
    ? ['--password-store=gnome-libsecret'] : [];
}

async function launchOnce(options, record, recordNative) {
  const buildDir = path.join(__dirname, '..');
  const packaged = process.env.DEX_E2E_PACKAGED_EXECUTABLE;
  if (packaged && !path.isAbsolute(packaged)) throw new Error('Set an absolute path to the installed Dexerion executable');
  const profile = options.profile || fs.mkdtempSync(path.join(os.tmpdir(), 'dexerion-e2e-'));
  const buildModules = path.join(buildDir, 'node_modules');
  const env = {
    ...process.env,
    // Source lives in ../code while dependencies live in build/node_modules.
    // Keep that search path here so the clean distributable needs no junction.
    ...(!packaged ? {
      NODE_PATH: process.env.NODE_PATH ? buildModules + path.delimiter + process.env.NODE_PATH : buildModules,
      DEX_AI_TEST: '1',
      ...(options.aiBase ? { DEX_AI_BASE: options.aiBase } : {}),
    } : {}),
    ...(options.env || {}),
  };
  // This marker is per launch, not inherited by fresh or packaged cases.
  env.DEX_E2E_RESTORE_LIFECYCLE = !packaged && process.platform === 'win32' &&
    process.env.DEX_E2E_BOOKMARK_LIFECYCLE === '1' &&
    ['bookmark:restart','bookmark-one:restart'].includes(options.startupProbe) ? '1' : '0';
  let app = null;
  let phase = 'attach';
  try {
    // Generous: this is Chromium's cold start plus Playwright's CDP handshake,
    // and on a busy machine the handshake alone has been seen to exceed a
    // minute (measured app-side cold start is 12-15 s; the rest is contention).
    record('attach:begin');
    const executablePath = packaged || require('electron');
    const stopWitness = !packaged && recordNative && process.platform === 'win32' &&
      process.env.DEX_E2E_WINDOWS_LAUNCH_WITNESS === '1'
      ? require('./windows-launch-witness.cjs').observeWindowsLaunch({ executable:executablePath, profile, write:recordNative })
      : () => {};
    try {
      app = await electron.launch({
        executablePath,
        chromiumSandbox: options.chromiumSandbox === true,
        cwd: buildDir,
        // Throwaway-profile E2E only. Compositor timing inside a sandboxed
        // iframe was flaky with a real GPU, so the default harness forces
        // software compositing. Power benchmarks pass gpu:'adaptive' to launch
        // the shipped Adaptive GPU policy instead; it is not a user setting.
        args: [...(packaged ? [] : [
          ...(process.platform === 'win32' ? ['-r', path.join(__dirname, 'windows-electron-ready.cjs')] : []),
          '.',
        ]), '--user-data-dir=' + profile,
          ...((options.gpu || process.env.DEX_E2E_GPU) === 'adaptive' ? [] : ['--gpu=off']),
          ...keyringArgs(options), ...(options.args || [])],
        env,
        timeout: Number(process.env.E2E_LAUNCH_TIMEOUT_MS) || 120000,
      });
    } finally { stopWitness(); }
    if (env.DEX_E2E_STARTUP_TRACE === '1') console.log('[e2e-startup] Playwright launch attached');
    record('attach:ok');
    phase = 'window';
    const win = await app.firstWindow({ timeout: Number(process.env.E2E_LAUNCH_TIMEOUT_MS) || 120000 });
    record('window:ok');
    phase = 'dom';
    await win.waitForLoadState('domcontentloaded');
    record('dom:ok');
    if (env.DEX_E2E_STARTUP_TRACE === '1') console.log('[e2e-startup] first window loaded');
    return { app, win, profile, noteStartupFixtureReady: () => record('fixture:ok') };
  } catch (err) {
    record(phase + ':failed');
    // Never leave a half-launched Electron behind: it would hold the DevTools
    // port and the next attempt would fail for the wrong reason.
    if (app) { try { await app.close(); } catch {} }
    if (!options.profile) { try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} }
    throw err;
  }
}

// Playwright attaches over CDP, and on a loaded machine that handshake can time
// out before the app has even finished booting (the app logs its own boot line
// while the attach is still waiting). Launching is not the thing under test, so
// it gets bounded retries with a fresh throwaway profile each time.
async function launchDexerion(options = {}) {
  const attempts = Math.max(1, Math.min(4, Number(options.attempts) || 3));
  let lastError = null;
  const scope = startupScope(options.startupProbe);
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const t0 = performance.now();
      options.onLaunchAttempt?.(attempt);
      const witnessLabel = process.env.DEX_E2E_BOOKMARK_RESTART_WITNESS === '1' ? 'bookmark:restart' : 'search:restart';
      const recordNative = scope?.label === witnessLabel &&
        process.env.DEX_E2E_STARTUP_FULL !== '1' && process.env.DEX_E2E_WINDOWS_LAUNCH_WITNESS === '1'
        ? (slot, sample) => console.error('[startup-native-window] ' + JSON.stringify({
          ...scope, attempt, slot, elapsedMs:Math.round(performance.now()-t0), ...sample,
        })) : null;
      return await launchOnce(options, phase => recordStartup(scope, attempt, phase, performance.now() - t0), recordNative);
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

module.exports = { launchDexerion, keyringArgs };

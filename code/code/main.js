// Dexerion V1 — main entry. Bootstraps profile, browser windows, extensions, IPC.
// Technology choice: Electron (embedded Chromium + Node). See ARCHITECTURE.md for
// the evaluation of alternatives (Tauri/WRY, CEF, NW.js, Qt WebEngine).
const { app, session, protocol } = require('electron');
const path = require('path');

// An owned Linux reminder broker only. It never reaches the normal app's
// profile, protocol handlers, networking, or singleton lock.
if (process.platform === 'linux' && process.argv.at(-1) === '--dexerion-task-notification-worker') {
  const worker = require('./src/main/linux-task-notification');
  if (worker.workerRequested()) void worker.runWorker(app, require('electron').Notification);
  else app.exit(1);
} else {

// E2E dependency seam. Playwright launches the source tree through
// code/build, whose node_modules is a sibling of code/code. Electron's main
// process does not apply NODE_PATH from the launcher env, so without this the
// first dev dependency (adm-zip) crashes startup after the final distributable
// correctly drops the old code/code/node_modules junction. Register the path
// explicitly before any browser module is loaded. Packaged builds bundle
// their own dependencies and skip this source checkout setup.
if (!app.isPackaged) {
  try {
    const Module = require('module');
    const deps = path.resolve(__dirname, '..', 'build', 'node_modules');
    process.env.NODE_PATH = process.env.NODE_PATH
      ? deps + path.delimiter + process.env.NODE_PATH
      : deps;
    Module._initPaths();
  } catch (err) {
    console.warn('[dexerion] e2e module path unavailable:', err && err.message);
  }
}

// dexsite:// hosts generated websites from an in-memory registry (see
// src/main/ai-artifacts.js). Marking it standard + secure + fetchable gives
// each artifact a real origin: relative URLs, localStorage, module scripts
// and fetch() of the site's own files work — offline, and still cut off from
// the network by the per-response CSP. Must run before the app is ready.
try {
  protocol.registerSchemesAsPrivileged([{
    scheme: 'dexsite',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  }, {
    // dexerion:// is the app's own pages and assets. A font is always fetched
    // in CORS mode, and without `corsEnabled` Chromium refuses a CORS-mode
    // request for the scheme outright - so every internal page silently fell
    // back to the system font stack. `supportFetchAPI` is what the asset host
    // needs to serve the files at all. `standard` is deliberately NOT set: it
    // gives each page its own origin, which also means its own site instance,
    // and every window that hosts an internal page then pays a cold renderer
    // start (measured 3-10 s on a busy machine, against ~80 ms reusing the
    // process). Fonts do not need it - the asset host answers with
    // `access-control-allow-origin: *`, which satisfies the CORS check for an
    // opaque origin just as well (verified: 13/13 pages, no errors).
    scheme: 'dexerion',
    privileges: { secure: true, supportFetchAPI: true, corsEnabled: true },
  }]);
} catch (e) { console.warn('[dexerion] scheme privileges failed:', e && e.message); }

const { ProfileStore } = require('./src/main/profile');
const { registerBrowser, findLaunchUrls, secondInstanceUrls } = require('./src/main/defaultbrowser');
const { createAi } = require('./src/main/ai');
const { createBrowser } = require('./src/main/browser');
const { createExtensionManager } = require('./src/main/extensions');
const { buildAppMenu } = require('./src/main/menu');
const { DexPermissions } = require('./src/main/permissions');
const { BRAND } = require('./src/main/branding');
const adaptivePower = require('./src/main/adaptive-power');
const { createUpdater } = require('./src/main/updater');
const { scheduleReleaseStartup } = require('./src/main/whats-new');
const { showBrowserDialog } = require('./src/main/browser-dialog');
function updaterBuildInfo() {
  if (!app.isPackaged) return null;
  try { return require('./update-build-info.json'); } catch { return null; }
}

app.setName(BRAND.name);
if (process.platform === 'win32') app.setAppUserModelId('com.dexerion.browser');

// Memory + process hygiene: fewer renderer processes, capped V8 heaps,
// and no background services Dexerion doesn't use. All are documented
// Chromium switches; sandboxing and site isolation stay intact.
// NOTE: no --in-process-gpu. It used to merge the GPU thread into the main
// process to save a process slot, but any compositor stall then starved the
// main message loop long enough for Windows to declare the app hung
// (AppHangB1, repeated; SharedImageManager errors in every boot log). A
// separate GPU process costs one slot and keeps GPU stalls off the UI thread.
//
// V2 — renderer heap bounds, driven by named, clamped budgets in
// src/main/debloat-budgets.js (V2 section): js-flags --max-old-space-size
// 512 -> 256 MB plus --max-semi-space-size=8 (budgets.rendererMaxOldSpaceMB /
// rendererMaxSemiSpaceMB). Chromium copies the --js-flags switch onto every
// renderer command line (RenderProcessHost::
// PropagateBrowserCommandLineToRenderer), so one switch bounds each renderer's
// V8 heap; it does NOT reach the GPU process. Verified live:
// build/scripts/probe-memory-footprint.js reads the real renderer command
// lines via Win32_Process, and the pages themselves report
// performance.memory.jsHeapSizeLimit inside the bound (608 MB before the
// change, 280 MB after, 4192 MB with the kill switch).
// Kill switch: DEX_HEAP_BUDGET=off drops the js-flags switch entirely (V8
// defaults); DEX_DEBLOAT_BASELINE=1 restores the exact pre-V2 values (512 MB,
// no semi-space flag). If the budgets module ever fails to load, the exact
// pre-V2 switch is appended unchanged.
// (renderer-process-limit 6 -> 4 was evaluated and REJECTED in V2: under
// process-per-site the cap is inert — 8 distinct sites produced 10 renderer
// processes at limit 6 AND at limit 4 (probe-memory-footprint
// DEX_PROBE_MULTI_SITE A/B, tree WS 1375 vs 1371 MB) — no win to ship.)
app.commandLine.appendSwitch('renderer-process-limit', '6');
{
  let oldSpaceMB = 512, semiSpaceMB = 0;
  try {
    const budgets = require('./src/main/debloat-budgets');
    // A 0 semi-space budget (legacy profile) means "no flag": skip before
    // clamping, like the A1 cache budgets.
    oldSpaceMB = budgets.clampBudget('rendererMaxOldSpaceMB', budgets.BUDGETS.rendererMaxOldSpaceMB);
    semiSpaceMB = budgets.BUDGETS.rendererMaxSemiSpaceMB > 0
      ? budgets.clampBudget('rendererMaxSemiSpaceMB', budgets.BUDGETS.rendererMaxSemiSpaceMB) : 0;
  } catch (e) { console.warn('[dexerion] debloat budgets unavailable:', e && e.message); }
  if (process.env.DEX_HEAP_BUDGET !== 'off') {
    const flags = [];
    if (oldSpaceMB > 0) flags.push('--max-old-space-size=' + oldSpaceMB);
    if (semiSpaceMB > 0) flags.push('--max-semi-space-size=' + semiSpaceMB);
    if (flags.length) app.commandLine.appendSwitch('js-flags', flags.join(' '));
  }
}
app.commandLine.appendSwitch('process-per-site');
app.commandLine.appendSwitch('disable-features',
  'TranslateUI,MediaRouter,DialMediaRouteProvider,OptimizationHints,CalculateNativeWinOcclusion');

// A2 — Chromium background networking Dexerion doesn't use. Dexerion is
// Electron: there is no variations service, no update checker and no Google
// Safe Browsing integration of its own (grep of the whole app source: no
// reference to component updates, variations, spellcheck dictionaries or
// EME/DRM setup), so the schedulers behind these switches only produce
// periodic network-service wakes. Kill switch: DEX_LEGACY_NET=1 suppresses
// both switches and restores the unbounded legacy behaviour.
if (process.env.DEX_LEGACY_NET !== '1') {
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('disable-component-update');
}

// A1 — bounded HTTP + media disk caches. Chromium's simple-cache backend
// spreads its maintenance and eviction cost over the cache size, so a long
// session pays growing background disk I/O for caches that never shrink. The
// caps are generous (256 MB HTTP / 192 MB media, named budgets in
// src/main/debloat-budgets.js): working sets under budget see identical cache
// hits; only oversized media sites may re-fetch evicted ranges. Kill switches:
// DEX_CACHE_BUDGET=off appends no switch at all; DEX_DEBLOAT_BASELINE=1
// restores the uncapped legacy profile (budget 0 = no switch).
if (process.env.DEX_CACHE_BUDGET !== 'off') {
  try {
    const cacheBudgets = require('./src/main/debloat-budgets');
    const diskBytes = Number(cacheBudgets.BUDGETS.diskCacheBytes) || 0;
    const mediaBytes = Number(cacheBudgets.BUDGETS.mediaCacheBytes) || 0;
    if (diskBytes > 0) {
      app.commandLine.appendSwitch('disk-cache-size', String(cacheBudgets.clampBudget('diskCacheBytes', diskBytes)));
    }
    if (mediaBytes > 0) {
      app.commandLine.appendSwitch('media-cache-size', String(cacheBudgets.clampBudget('mediaCacheBytes', mediaBytes)));
    }
  } catch (e) { console.warn('[dexerion] cache budgets unavailable:', e && e.message); }
}
// Graphics launch mode is fixed at startup. Adaptive leaves hardware
// available and lets Chromium choose when to use it; Dexerion itself limits
// invisible rendering and background housekeeping.

const devLaunch = !app.isPackaged && process.argv.some(arg =>
  ['--run-selftest', '--preview-skins', '--capture-skins'].includes(arg))
  ? require('./dev/launch-tools') : null;
// Throwaway profile for visual/manual testing (and the documented
// --preview-skins workflow): isolates both the profile and the
// single-instance lock so a test window can run next to the real app.
{
  const udd = process.argv.find((a) => String(a).startsWith('--user-data-dir='));
  if (udd) app.setPath('userData', udd.slice('--user-data-dir='.length));
}

devLaunch?.prepareProfile(app);

function onBatteryAtBoot() {
  // powerMonitor usually needs app ready; before that a failure is fine — the
  // Adaptive does not force GPU rasterisation even if the probe fails.
  try { return Boolean(require('electron').powerMonitor.isOnBatteryPower()); }
  catch { return false; }
}

function gpuModeFromSettings() {
  try {
    const fs = require('fs');
    const file = path.join(app.getPath('userData'), 'settings.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return adaptivePower.normalizeGpuMode(raw.gpuMode);
  } catch { return adaptivePower.GPU_MODE; }
}

const gpuArg = process.argv.find((a) => /^--gpu=/.test(String(a)));
// "--gpu=" is six characters; slice(7) turned "off" into "ff" and silently
// fell back to the settings default, so an explicit test override never applied.
const gpuOverride = gpuArg ? String(gpuArg).slice('--gpu='.length) : null;
const gpuPlan = adaptivePower.startupGpuPlan({
  mode: gpuModeFromSettings(),
  onBattery: onBatteryAtBoot(),
  freeMemMB: Math.round(require('os').freemem() / 1048576),
  override: gpuOverride,
});
if (gpuPlan.disableGpu) {
  app.commandLine.appendSwitch('disable-gpu');
} else {
  if (gpuPlan.forceLowPowerGpu) app.commandLine.appendSwitch('force-low-power-gpu');
  if (gpuPlan.gpuRasterization) app.commandLine.appendSwitch('enable-gpu-rasterization');
  if (gpuPlan.zeroCopy) app.commandLine.appendSwitch('enable-zero-copy');
  if (gpuPlan.gpuMemoryMB > 0) {
    app.commandLine.appendSwitch('force-gpu-mem-available-mb', String(gpuPlan.gpuMemoryMB));
  }
}

const profile = new ProfileStore();
// A process that did NOT get the single-instance lock never runs startup(), so
// its ProfileStore still holds pure defaults. Letting it flush on quit wrote
// those defaults — and an empty tabs list — straight over the real profile:
// that is what silently wiped "continue where you left off" (and the user's
// theme/accent/vertical-tabs) whenever Dexerion was launched a second time.
let profileLoaded = false;
let primaryInstance = true;
const permissions = new DexPermissions(profile);
const ai = createAi({ profile });
let browser = null;
let extensions = null;

const startupLinks = findLaunchUrls(process.argv);
let canOpenExternalLinks = false;
// Count accepted arrivals, including any forwarded synchronously while draining.
let startupLinkCount = startupLinks.length;
// CI diagnosis only: fixed readiness milestones, no profile data or URLs.
const traceStartup = !app.isPackaged && process.env.DEX_AI_TEST === '1' &&
  process.env.DEX_E2E_STARTUP_TRACE === '1'
  ? phase => console.log('[dex-startup] ' + phase)
  : () => {};
function routeExternalLinks(urls) {
  for (const url of urls) {
    if (!canOpenExternalLinks) {
      // Electron can forward a second invocation while the first is still
      // initializing. Bound the early queue but don't drop ordinary links.
      if (startupLinkCount < 100) {
        startupLinks.push(url);
        startupLinkCount++;
      }
      continue;
    }
    try { browser.openExternalUrl(url); }
    catch (err) { console.warn('[dexerion] could not open an external link:', err.message); }
  }
}
async function startup() {
  await app.whenReady();
  traceStartup('electron ready');
  // Default-browser registration (packaged builds only — in dev the exe
  // path would be the Electron dev binary). Best-effort, HKCU, no admin.
  if (app.isPackaged && process.platform === 'win32') {
    try { await registerBrowser(app.getPath('exe')); }
    catch (e) { console.warn('[dexerion] browser registration skipped:', e.message); }
  }
  profile.load();
  profileLoaded = true;
  try {
    const savedModel = profile.data.settings.aiModel;
    if (typeof savedModel === 'string' && savedModel.trim()) ai.setMode(savedModel);
  } catch {}

  // Shared Chromium session = the browser profile (cookies, cache, storage).
  const CLEAN_UA_RE = /(?:Electron|Dexerion)\/\S+\s+/g;
  const cleanUa = (ua) => String(ua || '').replace(CLEAN_UA_RE, '').replace(/\s{2,}/g, ' ').trim();
  const uaVersion = (ua) => {
    const m = /Chrome\/(\d+(?:\.\d+)*)/.exec(String(ua || ''));
    return m ? m[1] : '';
  };
  const applyCleanUa = (target) => {
    try {
      const next = cleanUa(target.getUserAgent());
      if (next && next !== target.getUserAgent()) target.setUserAgent(next);
    } catch {}
  };
  const ses = session.defaultSession;
  const clean = cleanUa(ses.getUserAgent() || app.userAgentFallback || '');
  const chromeVer = uaVersion(clean);
  const chromeMajor = chromeVer.split('.')[0] || '';
  try { if (clean) app.userAgentFallback = clean; } catch {}
  // Cross-origin challenge iframes keep Electron/Dexerion in navigator.userAgent
  // unless the app-level fallback is clean. Keep session/webContents scrubbing as
  // defense in depth, and send consistent Client Hints so the browser identity is
  // coherent at the HTTP layer.
  const platform = { win32: 'Windows', linux: 'Linux', darwin: 'macOS' }[process.platform];
  function configureBrowserSession(target) {
    applyCleanUa(target);
    if (!clean || !chromeMajor || !platform) return;
    const chUa = '"Not?A_Brand";v="24", "Chromium";v="' + chromeMajor + '", "Google Chrome";v="' + chromeMajor + '"';
    target.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, cb) => {
      try {
        const h = details.requestHeaders;
        const present = {};
        for (const k of Object.keys(h)) present[k.toLowerCase()] = k;
        const set = (name, value) => { h[present[name.toLowerCase()] || name] = value; };
        set('Sec-CH-UA', chUa);
        set('Sec-CH-UA-Mobile', '?0');
        set('Sec-CH-UA-Platform', '"' + platform + '"');
        if (!present['accept-language']) set('Accept-Language', 'en-US,en;q=0.9');
      } catch {}
      cb({ requestHeaders: details.requestHeaders });
    });
  }
  configureBrowserSession(ses);
  app.on('web-contents-created', (_e, wc) => {
    applyCleanUa(wc);
    wc.on('did-create-window', (child) => applyCleanUa(child.webContents));
    wc.on('did-start-navigation', () => applyCleanUa(wc));
    wc.on('did-frame-navigate', () => applyCleanUa(wc));
  });

  extensions = createExtensionManager({ profile, session: ses });
  const updater = createUpdater({ app, profile, info: updaterBuildInfo(),
    showRecovery: (win, options) => showBrowserDialog(win, options, profile.data.settings) });
  browser = createBrowser({ profile, extensions, permissions, sessionModule: require('electron'), ai, updater,
    configureBrowserSession, activeGraphicsMode: gpuPlan.mode });

  buildAppMenu({ browser, extensions, profile });
  browser.registerInternalProtocol();
  browser.syncTheme();
  await extensions.restore();
  traceStartup('profile and extensions restored');
  if (devLaunch && await devLaunch.run({ app, ai, browser, extensions, profile })) return;
  browser.setupDownloadHandling();
  // The daily welcome is handed to the first window's ready hook inside
  // restoreSessionOrNewTab (tabs exist only after the shell loads, so calling
  // it directly here would race the freshly planted newtab). A link/file
  // launch skips it — that destination was explicitly asked for.
  const traceRestore = !app.isPackaged && process.platform === 'win32' &&
    process.env.DEX_AI_TEST === '1' && process.env.DEX_E2E_STARTUP_TRACE === '1' &&
    process.env.DEX_E2E_RESTORE_LIFECYCLE === '1'
    ? (ordinal, phase) => console.log('[dex-restore-lifecycle] ' + ordinal + ' ' + phase)
    : null;
  browser.restoreSessionOrNewTab({
    ...(traceRestore ? { traceRestore } : {}),
    startupLinks,
    onStartupCancelled: () => { canOpenExternalLinks = true; },
    noWelcome: () => startupLinkCount > 0,
    onReady: () => {
      traceStartup('first shell ready');
      canOpenExternalLinks = true;
    },
    onFirstReady(win) {
      scheduleReleaseStartup(win, {
        check: updater.status().supported ? parent => void updater.checkAndOffer(parent) : null,
      });
    },
  });
  traceStartup('shell restoration requested');
  // Boot memory report: one summed figure across every Dexerion process.
  // (workingSetSize/privateBytes are already KB in Electron's MemoryInfo; the
  // old `…KB` names never existed, which made this line print ~0 forever.)
  try {
    let kb = 0, n = 0;
    for (const m of app.getAppMetrics()) {
      n++;
      const mem = (m && m.memory) || {};
      kb += mem.workingSetSize || mem.privateBytes || 0;
    }
    console.log('[dexerion] memory at boot: ~' + Math.round(kb / 1024) + ' MB across ' + n + ' processes');
  } catch {}
  // Development aid (DEX_MEM_DEBUG=1): per-process memory every 30 s — the
  // total, the process count, and the five heaviest processes. Stdout only.
  if (process.env.DEX_MEM_DEBUG) {
    setInterval(() => {
      try {
        const rows = app.getAppMetrics().map((m) => ({
          type: m.type, name: m.name || m.serviceName || '',
          mb: Math.round(((m.memory && m.memory.workingSetSize) || 0) / 1024),
          cpu: Math.round((m.cpu && m.cpu.percentCPUUsage) || 0),
        }));
        const total = rows.reduce((a, r) => a + r.mb, 0);
        const top = [...rows].sort((a, b) => b.mb - a.mb).slice(0, 5);
        console.log('[dex-mem] total ' + total + 'MB procs=' + rows.length + ' top=' + JSON.stringify(top));
      } catch {}
    }, 30000).unref();
  }
  // Sweep restored tabs now that windows exist: a tab saved on the block page
  // returns to its site if work mode is no longer blocking it.
  try { browser.refreshPomodoro(); } catch {}
  app.on('activate', () => {
    if (browser.windowCount() === 0) browser.newWindow();
  });
}

// Each window's own 'close' handler already persisted the full session while
// it was still registered. By the time these fire, the last window has been
// dropped from the browser's map, so persisting again would overwrite the
// saved session with an empty one — which is exactly what silently broke
// "continue where you left off" on every quit. Flush only while windows
// remain (a real quit with windows still open), and always save the rest.
function flushOnQuit() {
  // Never write from a process that never owned this profile: a lock loser has
  // only defaults in memory, and saving them is data loss.
  if (!primaryInstance || !profileLoaded) return;
  try { if (browser && browser.windowCount()) browser.persistAll(); } catch {}
  try { profile.save(); } catch {}
}

app.on('window-all-closed', () => {
  // Persist before quit; on macOS keep alive like Chrome, elsewhere quit.
  flushOnQuit();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', flushOnQuit);

// Single instance (a proper default browser routes second launches —
// e.g. clicked links — into the running window instead of a new process).
if (!app.requestSingleInstanceLock({ launchUrls: startupLinks })) {
  traceStartup('single instance lock not acquired');
  primaryInstance = false;
  app.quit();
} else {
  app.on('second-instance', (e, argv, workingDirectory, data) => {
    try {
      const urls = secondInstanceUrls(argv, workingDirectory, data);
      if (urls.length) routeExternalLinks(urls);
      else {
        const w = require('electron').BrowserWindow.getFocusedWindow();
        if (w) w.focus();
      }
    } catch {}
  });
  startup();
}
} // Normal browser bootstrap


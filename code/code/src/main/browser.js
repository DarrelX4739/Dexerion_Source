// Core browser: windows, WebContentsView tabs, navigation, history,
// bookmarks, downloads, context menus, IPC, internal pages, session restore.
const { app, BrowserWindow, WebContentsView, ipcMain, protocol, net, dialog, shell, nativeTheme, screen, safeStorage, desktopCapturer, clipboard, nativeImage, ClipboardItem, webFrameMain, webContents: electronWebContents, Notification } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { credentialOrigin, createCredentialVault, matchingLoginChoices } = require('./credential-vault');
const { beginCredentialSubmission, advanceCredentialSubmission, eligibleCredentialDocument } = require('./credential-navigation');
const { stageIdentifier, advanceIdentifier, isIdentifierDestination } = require('./credential-steps');
const { MAX_RULES: MAX_POPUP_RULES, popupRuleOrigin, popupBlockList, blocksSeparatePopup } = require('./site-popups');
const { readKeywordRules, changeKeywordRules, resolveKeywordInput, isKeywordDraft } = require('./search-keywords');
const { SEARCH_ENGINES, writeJsonAtomic, DEFAULT_AI_CONTEXT_CHARS, isAiContextChars } = require('./profile');
const { BRAND, releaseIdentity } = require('./branding');
const { releaseHighlights } = require('./whats-new');
const { showBrowserDialog } = require('./browser-dialog');
const parity = require('./browser-parity');
const readerStyle = require('./reader-appearance');
const downloadRouting = require('./download-routing');
const autoplay = require('./autoplay');
const pinnedTabs = require('./pinned-tabs');
const workspaceTabs = require('./workspaces');
const splitView = require('./split-view');
const tabSelection = require('./tab-selection');
const { DEFAULT_ACCENT, DEFAULT_THEME, appearancePatch } = require('./appearance');
const { TOUR_URL, needsOnboarding, isOnboardingUrl, tourToolPatch, onboardingPreferences, onboardingPatch } = require('./onboarding');
const { installSitePermissions } = require('./site-permissions');
const { createMediaSitePermissions } = require('./media-site-permissions');
const { pathToFileURL } = require('node:url');
// ---------- B3: lazy main-process AI/module stack ----------
// Boot only needs the browsing core. The AI/report/agent stack below is
// required on first use instead of at load: every accessor hands back the
// REAL module object (or function) on first touch, so all exports, method
// behaviour and call sites are unchanged — only the boot-time require is
// deferred, and a session that never opens the AI panel never loads it.
// Modules already pulled in by the eager boot set (ai.js loads ai-router,
// ai-artifacts, ai-skills via ai-prompts, site-research-assets and
// ai-search-read; pomodoro.js loads site-policy) stay eager: deferring those
// would save nothing. ai.js itself stays eager in main.js (createAi is needed
// for IPC registration at boot).
// A/B: DEX_EAGER_AI=1 restores the old boot-time loading exactly.
const EAGER_AI = process.env.DEX_EAGER_AI === '1';
const lazyModule = (name) => {
  if (EAGER_AI) return require(name);
  let mod = null;
  return new Proxy({}, {
    get: (_t, prop) => { if (!mod) mod = require(name); return mod[prop]; },
    has: (_t, prop) => { if (!mod) mod = require(name); return prop in mod; },
  });
};
// Same seam for a single function export (the call sites keep the bare name).
const lazyFn = (name, prop) => {
  if (EAGER_AI) return require(name)[prop];
  let fn = null;
  return (...args) => {
    if (!fn) fn = require(name)[prop];
    return fn(...args);
  };
};
const aiRouter = require('./ai-router');            // eager: ai.js loads it anyway
const aiPage = lazyModule('./ai-page');
const aiArtifacts = require('./ai-artifacts');      // eager: ai.js loads it anyway
const aiSiteHost = lazyModule('./ai-site-host');
const artifactHtml = lazyModule('./ai-artifact-html');
const artifactZip = lazyModule('./ai-artifact-zip');
const artifactEdit = lazyModule('./ai-artifact-edit');
const settleAfterAction = lazyFn('./ai-settle', 'settleAfterAction');
const reportPresets = lazyModule('./report-presets');
const reportExport = lazyModule('./ai-report-export');
const aiAgent = lazyModule('./ai-agent');
const skills = require('./ai-skills');              // eager: ai-prompts loads it anyway
const aiSkillLoop = lazyModule('./ai-skill-loop');
// ai-approvals is tiny with no transitive deps and its timeout constant is
// read at handler setup — keep it eager.
const { createApprovals, DEFAULT_TIMEOUT_MS: SKILL_ASK_TIMEOUT_MS } = require('./ai-approvals');
const aiSearch = lazyModule('./ai-search');
const aiSearchRead = require('./ai-search-read');   // eager: site-research-assets loads it anyway
const aiSearchSynth = lazyModule('./ai-search-synth');
const research = lazyModule('./ai-research');
const sitePolicy = require('./site-policy');        // eager: pomodoro.js loads it anyway
const siteVersions = lazyModule('./site-generator-versions');
const siteIntent = lazyModule('./site-intent');
const siteResearchAssets = require('./site-research-assets'); // eager: ai.js loads it anyway
const reportIntent = lazyModule('./report-intent');
const siteSystemPrompt = lazyFn('./site-system-prompt', 'siteSystemPrompt');
const reportVersions = lazyModule('./report-version-spec');
const reportSystemPrompt = lazyFn('./report-system-prompt', 'reportSystemPrompt');
const { createPomodoro, createDexiPomodoro, SOUNDS, DEFAULTS, SLEEP_IDLE_MS, shouldSleepTab } = require('./pomodoro');
const { IDLE_FLOOR_MS, orderedEligibleGroups, clampCapMB, shouldNoticeHog } = require('./memsaver');
const { createProbeBudget, createSleepGuard } = require('./sleep-guard');
const { BUDGETS, activeProfile } = require('./debloat-budgets');
const tasks = require('./tasks');
const { attachSyncBridge } = require('./ext-sync-bridge');
const adaptivePower = require('./adaptive-power');
const { createGraphicsRestart, restartOptions } = require('./graphics-restart');
const textSize = require('./text-size');
const uiZoom = require('./ui-zoom');

const CHROME_TOP = 104; // tabstrip(38) + toolbar(46) + bookmarkbar(20 when shown)
const CHROME_TOP_NO_BOOKMARKS = 84;
// Fallback width of the vertical tab rail, used only until the shell reports the
// real measured width. It was hardcoded at 238 while shell.css draws the rail at
// 204 — every vertical-tabs window had a 34px dead column of chrome between the
// rail and the page. The shell now measures it (dex:rail-w, same pattern as
// chrome-h), so this is a starting guess rather than a second source of truth.
const VERTICAL_RAIL = 230;
const AI_SIDEBAR_W = 540;      // default open width
const AI_SIDEBAR_MIN_W = 320;  // resize floor
const AI_SIDEBAR_MAX_W = 720;  // resize ceiling
const TOOLBAR_H = 52, BOOKMARKBAR_H = 30;
const APP_ICON = path.join(__dirname, '../../assets/icon.ico');

const GOOGLE_SERVICES = {
  gmail: 'https://mail.google.com/',
  drive: 'https://drive.google.com/',
  docs: 'https://docs.google.com/',
};

// The linked email is a DEFAULT, not a lock. accounts.google.com/AccountChooser
// re-presents the chooser on every visit, so routing through it forever would
// force that one account on the user even after they deliberately switched.
// Once this profile already has a live Google session, open the service
// directly and honour whichever account they are actually signed into; the
// chooser is only used to establish a first session, or when they explicitly
// ask to pick.
function googleUrl(service, email, signedIn) {
  const cont = service === 'chooser' ? 'https://myaccount.google.com/'
    : (GOOGLE_SERVICES[service] || GOOGLE_SERVICES.gmail);
  if (service !== 'chooser' && signedIn) return cont;
  const hint = email ? `&Email=${encodeURIComponent(email)}` : '';
  return `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(cont)}${hint}`;
}

// ---------- popup support (pure helpers — no Electron, unit-tested) ----------
// window.open features string is `width=500,height=600,left=100,popup=1,...`.
// Returns numeric/hint fields only; unknown tokens are ignored.
function parsePopupFeatures(features) {
  const out = {};
  if (!features || typeof features !== 'string') return out;
  for (const part of features.split(',')) {
    const [rawK, rawV] = part.split('=');
    if (!rawK) continue;
    const k = rawK.trim().toLowerCase();
    const v = (rawV || '').trim().toLowerCase();
    if (['width', 'height', 'left', 'top', 'x', 'y', 'screenx', 'screeny'].includes(k)) {
      const n = parseInt(v, 10);
      if (Number.isFinite(n)) out[k === 'screenx' ? 'left' : k === 'screeny' ? 'top' : k === 'x' ? 'left' : k === 'y' ? 'top' : k] = n;
    } else if (k === 'popup' && (v === '' || v === '1' || v === 'yes' || v === 'true')) {
      out.popup = true;
    }
  }
  return out;
}

// A window name only an identity library uses — Google Identity Services
// opens its prompt as 'oauth2'. Explicit intent, independent of the URL.
function isOAuthWindowName(name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return false;
  return /oauth/i.test(n) || ['gsi', 'signin', 'sign-in', 'login'].includes(n);
}

// Provider family for the same-site check: Google/Microsoft/Apple identity
// and product hosts collapse to one key; anything else compares by its last
// two labels so www./app. subdomains stay together.
function siteKey(host) {
  const h = String(host || '').trim().toLowerCase().replace(/\.$/, '');
  if (!h) return '';
  if (/(^|\.)google\.[a-z]{2,}(\.[a-z]{2,})?$/.test(h) || /(^|\.)(googleusercontent|gstatic|withgoogle)\.com$/.test(h)) return 'google';
  if (/(^|\.)(microsoft|microsoftonline|live|office|officeapps|microsoft365|sharepoint)\.com$/.test(h) || /(^|\.)office\.net$/.test(h)) return 'microsoft';
  if (/(^|\.)apple\.com$/.test(h)) return 'apple';
  if (/(^|\.)auth0\.com$/.test(h)) return 'auth0';
  if (/(^|\.)okta\.com$/.test(h)) return 'okta';
  const parts = h.split('.');
  return parts.length > 2 ? parts.slice(-2).join('.') : h;
}

function hostOf(url) {
  try { return new URL(String(url || '')).hostname.toLowerCase(); } catch { return ''; }
}

// Sign-in prompts are the only kind of window.open that still gets a real
// popup: OAuth/identity flows (Continue with Google, Sign in with Microsoft,
// …) depend on a live window.opener handshake and self-close, and they break
// when forced into a tab. Detected by URL shape (auth hosts / auth paths) or
// by the auth-style window name identity libraries use (GIS: 'oauth2').
// A provider's OWN pages opening its sign-in routes are internal account
// routing, not a third-party sign-in popup — Drive's "Open with Google Docs"
// passes through accounts.google.com and must end up in a tab.
function isSignInOpen(details = {}) {
  if (isOAuthWindowName(details.frameName)) return true;
  const raw = String(details.url || '').trim();
  if (!raw) return false;
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    const path = (u.pathname + u.search).toLowerCase();
    const authPage = /(^|\.)accounts\.google\.[a-z.]+$/.test(host)
      || /^(accounts?|login|signin|sso|auth)\./.test(host)
      || /^(login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com)$/.test(host)
      || /\.(auth0|okta)\.com$/.test(host)
      || /(^|\/)(oauth2?|openid|sign-?in|login|auth)(\/|$|\?|#)/.test(path);
    if (!authPage) return false;
    const opener = hostOf(details.openerUrl);
    if (opener && siteKey(opener) === siteKey(host)) return false;
    return true;
  } catch { return false; }
}

// Decide what a setWindowOpenHandler event should become.
// Returns 'popup' | 'popup-hidden' | 'tab-foreground' | 'tab-background' | 'ignore'.
// Popups exist for sign-in only (isSignInOpen): every other open — links,
// window.open with size features, named targets, "Open with …" flows — becomes
// a foreground tab in the same window. A blank window.open() (the "pre-open,
// then w.location = realUrl" pattern) becomes 'popup-hidden' unless its name
// is auth-style: it is created invisible so the opener keeps a live handle,
// and its first real navigation moves into a tab (see wireHiddenPreopen) —
// unless that navigation is itself a sign-in, in which case the window is
// shown and stays the popup the flow needs.
function classifyWindowOpen({ url, frameName, features, disposition, openerUrl } = {}) {
  const disp = String(disposition || 'default').toLowerCase();
  if (disp === 'save-to-disk') return 'ignore';
  if (disp === 'background-tab') return 'tab-background';
  const target = String(url || '').trim();
  if (!target || /^about:blank$/i.test(target)) {
    return isOAuthWindowName(frameName) ? 'popup' : 'popup-hidden';
  }
  if (isSignInOpen({ url: target, frameName, openerUrl })) return 'popup';
  return 'tab-foreground';
}

function canOpenWebWindow(value) {
  if (value === 'about:blank') return true;
  try { return ['http:', 'https:'].includes(new URL(value).protocol); }
  catch { return false; }
}

// Size/position for a popup from its window.open features string. Pure (no
// Electron): parentBounds is { x, y, width, height } or null. Keeps the
// opener-linked allow path and the manual openPopup fallback in agreement.
function buildPopupBounds(features, parentBounds) {
  const feat = parsePopupFeatures(features);
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, Math.round(n)));
  const width = clamp(feat.width || 520, 200, 1400);
  const height = clamp(feat.height || 620, 200, 1000);
  const out = { width, height };
  if (Number.isFinite(feat.left) && Number.isFinite(feat.top)) {
    out.x = Math.round(feat.left);
    out.y = Math.round(feat.top);
  } else if (parentBounds) {
    out.x = Math.round(parentBounds.x + Math.max(0, (parentBounds.width - width) / 2));
    out.y = Math.round(parentBounds.y + Math.max(0, (parentBounds.height - height) / 3));
  }
  return out;
}

// Extension action-popup sizing (pure — no Electron, unit-tested).
// Chrome/Edge sizes an action popup to the popup page's own content,
// clamped to at most 800x600. Non-finite/missing measurements fall back to
// the legacy default so a slow page still gets a usable window.
function clampPopupSize(w, h) {
  const cw = Math.round(Number(w));
  const ch = Math.round(Number(h));
  const fw = Number.isFinite(cw) && cw > 0 ? cw : 380;
  const fh = Number.isFinite(ch) && ch > 0 ? ch : 560;
  return { width: Math.min(800, Math.max(25, fw)), height: Math.min(600, Math.max(25, fh)) };
}

// Final popup bounds from content measurements + current bounds (pure).
// scroll* is the viewport-floored document size; content* is the union of
// the body's children, immune to a body/html inflated by 100% heights
// (which would otherwise pin the window to the initial generic size — e.g.
// a 300px popup stuck at 380 wide). The smaller wins so inflated documents
// shrink to their real content; unmeasurable pages keep the default.
function resolvePopupSize(m, bounds) {
  const num = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0; };
  const sw = num(m && m.scrollW), sh = num(m && m.scrollH);
  const cw = num(m && m.contentW), ch = num(m && m.contentH);
  const s = clampPopupSize(Math.min(sw || 380, cw || 380), Math.min(sh || 560, ch || 560));
  const b = bounds || { x: 0, y: 0, width: 380, height: 560 };
  return { ...b, width: s.width, height: s.height, x: b.x + b.width - s.width };
}

function createBrowser({ profile, extensions, permissions, sessionModule, ai, updater, configureBrowserSession, activeGraphicsMode }) {
  // E-dev experiment only; the default retains the stock navigation probe.
  const skipMissingNavHistoryProbe = process.env.DEX_E_DEV_SKIP_MISSING_NAV_HISTORY_PROBE === '1';
  // main.js applies the app-wide theme after createBrowser returns. Capture
  // Electron's unoverridden system preference before that, for Reader only.
  const readerSystemDark = Boolean(nativeTheme.shouldUseDarkColors);
  const sleepGuard = createSleepGuard();
  const lastIdleProbe = new WeakMap(), lastPressureProbe = new WeakMap();
  let probeRound = 0;
  const S = profile.data;
  const bootGraphicsMode = adaptivePower.normalizeGpuMode(activeGraphicsMode);
  const restartGraphics = (mode, onSessionRefused) => createGraphicsRestart(app, {
    allowed: () => updater?.status()?.busy !== true,
    prepare: () => {
      if (prepareGraphicsRestartSession()) return true;
      onSessionRefused();
      return false;
    },
    options: () => {
      // Shutdown saves run after confirmation. Use the existing failure path
      // if the requested mode is no longer backed by the settings file.
      if (!profile.hasSavedGraphicsMode(mode)) throw new Error('Unconfirmed graphics mode');
      return restartOptions({
        packaged: app.isPackaged, profileDir: app.getPath('userData'), devEntry: process.argv[1],
        platform: process.platform, appImage: process.env.APPIMAGE,
      });
    },
    onFailure: () => setImmediate(() => {
      void showBrowserDialog(null, {
        title: 'Graphics', type: 'error', message: 'Dexerion couldn’t reopen.',
        detail: profile.hasSavedGraphicsMode(mode) ? 'Open Dexerion from your usual shortcut. The preference is saved.'
          : 'Couldn’t save the graphics preference.',
      }, S.settings).catch(() => {});
    }),
  })();
  // Dexerion is vertical-tabs only: migrate any stored horizontal preference
  // once, then never consult the setting again.
  if (!S.settings) S.settings = {};
  if (S.settings.verticalTabs !== true) {
    S.settings.verticalTabs = true;
    try { profile.saveSoon(); } catch {}
  }
  for (const download of S.downloads) {
    if (download.pendingPublication) {
      download.path = '';
      delete download.pendingPublication;
    }
    if (download.active || download.state === 'progressing' || download.state === 'paused') {
      download.active = false;
      download.state = 'interrupted';
      download.bytesPerSecond = 0;
      download.canResume = false;
    }
  }
  const windows = new Map(); // winId -> { win, tabs: Map, order: [], active }
  // Temporary, scoped to the committed setup document; never write its draft to disk.
  const onboardingThemeDrafts = new WeakMap();
  const nowPlaying = require('./now-playing').createNowPlaying(
    (st, rows) => { if (!st.win.isDestroyed()) st.win.webContents.send('dex:now-playing-state', rows); },
    (st, tabId) => focusWorkspaceTab(st, tabId),
  );
  const credentialVault = createCredentialVault(safeStorage);
  const credentialIdentifiers = new WeakMap(); // in-memory only; keyed to the real normal tab
  const credentialSubmissions = new WeakMap(); // real normal tab WebContents
  const credentialPrompts = new Map(); // window id -> one explicit consent
  const credentialChoices = new Map(); // window id -> one exact frame/form intent
  const credentialSubmissionMs = 30000;
  const credentialPromptMs = 60000;
  const credentialChoiceMs = 30000;
  let winSeq = 0, tabSeq = 0;

  // ---------- adaptive power management ----------
  // Event-driven: window focus/blur/minimize, powerMonitor transitions and tab
  // activity all re-evaluate the plan immediately; the housekeeping sweep is
  // scheduled by timeout (never a busy poll) with a cadence derived from the
  // current power tier. Page work is never throttled — only Dexerion's own
  // sweeps and whether views may composite are governed from here.
  const playingMedia = new WeakMap(); // native player events, not page scripts or polling
  const power = {
    tier: 'balanced',
    tierSince: Date.now(),
    lastDemandAt: null,
    wasAccelerated: false,
    lastInteraction: Date.now(),
    locked: false,
    onBattery: false,
    plan: null,
    timer: null,
    _cpuPrev: undefined,
  };
  // B1 — open overlay views (snip / report viewer / site preview) attached to
  // a window, so they can follow the window's visibility. With
  // CalculateNativeWinOcclusion disabled, Chromium never marks a minimized
  // window occluded, so an attached overlay keeps compositing while the
  // window sits in the taskbar. A closed overlay is removed from its state
  // map, so only still-attached views are listed here.
  function overlayViewsFor(winId) {
    const out = [];
    const sn = snipState.get(winId);
    if (sn && sn.view && !sn.view.webContents.isDestroyed()) out.push(sn.view);
    const rv = reportOverlayState.get(winId);
    if (rv && rv.view && !rv.view.webContents.isDestroyed()) out.push(rv.view);
    const sv = siteOverlayState.get(winId);
    if (sv && sv.view && !sv.view.webContents.isDestroyed()) out.push(sv.view);
    return out;
  }
  // B1 - the measured off-switch for frame production is the SAME state the
  // background-tab fix uses: out of the view tree (detached) AND
  // setVisible(false). setVisible(false) alone on an attached view does not
  // stop rAF (probe-wcv-semantics states 2 vs 4), and this app disables
  // CalculateNativeWinOcclusion, so nothing else marks minimized windows
  // occluded (measured: 60fps rAF keeps running in a minimized window).
  // Detaching is visibility-only: the renderer keeps its page state, timers
  // and audio; activateTab() re-attaches on the next switch, so the system
  // self-heals. Kill switch: DEX_TAB_DETACH=off (or the legacy budget
  // profile, tabDetachOnMinimize=0) restores the legacy setVisible-only
  // behaviour exactly.
  function detachView(winId, view) {
    const st = windows.get(winId);
    try { if (st) st.win.contentView.removeChildView(view); } catch {}
    try { view.setVisible(false); } catch {}
  }
  function attachView(winId, view) {
    const st = windows.get(winId);
    try { if (st) st.win.contentView.addChildView(view); } catch {}
    try { view.setVisible(true); } catch {}
  }
  // Derive active-page visibility from the window/surface state, not from the
  // last IPC that happened to toggle this particular tab. A resize, activation,
  // navigation, or restore can all repair a missing view without forcing a reload.
  function isPresented(st, id) {
    return st.active === id || Boolean(st.split?.includes(id));
  }
  function syncActivePage(st, visible, detachWhenHidden = true) {
    const shouldShow = visible && !st.commandPaletteOpen;
    const content = st.win.contentView;
    const pair = st.split;
    if (pair) st.syncingSplitViews = true;
    try {
      for (const id of pair || [st.active]) {
        const view = st.tabs.get(id)?.view;
        if (!view || view.webContents.isDestroyed()) continue;
        const attached = content.children.includes(view);
        if (shouldShow) {
          if (!attached) content.addChildView(view);
          if (!view.getVisible()) view.setVisible(true);
        } else {
          if (attached && (detachWhenHidden || st.commandPaletteOpen)) content.removeChildView(view);
          if (view.getVisible()) view.setVisible(false);
        }
      }
    } finally { if (pair) st.syncingSplitViews = false; }
  }

  function setWindowViewsVisible(winId, visible) {
    const st = windows.get(winId); if (!st) return;
    const detachLev = Number(BUDGETS.tabDetachOnMinimize) !== 0 && process.env.DEX_TAB_DETACH !== 'off';
    // Defensive: the HIDE direction must only ever detach in a genuinely
    // minimized/hidden window (the callers guarantee this; double-check so a
    // stray call in a shown window can never blank a visible tab). The SHOW
    // direction runs in the restore handler, where the window is visible
    // again by definition.
    let windowHidden = true;
    try { windowHidden = !st.win.isVisible() || st.win.isMinimized(); } catch {}
    if (!visible && !windowHidden) return;
    const canDetach = detachLev;
    for (const [tid, t] of st.tabs) {
      if (!t || !t.view || isPresented(st, tid)) continue;
      if (canDetach) detachView(winId, t.view);
      else { try { t.view.setVisible(false); } catch {} }
    }
    try { syncActivePage(st, visible, canDetach); } catch {}
    // B1 consistency: overlays ride the same visibility as their window
    // (minimized -> detached+hidden, restored -> still-open overlays
    // re-attached above the tab views; layout() then re-syncs their bounds).
    // Kill switches: DEX_OVERLAY_HIDE=off, or the legacy budget profile
    // (DEX_DEBLOAT_BASELINE=1 pins overlayHideOnMinimize=0).
    if (Number(BUDGETS.overlayHideOnMinimize) !== 0 && process.env.DEX_OVERLAY_HIDE !== 'off') {
      for (const ov of overlayViewsFor(winId)) {
        if (canDetach) {
          if (visible) attachView(winId, ov);
          else detachView(winId, ov);
        } else {
          try { ov.setVisible(Boolean(visible)); } catch {}
        }
      }
    }
    if (visible) {
      // Re-sync geometry after the re-attach (bounds, overlay stacking).
      try { layout(winId); } catch {}
    }
  }
  function powerSignals() {
    const now = Date.now();
    let focused = false, minimizedWindows = 0, activeTabs = 0, audible = false, mediaActive = false, loading = false;
    let focusedWin;
    try { focusedWin = BrowserWindow.getFocusedWindow(); } catch {}
    for (const st of windows.values()) {
      let minimized = false;
      try { minimized = st.win.isMinimized(); } catch {}
      if (minimized) minimizedWindows += 1;
      if (focusedWin === st.win) focused = true;
      for (const t of st.tabs.values()) {
        if (!t) continue;
        if (t.loading) loading = true;
        const wc = t.view?.webContents;
        if (!wc) continue;
        try {
          if (wc.isCurrentlyAudible()) audible = true;
          if (!minimized && isPresented(st, t.id)) {
            activeTabs += 1;
            if ((playingMedia.get(wc) || 0) > 0) mediaActive = true;
          }
        } catch {}
      }
    }
    return {
      focused, minimized: minimizedWindows > 0 && minimizedWindows === windows.size,
      locked: power.locked, onBattery: power.onBattery,
      idleMs: now - power.lastInteraction,
      freeMemMB: Math.round(os.freemem() / 1048576),
      cpuPct: mainCpuPct(),
      activeTabCount: activeTabs,
      // Native media events include muted playback. CPU and a count of views
      // are not evidence of WebGL or animations. Chromium itself sees those.
      video: mediaActive, audible,
      loading,
      interacting: focused && (now - power.lastInteraction) < 15000,
    };
  }
  // Cheap main-process CPU percent; renderer demand is covered by the tab
  // signals above, and memSnapshot() (per-process metrics) stays inside the
  // sweep where it is already being paid for.
  function mainCpuPct() {
    try {
      const u = process.getCPUUsage(power._cpuPrev);
      power._cpuPrev = u;
      // percentCPUUsage is already a percentage (0-100+), matching
      // app.getAppMetrics()' cpu.percentCPUUsage used elsewhere here.
      return Math.max(0, Number(u && u.percentCPUUsage) || 0);
    } catch { return power.cpuPct || 0; }
  }
  function applyPowerPlan(reason) {
    const signals = powerSignals();
    const now = Date.now();
    const accelerated = adaptivePower.desiredTier(signals) === 'accelerated';
    if (accelerated || power.wasAccelerated) power.lastDemandAt = now;
    power.wasAccelerated = accelerated;
    const plan = adaptivePower.runtimePlan(signals, power.tier, now,
      { tierSince: power.tierSince, lastDemandAt: power.tier === 'accelerated' ? power.lastDemandAt : null }, BUDGETS);
    if (plan.gpuTier !== power.tier) {
      power.tier = plan.gpuTier;
      power.tierSince = now;
    }
    power.plan = plan;
    power.cpuPct = signals.cpuPct;
    if (plan.hideMinimizedViews) {
      for (const st of windows.values()) {
        try { if (st.win.isMinimized()) setWindowViewsVisible(st.id, false); } catch {}
      }
    }
    scheduleSweep(plan.sweepIntervalMs);
    return plan;
  }
  function scheduleSweep(delay) {
    // Focus/blur can re-evaluate the same cadence faster than its timeout.
    // Keep the admitted deadline so repeated signals cannot starve a sweep.
    if (power.timer?.delay === delay) return;
    if (power.timer) clearTimeout(power.timer.handle);
    if (process.env.DEX_TIMER_DEBUG) {
      console.log('[dex-timer] power sweep in ' + delay + 'ms');
    }
    const pending = { delay };
    pending.handle = setTimeout(() => {
      if (power.timer !== pending) return; // superseded by a cadence change
      power.timer = null;
      runPowerSweep().catch(() => {});
    }, delay);
    power.timer = pending;
    if (pending.handle.unref) pending.handle.unref();
  }
  async function runPowerSweep() {
    const plan = power.plan || applyPowerPlan('sweep');
    try {
      await sleepSweep(plan.idleSleepMs);
      await memorySweep();
    } finally {
      // Re-evaluation schedules the next tick even if a view closed mid-sweep.
      applyPowerPlan('sweep');
    }
  }
  function markInteraction() {
    power.lastInteraction = Date.now();
    applyPowerPlan('interaction');
  }
  function markWindowEvent() {
    applyPowerPlan('window');
  }
  function powerState() {
    return {
      tier: power.tier, tierSince: power.tierSince, plan: power.plan,
      signals: powerSignals(),
    };
  }
  // Power-source and OS-session transitions re-evaluate immediately.
  // createBrowser() runs after app ready, so powerMonitor is available here.
  try {
    const pm = require('electron').powerMonitor;
    pm.on('on-battery', () => { power.onBattery = true; applyPowerPlan('on-battery'); });
    pm.on('on-ac', () => { power.onBattery = false; applyPowerPlan('on-ac'); });
    pm.on('lock-screen', () => { power.locked = true; applyPowerPlan('lock'); });
    pm.on('unlock-screen', () => { power.locked = false; markInteraction(); });
    pm.on('resume', () => { markInteraction(); try { armTaskHeartbeat(); } catch {} });
  } catch {}
  // ---------- Focus Timer (Pomodoro) ----------
  // Single engine for all windows: one clock, one blocklist, one audible
  // target. Shells render it in the rail; ambient audio plays only for the
  // most recently focused window so two windows never double up.
  let lastAudioWin = null;
  const pomodoro = createPomodoro({
    profile,
    notify: (title, body) => {
      try { new Notification({ title: 'Dexerion Focus Timer', body: String(body || title || '') }).show(); } catch {}
    },
    onChange: (kind, pomoState) => {
      // Ticks are cheap targeted updates; full state + tab sweeps only run
      // on real transitions (start/pause/skip/config/phase end).
      for (const st of windows.values()) {
        if (st.win.isDestroyed()) continue;
        try { st.win.webContents.send('dex:pomodoro', { ...pomoState, audible: st.id === lastAudioWin }); } catch {}
      }
      if (kind === 'tick') return;
      refreshPomodoro();
      broadcastState();
      for (const st of windows.values()) {
        for (const t of st.tabs.values()) {
          try {
            const wc = t.view.webContents;
            if (!wc.isDestroyed() && (wc.getURL() || '').startsWith('dexerion://')) {
              wc.send('dex:pomodoro', pomoState);
            }
          } catch {}
        }
      }
    },
  });
  const dexiPomodoro = createDexiPomodoro(pomodoro);
  let popupWindows = new Set();
  // Opening context for allow-path windows (frame name / features / opener
  // URL), keyed by the opener's webContents; read by did-create-window.
  let popOpenCtx = new WeakMap();
  const suggestRequests = new Map(); // window ID -> latest request for address bar or New Tab
  const snipState = new Map(); // winId -> { view } snip overlay as an in-window WebContentsView (declared up here so layout() can realign it)
  // Report viewer: a card in the chat opens its document as an in-window child
  // view layered over the current tab (rail to sidebar), closed with its own ×.
  // Declared up here so layout() can realign it like the snip overlay.
  const reportOverlayState = new Map(); // winId -> { view, chatId, index } — report viewer overlay
  const siteOverlayState = new Map();   // winId -> { view, url, chatId, index } — the Focus preview
  const inspectorWindows = new Map(); // inspector BrowserWindow -> winId (for the fallback's retry)
  const popupFsRestore = new WeakMap(); // popup BrowserWindow -> { maximized, bounds } while its content is element-fullscreen
  const downloadItems = new Map();
  const pendingDownloadDeletes = new Set();
  const downloadRemovals = new Set();
  const stagedDownloads = new Set();
  app.once('quit', () => {
    for (const stage of stagedDownloads) downloadRouting.discardStagedPdf(stage);
  });
  function cleanDownloadStage(stage, attempts = 20) {
    if (downloadRouting.discardStagedPdf(stage) || attempts === 0) {
      stagedDownloads.delete(stage);
      return;
    }
    // The native done event can precede Chromium releasing the working file.
    setTimeout(() => cleanDownloadStage(stage, attempts - 1), 100).unref();
  }

  const ses = sessionModule.session.defaultSession;

  const nativeShellUrl = pathToFileURL(path.join(__dirname, '../renderer/shell.html')).href;
  const snipPage = pathToFileURL(path.join(__dirname, '../renderer/snip.html')).href;
  const contextMenuUrl = pathToFileURL(path.join(__dirname, '../renderer/ctxmenu.html')).href;
  const suggestUrl = pathToFileURL(path.join(__dirname, '../renderer/suggest.html')).href;
  const localUiPages = new WeakMap();
  const pageWithoutQuery = (url) => String(url || '').split(/[?#]/, 1)[0];
  ipcMain.on('dex:local-ui-bridge', (event) => {
    const page = localUiPages.get(event.sender);
    const frame = event.senderFrame;
    event.returnValue = Boolean(page && frame && frame === event.sender.mainFrame &&
      pageWithoutQuery(frame.url) === page);
  });
  const debugNavigation = !app.isPackaged && process.env.DEX_DEBUG_NAVIGATION === '1'
    ? (stage, code) => console.warn('[dexerion:navigation]', stage, code || '')
    : null;
  const accountMediaPermissions = new Map();
  function mediaPermissionsFor(accountId) {
    if (!accountMediaPermissions.has(accountId)) {
      accountMediaPermissions.set(accountId, createMediaSitePermissions({
        read: () => getAccountMeta(accountId) ? profile.loadAccountMediaPermissions(accountId) : null,
        write: rows => Boolean(getAccountMeta(accountId) && profile.saveAccountMediaPermissions(accountId, rows)),
      }));
    }
    return accountMediaPermissions.get(accountId);
  }
  function protectBrowsingSession(session, accountId) {
    installSitePermissions(session, {
      mediaSitePermissions: mediaPermissionsFor(accountId),
      currentWindow(wc) {
        for (const st of windows.values()) {
          if (st.tabs.get(st.active)?.view?.webContents === wc && !st.win.isDestroyed()) return st.win;
        }
        for (const pop of popupWindows) if (!pop.isDestroyed() && pop.webContents === wc) return pop;
        return null;
      },
      isSnip(wc, requestedUrl) {
        if (requestedUrl !== snipPage || wc.getURL() !== snipPage) return false;
        for (const rec of snipState.values()) if (rec.view.webContents === wc) return true;
        return false;
      },
      async ask(win, from, action, { rememberMedia } = {}) {
        const { response } = await showBrowserDialog(win, {
          type: 'question', title: 'Site permission', message: from + ' wants to ' + action + '.',
          detail: rememberMedia
            ? 'Allow saves access for this site only. Deny keeps it blocked. You can reset saved access in Settings > Privacy.'
            : 'This choice expires when you reload, leave, or close this page.',
          useElementSizing: rememberMedia,
          buttons: ['Deny', 'Allow'], defaultId: 0, cancelId: 0,
        }, S.settings);
        return response === 1;
      },
    });
  }
  protectBrowsingSession(ses, 'default');

  // ---------- accounts ----------
  // Each Dexerion account gets its own Chromium session (persist partition),
  // so web logins (Gmail, Teams, …) and saved credentials stay isolated —
  // a new account really has nothing saved. The 'default' account uses the
  // shared default session.
  const accountCache = new Map(); // id -> { bookmarks, history, topSites, closedTabs, logins }
  const accountKeywords = new Map(); // loaded only from Settings or an explicit address prefix
  const accountPopupBlocks = new Map(); // lazy, separate from general profile writes
  const accountDownloadRules = new Map(); // loaded on first download or Settings visit
  const choosingDownloadFolder = new Set();
  const accountSessions = new Map(); // id -> session
  const accountTimers = new Map();
  const AVATAR_COLORS = ['#35c4ff', '#8b7bff', '#3ddc84', '#ffb020', '#ff6b9d', '#ff7a7a'];

  function listAccounts() { return S.accounts || []; }
  function getAccountMeta(id) { return listAccounts().find(a => a.id === id) || null; }
  function accData(id) {
    if (!accountCache.has(id)) accountCache.set(id, profile.loadAccountData(id));
    return accountCache.get(id);
  }
  function keywordsFor(id) {
    if (!accountKeywords.has(id)) {
      accountKeywords.set(id, { rules: readKeywordRules(profile.loadAccountKeywords(id)), revision: 0 });
    }
    return accountKeywords.get(id);
  }
  function addressKeyword(st, raw) {
    if (st.preview || st.private || typeof raw !== 'string' || !raw.trimStart().startsWith('!') ||
        !getAccountMeta(st.accountId)) return null;
    const { rules, revision } = keywordsFor(st.accountId);
    const shortcut = resolveKeywordInput(raw, rules);
    return shortcut && { ...shortcut, revision };
  }
  function popupBlocksFor(id) {
    if (!accountPopupBlocks.has(id)) accountPopupBlocks.set(id, popupBlockList(profile.loadAccountPopupBlocks(id)));
    return accountPopupBlocks.get(id);
  }
  function saveAcc(id, scope = 'full') {
    const pending = accountTimers.get(id);
    if (pending) clearTimeout(pending.timer);
    // A full save covers narrower mutations; otherwise keep both dirty
    // scopes without touching the remaining account stores.
    const scopes = pending?.scopes || new Set();
    scopes.add(scope);
    const timer = setTimeout(() => {
      accountTimers.delete(id);
      const data = accountCache.get(id);
      if (!data) return;
      if (scopes.has('full')) {
        profile.saveAccountData(id, data);
        return;
      }
      if (scopes.has('navigation')) profile.saveAccountData(id, data, { navigationOnly: true });
      if (scopes.has('bookmarks')) profile.saveAccountBookmarks(id, data.bookmarks);
    }, 400);
    accountTimers.set(id, { timer, scopes });
  }
  function flushAccounts() {
    let failed = 0;
    for (const [id, d] of accountCache) {
      if (!profile.saveAccountData(id, d)) failed += 1;
    }
    if (failed) console.warn('[dexerion] account save failed for ' + failed + ' account(s): ' + profile.lastError);
  }
  const cleanUaString = (ua) => String(ua || '').replace(/(?:Electron|Dexerion)\/\S+\s+/g, '').replace(/\s{2,}/g, ' ').trim();
  function sesFor(accountId) {
    const id = accountId || 'default';
    if (id === 'default') return ses;
    if (!accountSessions.has(id)) {
      const s = sessionModule.session.fromPartition('persist:dexacc-' + id);
      configureBrowserSession?.(s);
      protectBrowsingSession(s, id);
      accountSessions.set(id, s);
      // A fresh partition has no dexerion:// handler of its own; without this
      // every internal page in this account is an unknown scheme to Chromium,
      // which hands the URL to Windows instead of opening the page.
      installInternalProtocol(s);
      setupDownloadHandling(s, id);
      installBlockGuard(s);
      extensions.addSession(id, s).catch(() => {});
    }
    return accountSessions.get(id);
  }
  function sessKey(st) { return (st && st.accountId) || 'default'; }

  // Keep caption buttons in Electron's native Window Controls Overlay rather
  // than reimplementing window state, dragging, accessibility or Windows Snap
  // in the renderer. Opt out for desktops that need their own decorations.
  const customWindowFrame = ['win32', 'linux'].includes(process.platform)
    && !process.argv.includes('--native-titlebar') && !nativeTheme.shouldUseHighContrastColors;
  function captionStyle(mode) {
    // The bar and native buttons share the same row. An alpha-zero overlay
    // lets Windows/Linux draw their own controls over the current skin.
    return { height: Math.round(TOOLBAR_H * uiZoom.scale(S.settings.uiZoom)), color: 'rgba(0, 0, 0, 0)',
      symbolColor: mode === 'light' ? '#111111' : '#f2f2f2' };
  }

  function defaultChromeH() {
    // No extra caption strip: this is the same 52 px before shell measurement.
    return Math.round((TOOLBAR_H + (S.settings.showBookmarksBar ? BOOKMARKBAR_H : 0)) * uiZoom.scale(S.settings.uiZoom));
  }
  function chromeH(st) {
    // Shell reports its real measured chrome height (tabstrip + toolbar +
    // bookmark bar + banners); fallback to estimates until it does.
    return (st && st.chromeH) || defaultChromeH();
  }
  // Same idea for the vertical rail's width: measured by the shell, so a skin
  // (or any CSS change) that resizes the rail cannot leave the page misaligned.
  function railW(st) {
    return (st && st.railW) || Math.round(VERTICAL_RAIL * uiZoom.scale(S.settings.uiZoom));
  }

  // ---------- internal dexerion:// pages ----------
  // Theme → OS color scheme, so real websites following
  // prefers-color-scheme render in the matching mode too.
  function syncTheme() {
    try { nativeTheme.themeSource = S.settings.theme === 'light' ? 'light' : 'dark'; } catch {}
    if (customWindowFrame) {
      for (const st of windows.values()) {
        if (st.preview || st.win.isDestroyed()) continue;
        // A desktop may refuse an overlay update while closing or changing
        // its decorations. It must not prevent the browser chrome from repainting.
        try { st.win.setTitleBarOverlay(captionStyle(S.settings.theme)); } catch {}
      }
    }
  }
  // `protocol.handle` is per-session, and every non-default account gets its
  // own partition. Registering only on the default session left dexerion://
  // unhandled in those partitions, so Chromium handed the URL to the OS and
  // Windows showed "Get an app to open this 'dexerion' link" instead of
  // opening the page. Install it into every session we hand out.
  const protoSessions = new Set();
  // One in-memory registry of generated websites, served over dexsite://
  // (content-addressed hosts, byte-bounded LRU — see registerSiteArtifact).
  const siteRegistry = new Map();
  // The host behind each window's live site preview is pinned so an LRU sweep
  // can never pull the files out from under a frame that is showing them.
  const siteActiveHostByWin = new Map();
  // One-way renderer event for overlay chrome (button label/aria-pressed).
  // IPC reply shapes for dex:overlay-fullscreen* stay exactly as they were.
  const OVERLAY_FULLSCREEN_EVENT = 'dex:overlay-fullscreen-changed';
  // Content types for the files the `dexerion://assets` host serves. The
  // font entries are the ones that matter: a stylesheet's `@font-face` source
  // is ALWAYS fetched in CORS mode, and internal pages have an opaque origin,
  // so the browser rejects the response before it looks at the bytes unless
  // the response carries an allow-origin header AND a real font type.
  const ASSET_TYPES = {
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.wasm': 'application/wasm',
    '.pdf': 'application/pdf',
  };
  function assetType(file) {
    return ASSET_TYPES[path.extname(String(file || '')).toLowerCase()] || '';
  }
  // Internal pages are served with a Content-Security-Policy. They live on a
  // privileged origin - the preload bridge is attached to them - so the policy
  // is what stops a future mistake (a model-authored string reaching innerHTML,
  // say) from becoming script execution with the app's privileges.
  //
  // Each page carries its own inline script, so a per-response nonce is
  // generated and added to those <script> tags. A hash would break the next
  // edit to a page and 'unsafe-inline' would make the policy decorative.
  // The scheme is listed as a source rather than 'self' because that is the
  // narrower grant: 'self' would follow the document to whatever host it is
  // on, whereas `dexerion:` states that app assets are the only script source.
  function serveInternalPage(file) {
    let html = '';
    try { html = fs.readFileSync(file, 'utf8'); } catch {
      return new Response('Not found', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }
    html = uiZoom.decorateHtml(html, S.settings.uiZoom);
    const nonce = crypto.randomBytes(18).toString('base64');
    html = html.replace(/<script\b([^>]*)>/gi, (whole, attrs) => {
      if (/\ssrc\s*=/i.test(attrs)) return whole;   // an external script
      return '<script nonce="' + nonce + '"' + attrs + '>';
    });
    const csp = [
      "default-src 'none'",
      "script-src 'nonce-" + nonce + "' dexerion:",
      "style-src 'unsafe-inline' dexerion:",
      "img-src dexerion: data: blob:",
      "font-src dexerion:",
      "connect-src dexerion:",
      // The artifact viewer embeds a generated website as a dexsite:// frame.
      // Without this the frame falls back to default-src 'none' and the
      // preview is silently blank.
      "frame-src dexsite:",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "object-src 'none'",
    ].join('; ');
    return new Response(html, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': csp,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-cache',
      },
    });
  }
  function installInternalProtocol(sess) {
    if (!sess || protoSessions.has(sess)) return;
    protoSessions.add(sess);
    // dexsite://<host>/<path>: the virtual hosts behind the site preview.
    // The resolver is pure and unit-tested; this is only transport.
    sess.protocol.handle('dexsite', (req) => {
      let host = '';
      let pathname = '';
      try { const u = new URL(req.url); host = u.hostname; pathname = u.pathname; } catch { /* 404 below */ }
      const res = aiSiteHost.resolveSiteRequest(siteRegistry, host, pathname);
      return new Response(res.body, { status: res.status, headers: res.headers });
    });
    sess.protocol.handle('dexerion', (req) => {
      const u = new URL(req.url);
      if (u.hostname === 'assets') {
        // Subpaths are allowed (fonts/, design/, ocr/), but the resolved file
        // must stay inside the assets root — no traversal out of it.
        const root = path.join(__dirname, '../../assets');
        let rel = '';
        try { rel = decodeURIComponent(u.pathname || '').replace(/^\/+/, ''); } catch { rel = ''; }
        const file = path.normalize(path.join(root, rel));
        if (rel === '' || (file !== root && !file.startsWith(root + path.sep))) {
          return new Response('', { status: 404 });
        }
        // The raw file response is not usable by the pages: fonts are fetched
        // in CORS mode and the internal pages have an opaque origin, so every
        // @font-face was rejected ("blocked by CORS policy") and the whole
        // type layer silently fell back to the system stack. Serve the file
        // with an explicit allow-origin, an explicit content-type and
        // nosniff, and turn a missing file into a real 404 instead of an
        // unhandled rejection from net.fetch.
        return net.fetch('file://' + file.replace(/\\/g, '/')).then((res) => {
          const headers = new Headers(res.headers);
          headers.set('access-control-allow-origin', '*');
          headers.set('x-content-type-options', 'nosniff');
          headers.set('cache-control', 'no-cache');
          const type = assetType(file);
          if (type) headers.set('content-type', type);
          return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
        }).catch(() => new Response('Not found', {
          status: 404,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        }));
      }
      // account avatars live in the profile dir, named by account id
      if (u.hostname === 'avatar') {
        const id = String(u.pathname || '').replace(/^\/+/, '').replace(/[^A-Za-z0-9_-]/g, '');
        const file = path.join(profile.dir, 'avatar-' + id + '.png');
        return net.fetch('file://' + file.replace(/\\/g, '/'));
      }
      const page = u.hostname || 'newtab';
      if (page === 'reader') {
        const article = readerPages.get(u.pathname.slice(1));
        if (!article || article.session !== sess) return new Response('Reader view has expired. Return to the original article and reopen Reader view.', { status: 404 });
        return new Response(parity.readerPage(article.reader, readerAppearanceFor(article.accountId), readerSystemDark), {
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          },
        });
      }
      const map = {
        newtab: 'newtab.html', welcome: 'welcome.html', onboarding: 'onboarding.html', settings: 'settings.html', history: 'history.html',
        bookmarks: 'bookmarks.html', downloads: 'downloads.html', extensions: 'extensions.html',
        'task-references': 'task-references.html',
        accounts: 'accounts.html', blocked: 'blocked.html',
        inspector: 'inspector-fallback.html',
        connecting: 'connecting.html', offline: 'offline.html',
        report: 'report.html', files: 'files.html',
        artifact: u.searchParams.get('edit') === '1' ? 'site-editor.html' : 'artifact.html', privacy: 'privacy.html', reading: 'reading.html',
        sessions: 'sessions.html', 'recently-closed': 'recently-closed.html',
      };
      const file = map[page] || 'newtab.html';
      return serveInternalPage(path.join(__dirname, '../renderer/pages', file));
    });
  }
  function registerInternalProtocol() {
    installInternalProtocol(ses);
    installBlockGuard(ses);
  }

  // ---------- site blocking during work phases ----------
  // Enforced at the Chromium session level (one listener per partition), so
  // every navigation path — omnibox, links, redirects, refresh, window.open,
  // JS location changes — is covered, in every tab and account.
  // Main-frame only: a blocked page's own subresources are not filtered.
  const guardedSessions = new Set();
  const mainFrameResponses = require('./main-frame-responses').createMainFrameResponses();
  const firstNoDocument = require('./first-no-document').createFirstNoDocument(mainFrameResponses);
  const websiteZoom = require('./website-zoom').createWebsiteZoom({
    responses: mainFrameResponses, accountDir: id => profile.accountDir(id), writeJsonAtomic,
    uiSizing: () => S.settings.uiZoom, isAccount: id => Boolean(getAccountMeta(id)),
  });
  const autoplayPreloads = new Map();
  let autoplayPolicy = autoplay.compileAutoplay(S.settings);
  function setAutoplayPreload(sess) {
    const registration = autoplayPreloads.get(sess);
    if (autoplayPolicy.needed && !registration) {
      autoplayPreloads.set(sess, sess.registerPreloadScript({
        type: 'frame', filePath: path.join(__dirname, 'autoplay-preload.js'),
      }));
    } else if (!autoplayPolicy.needed && registration) {
      sess.unregisterPreloadScript(registration);
      autoplayPreloads.delete(sess);
    }
  }
  function syncAutoplayPolicy() {
    autoplayPolicy = autoplay.compileAutoplay(S.settings);
    for (const sess of guardedSessions) setAutoplayPreload(sess);
  }
  // The opted-in preload asks once at document start, before site scripts.
  // Only the committed top frame's own URL may select its playback rule;
  // no caller-supplied origin, file IO, preference data or page API.
  ipcMain.on('dex:autoplay-document-policy', e => {
    const frame = frameOf(e);
    // Setting returnValue sends the reply immediately. Compute before assigning;
    // a later assignment can't replace the fallback value.
    e.returnValue = Boolean(frame &&
      autoplayPreloads.has(e.sender.session) && autoplayPolicy.holds(frame.url));
  });
  const readerPages = new Map();
  const accountReaderAppearance = new Map();
  function readerAppearanceFor(accountId) {
    if (!accountReaderAppearance.has(accountId)) {
      accountReaderAppearance.set(accountId, readerStyle.readerAppearance(profile.loadAccountReaderAppearance(accountId)));
    }
    return accountReaderAppearance.get(accountId);
  }
  let readerScript;
  let blockedTrackers = 0;
  function blockedUrl(intended, info) {
    const q = new URLSearchParams({
      url: String(intended || '').slice(0, 2048),
      host: (info && info.host) || '',
      tone: 'work',
    });
    return 'dexerion://blocked?' + q.toString();
  }
  function pomoBlocked(url) {
    try { return pomodoro.blocks(url); } catch { return false; }
  }
  function installBlockGuard(sess) {
    if (!sess || guardedSessions.has(sess)) return;
    guardedSessions.add(sess);
    try { setAutoplayPreload(sess); }
    catch (err) { console.warn('[dexerion] could not install autoplay preference:', err.message); }
    try {
      sess.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, cb) => {
        try {
          if (details.resourceType === 'mainFrame') {
            const wc = details.webContents || (details.webContentsId && electronWebContents.fromId(details.webContentsId));
            if (wc) advanceTabIdentifier(wc, 'request', details.url, details);
            if (pomoBlocked(details.url)) return cb({ redirectURL: blockedUrl(details.url, pomodoro.blockInfo(details.url)) });
            const upgrade = S.settings.httpsOnly && parity.httpsUpgrade(details.url, S.settings.httpsExceptions);
            if (upgrade) return cb(details.method && !['GET', 'HEAD'].includes(details.method)
              ? { cancel: true } : { redirectURL: upgrade });
            if (wc) {
              firstNoDocument.allowedRequest(wc, details);
              websiteZoom.allowedRequest(wc, details);
            }
          } else if (S.settings.trackingMode !== 'off') {
            const pageUrl = details.frame?.top?.url || details.webContents?.getURL() || details.initiatorOrigin || details.referrer;
            if (parity.trackingDecision({ ...details, pageUrl }, S.settings)) {
              blockedTrackers++;
              return cb({ cancel: true });
            }
          }
          return cb({});
        } catch (err) { /* fall through to allow, never wedge navigation */ }
        cb({});
      });
      // This normal session already uses Electron's native request policy.
      // A response observer must never change which sessions use that routing.
      mainFrameResponses.enable(sess);
    } catch (e) { console.warn('[dexerion] block guard failed to install:', e.message); }
  }
  // Re-check every open tab after a timer transition: block newly disallowed
  // pages and restore tabs parked on the block page once work ends.
  function refreshPomodoro() {
    for (const st of windows.values()) {
      for (const t of st.tabs.values()) {
        let wc; try { wc = t.view.webContents; } catch { continue; }
        if (!wc || wc.isDestroyed()) continue;
        const url = wc.getURL() || t.url || '';
        if (url.startsWith('dexerion://blocked')) {
          let target = '';
          try { target = new URL(url).searchParams.get('url') || ''; } catch {}
          if (target && !pomoBlocked(target)) wc.loadURL(target).catch(() => {});
        } else if (pomoBlocked(url)) {
          wc.loadURL(blockedUrl(url, pomodoro.blockInfo(url))).catch(() => {});
        }
      }
    }
  }

  function resolveInput(input) {
    const t = String(input || '').trim();
    if (!t) return 'dexerion://newtab';
    if (/^dexerion:\/\//i.test(t)) return t;
    // about: URLs are documents, not search terms. Missing this turned every
    // blank navigation (about:blank links/popups) into a search for the text
    // "about:blank" instead of the page the site asked for.
    if (/^about:/i.test(t)) return t;
    if (/^[a-z]+:\/\//i.test(t)) return t;
    if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(t) && !t.includes(' ')) return 'https://' + t;
    const engines = { ...SEARCH_ENGINES };
    const key = S.settings.searchEngine in engines ? S.settings.searchEngine : 'google';
    const tpl = key === 'custom' ? S.settings.customSearchUrl : engines[key].url;
    return tpl.replace('%s', encodeURIComponent(t));
  }

  // Private browsing does not register with the normal windows or profile.
  // Delay loading the implementation and allocating a session until requested.
  let privateWindows;
  function newPrivateWindow() {
    if (!privateWindows) {
      privateWindows = require('./private-window').createPrivateWindows(() => ({
        ...appearancePatch(S.settings), searchEngine: S.settings.searchEngine, uiZoom: uiZoom.level(S.settings.uiZoom),
      }));
    }
    return privateWindows.open();
  }

  // ---------- windows (each window belongs to one account) ----------
  function newWindow(urls, accountId, saved, opts = {}) {
    const id = ++winSeq;
    const aid = (accountId && getAccountMeta(accountId)) ? accountId : (S.defaultAccountId || 'default');
    sesFor(aid); // ensure partition + extensions before tabs exist
    const mode = opts.mode || S.settings.theme || 'dark';
    const win = new BrowserWindow({
      width: opts.width || 1280, height: opts.height || 860,
      ...(Number.isFinite(opts.x) ? { x: Math.round(opts.x) } : {}),
      ...(Number.isFinite(opts.y) ? { y: Math.round(opts.y) } : {}),
      title: BRAND.name,
      ...(customWindowFrame ? { titleBarStyle: 'hidden', titleBarOverlay: captionStyle(mode) } : {}),
      autoHideMenuBar: true,
      icon: APP_ICON,
      backgroundColor: mode === 'light' ? '#f6f6f4' : '#0a0a0c',
      webPreferences: {
        preload: path.join(__dirname, '../../preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
        // Video fullscreen in a tab must never resize the window behind our
        // back (the built-in behaviour fullscreened the window and failed to
        // restore it, leaving it borderless with no taskbar until force-closed).
        // enterHtmlFullscreen/exitHtmlFullscreen own the window transitions.
        disableHtmlFullscreenWindowResize: true,
      },
    });
    localUiPages.set(win.webContents, nativeShellUrl);
    opts.traceRestore?.('allocated');
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.loadFile(
      path.join(__dirname, '../renderer/shell.html'),
      (() => {
        const query = {};
        if (uiZoom.level(S.settings.uiZoom) !== uiZoom.DEFAULT_LEVEL) query.uiZoom = String(S.settings.uiZoom);
        if (opts.skin) { query.skin = opts.skin; query.mode = opts.mode || mode; }
        // Design review for the AI panel layouts: --ai-layout=a|b|c opens
        // every window with that variant (see --preview-skins precedent).
        const flag = String((process.argv.find(a => String(a).startsWith('--ai-layout=')) || '').split('=')[1] || '');
        if (flag === 'a' || flag === 'b' || flag === 'c') query['ai-layout'] = flag;
        return Object.keys(query).length ? { query } : undefined;
      })(),
    );
    const savedTabs = saved && Array.isArray(saved.tabs) && saved.tabs.length ? saved.tabs : null;
    const state = { id, win, accountId: aid, tabs: new Map(), order: [], active: null, groups: new Map(), aiOpen: false, aiRequestId: null, aiRequestChatId: null, memNotice: null, memNoticeMutedUntil: 0, preview: Boolean(opts.preview), skin: opts.skin || '', inspector: { open: false, dock: 'bottom', tabId: null, win: null }, htmlFullscreen: false, htmlFullscreenTab: null, fsRestore: null, fsHealTimer: null, commandPaletteOpen: false, optionsMenu: null, previewMode: opts.skin ? mode : null };
    const workspaceRestore = workspaceTabs.readWorkspaces(saved);
    state.workspaces = workspaceRestore.workspaces;
    state.split = null; // Presentation-only; never persisted or restored.
    state.activeWorkspace = workspaceRestore.activeWorkspace;
    // The native window can be closed before its shell finishes and creates
    // the saved tabs. Keep that session row until the view has been rebuilt.
    if (savedTabs || (Array.isArray(saved?.workspaces) && saved.workspaces.length > 1)) state.pendingRestore = {
      accountId: aid,
      tabs: savedTabs || [],
      activeIndex: Number.isInteger(saved.activeIndex) ? saved.activeIndex : (savedTabs?.length || 0) - 1,
      activeWorkspace: saved.activeWorkspace,
      workspaces: saved.workspaces,
      groups: Array.isArray(saved.groups) ? saved.groups : [],
    };
    windows.set(id, state);
    if (opts.startup) pendingStartup = { id, accountId: aid, ...opts.startup };
    watchOptionsMenuKeys(state, win.webContents);
    win.on('resize', () => { clearSizingPreview(state, null, false); layoutSoon(id); });
    // A fullscreen transition resizes the window: re-layout so the tab view
    // tracks the new content area. Also heals the reverse case — the OS window
    // left fullscreen on its own while the html-fullscreen flag was still set.
    // Native Windows fullscreen may not send an overlay geometry update.
    const notifyWindowFullscreen = (on = win.isFullScreen()) => {
      if (customWindowFrame && !win.webContents.isDestroyed()) {
        win.webContents.send('dex:window-fullscreen', on);
      }
    };
    const onWindowFullscreen = on => {
      // Electron 44 emits this event before updating isFullScreen() on Windows.
      notifyWindowFullscreen(on);
      closeOptionsMenu(state);
      closeSuggest(id);
      layoutSoon(id);
    };
    win.on('enter-full-screen', () => onWindowFullscreen(true));
    win.on('leave-full-screen', () => onWindowFullscreen(false));
    win.on('focus', () => {
      lastAudioWin = id;
      markInteraction();
      const snip = snipState.get(id);
      if (snip && !snip.recording) { try { positionSnip(state, snip, true); } catch {} }
    });
    win.on('blur', () => {
      markWindowEvent();
      closeOptionsMenu(state);
      // Windows may deliver blur and the corresponding activation together
      // during native child view creation. Check the top-level state before
      // closing the focused input's list, without losing real app-switch blur.
      setImmediate(() => {
        if (!win.isDestroyed() && !win.isFocused()) {
          clearSizingPreview(state);
          closeSuggest(id);
        }
      });
    });
    win.on('minimize', () => { if (state.sizingPreview) clearSizingPreview(state, null, false); clearTabIdentifier(state.tabs.get(state.active)?.view?.webContents); clearCredentialChoice(state); closeSuggest(id); closeOptionsMenu(state); markWindowEvent(); try { setWindowViewsVisible(id, false); } catch {} });
    win.on('restore', () => { markInteraction(); try { setWindowViewsVisible(id, true); } catch {} });
    win.on('show', () => { markInteraction(); try { setWindowViewsVisible(id, true); } catch {} });
    win.on('close', () => { try { persistAll(); } catch {} });
    win.on('closed', () => {
      if (state.sizingPreview) clearSizingPreview(state, null, false);
      clearCredentialChoice(state, null, false);
      clearCredentialPrompt(state, null, false);
      nowPlaying.setVisible(state, false);
      closeOptionsMenu(state);
      // Dispose overlays and drop their sender records with the window.
      clearTimeout(state.fsHealTimer);
      closeSuggest(id);
      disposeSuggestView(state);
      try {
        const sn = snipState.get(id);
        if (sn) { snipState.delete(id); destroySnipView(state, sn); }
      } catch {}
      try {
        const rv = reportOverlayState.get(id);
        if (rv) { try { rv.view.webContents.close(); } catch {} reportOverlayState.delete(id); }
        const sv = siteOverlayState.get(id);
        if (sv) { try { sv.view.webContents.close(); } catch {} siteOverlayState.delete(id); }
      } catch {}
      // A closed window's preview no longer needs its host pinned.
      const pinnedId = siteActiveHostByWin.get(id);
      if (pinnedId) {
        try { aiSiteHost.setSiteRegistryPin(siteRegistry, pinnedId, false); } catch {}
        siteActiveHostByWin.delete(id);
      }
      if (agentInstance) { try { agentRef().windowClosed(id); } catch {} } // agent runs bound here halt
      if (searchInstance) { try { searchRef().releaseWindow(id); } catch {} } // AI search runs + work tabs halt
      // Offline waits run on per-tab 250ms/2s timers: stop them with the
      // window so a closed window can never leave probes firing forever.
      try {
        const st = windows.get(id);
        if (st) for (const t of st.tabs.values()) { try { clearNet(t); } catch {} }
      } catch {}
      // A quit closes every window back-to-back (menu Quit, "X" on each
      // window, WM_CLOSE). Keep this window's row in the saved session for a
      // short grace so relaunching restores everything; a window closed while
      // the app keeps running drops out once the grace lapses. Deleting the
      // row here let the debounced persist shrink the session mid-quit to
      // only the last window closed (see pendingRows in the persistence
      // section).
      try {
        const st = windows.get(id);
        if (st && !st.preview && getAccountMeta(st.accountId)) { pendingRows.set(id, snapshotRow(st)); scheduleSessionShrink(); }
      } catch {}
      clearSkillAsks(id);
      windows.delete(id);
      // BrowserWindow owns the shell, but tab views (including detached ones)
      // need explicit disposal. Snapshot before any destroyed callback re-enters.
      // The window has already closed, so do not ask pages to veto again.
      for (const tab of [...state.tabs.values()]) {
        try {
          const wc = tab.view?.webContents;
          if (wc && !wc.isDestroyed()) wc.close();
        } catch {} // Continue releasing other tabs if one view is gone.
      }
      if (pendingStartup?.id === id) finishStartup();
    });
    win.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if ((_event.isMainFrame ?? mainFrame) && !(_event.isSameDocument ?? inPlace)) nowPlaying.setVisible(state, false);
      if (!mainFrame || inPlace) return;
      closeOptionsMenu(state);
      state.commandPalettePending = state.commandPaletteInvoker = null;
      if (state.commandPaletteOpen) {
        state.commandPaletteOpen = false;
        layout(id);
      }
    });
    win.webContents.on('did-finish-load', () => {
      notifyWindowFullscreen();
      pushState(id);
      // A shell that (re)loaded while a tab was video-fullscreen has no chrome
      // state yet: replay the flag so the chrome stays out of the video's way.
      const st = windows.get(id);
      if (st && st.htmlFullscreen) sendHtmlFullscreen(st, true);
      if (st?.artifactPreviewCoversChat) syncArtifactPreviewCoverage(st, false, true);
    });
    // Multi-page previews: an in-frame navigation inside a served site (a
    // link click, or the frame's own back/forward) tells the shell which page
    // is showing, so the preview bar's page switcher and label stay true to
    // what the person sees. Best effort by design: a dropped event costs the
    // chrome a stale marker, never the preview itself.
    win.webContents.on('did-frame-navigate', (event, url, httpCode, httpStatus, isMainFrame) => {
      try {
        if (isMainFrame) return;
        const raw = String(url || '');
        if (!/^dexsite:\/\//.test(raw)) return;
        const u = new URL(raw);
        let path = '';
        try { path = decodeURIComponent(String(u.pathname || '').replace(/^\/+/, '')); } catch { path = ''; }
        win.webContents.send('dex:site-nav', { host: u.hostname, path });
      } catch { /* the chrome just does not follow this navigation */ }
    });
    const list = savedTabs
      ? savedTabs.map(t => (t && t.url) || 'dexerion://newtab')
      : (urls && urls.length ? urls : ['dexerion://newtab']);
    // Defer tab creation until shell is ready.
    win.webContents.once('did-finish-load', () => {
      opts.traceRestore?.('shell-loaded');
      const savedIndex = Number.isInteger(saved?.activeIndex) ? saved.activeIndex : list.length - 1;
      const activeIndex = savedIndex >= 0 && savedIndex < list.length ? savedIndex : -1;
      // Restore metadata only. A workspace that has never been opened has
      // neither a native view nor a page renderer until a tab is selected.
      // Preview windows still load everything for their screenshots.
      const restored = list.map((url, i) => newTab(id, url, true, {
        lazy: !opts.preview, restoring: true, title: savedTabs?.[i]?.title,
        pinned: savedTabs?.[i]?.pinned === true,
        sidebarBookmarkUrl: savedTabs?.[i]?.sidebarBookmarkUrl,
        workspaceId: state.workspaces.has(savedTabs?.[i]?.workspaceId)
          ? savedTabs[i].workspaceId : (savedTabs ? workspaceTabs.DEFAULT_ID : state.activeWorkspace),
      }));
      for (const [workspace, index] of workspaceRestore.selection) {
        const tab = state.tabs.get(restored[index]);
        if (workspaceTabs.belongs(state, tab, workspace)) state.workspaces.get(workspace).lastTab = tab.id;
      }
      state.order = pinnedTabs.pinPrefix(state.order, state.tabs);
      // Restore tab groups (ids are session-local, so re-register them here
      // and re-attach members by position).
      if (saved && Array.isArray(saved.groups) && saved.groups.length) {
        for (const g of saved.groups) {
          if (g && g.id && !state.groups.has(g.id)) {
            state.groups.set(g.id, {
              id: g.id,
              name: String(g.name || '').slice(0, 40),
              color: GROUP_COLORS.includes(g.color) ? g.color : 'grey',
            });
          }
        }
        restored.forEach((tid, idx) => {
          const sv = savedTabs?.[idx];
          const t = state.tabs.get(tid);
          if (t && !t.pinned && sv?.groupId && state.groups.has(sv.groupId)) t.groupId = sv.groupId;
        });
        sweepGroups(state);
      }
      ensureWorkspaceTab(state, restored[activeIndex]);
      state.pendingRestore = null;
      state.readyForExternalLinks = true;
      const incoming = state.pendingExternalLinks;
      state.pendingExternalLinks = null;
      if (incoming?.length) {
        for (const url of incoming) appendExternalTab(state, url);
        showExternalWindow(state.win);
      }
      if (opts.traceRestore) {
        opts.traceRestore('session-applied');
        const active = state.tabs.get(state.active);
        const contents = active?.view?.webContents;
        const isBookmarkLibrary = url => /^dexerion:\/\/bookmarks(?:[/?#]|$)/.test(url || '');
        if (isBookmarkLibrary(active?.url) && contents && !contents.isDestroyed()) {
          opts.traceRestore('library-view');
          contents.once('did-finish-load', () => {
            if (isBookmarkLibrary(contents.getURL())) opts.traceRestore('library-loaded');
          });
        }
      }
      if (typeof opts.onReady === 'function') { try { opts.onReady(id); } catch {} }
      finishStartup();
    });
    return id;
  }

  function windowCount() { return windows.size; }
  function focusWindow(winId) {
    const st = windows.get(winId);
    if (!st) return false;
    try { st.win.show(); st.win.focus(); } catch { return false; }
    return true;
  }
  function closeWindow(winId) {
    const st = windows.get(winId);
    if (!st) return false;
    try { st.win.close(); } catch { return false; }
    return true;
  }
  // ---------- chrome skin preview (design review) ----------
  // Four interface identities, one window each, tiled over the work area. Every
  // window carries the SAME tab set, so the only thing that differs on screen is
  // the chrome itself. Each direction opens in the mode it was drawn for.
  const SKIN_DIRECTIONS = [
    { skin: 'machined', mode: 'dark' },
    { skin: 'vellum', mode: 'light' },
    { skin: 'halo', mode: 'dark' },
    { skin: 'riso', mode: 'light' },
  ];
  // What the Theme section in Settings can set. 'dexerion' is the shipped look
  // (no skin file at all), so the default chrome is never a stylesheet rebuild.
  const UI_SKINS = ['dexerion', ...SKIN_DIRECTIONS.map(d => d.skin)];
  function uiSkin() {
    const s = String((S.settings && S.settings.skin) || 'dexerion');
    return UI_SKINS.includes(s) ? s : 'dexerion';
  }
  const PREVIEW_GROUP = { id: 'gprev', name: 'Research', color: 'green' };
  const PREVIEW_TABS = [
    { url: 'dexerion://newtab', title: 'New Tab' },
    { url: 'https://example.com/', title: 'Example Domain' },
    { url: 'https://en.wikipedia.org/wiki/Risograph', title: 'Risograph' },
    { url: 'dexerion://settings', title: 'Settings', groupId: PREVIEW_GROUP.id },
    { url: 'dexerion://bookmarks', title: 'Bookmarks', groupId: PREVIEW_GROUP.id },
  ];
  function openSkinPreview({ solo = false } = {}) {
    const area = screen.getPrimaryDisplay().workArea;
    const cols = 2;
    const w = Math.max(720, Math.round(area.width / cols));
    const h = Math.max(520, Math.round(area.height / 2));
    const saved = solo ? null : { tabs: PREVIEW_TABS, groups: [PREVIEW_GROUP], activeIndex: 1 };
    const ids = SKIN_DIRECTIONS.map((d, i) => newWindow(null, undefined, saved, {
      skin: d.skin, mode: d.mode, preview: true,
      width: w, height: h,
      x: area.x + (i % cols) * w,
      y: area.y + Math.floor(i / cols) * h,
    }));
    // Report what actually opened: the window's OWN title only says "Dexerion —
    // <Skin>" if ?skin= reached the renderer and the skin stylesheet loaded.
    setTimeout(() => {
      for (const id of ids) {
        const st = windows.get(id);
        if (st) console.log('[skins] window ' + st.skin + ' :: ' + st.win.getTitle());
      }
    }, 3000);
    return ids;
  }
  // Design-review screenshots: one PNG per preview window showing the chrome as
  // rendered (the shell's own surface — tab views are separate native layers).
  // Used by `--capture-skins`; never on the normal startup path.
  async function capturePreviewShots(dir) {
    const out = [];
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
    for (const st of windows.values()) {
      if (!st.preview) continue;
      const file = path.join(dir, 'skin-' + (st.skin || st.id) + '.png');
      // The demo tabs are created on did-finish-load; shooting the strip before
      // then photographs an empty chrome.
      for (let i = 0; i < 30 && st.order.length < 5; i++) await new Promise((r) => setTimeout(r, 250));
      await new Promise((r) => setTimeout(r, 1200));
      // A window only has a compositor frame while it is on screen and front —
      // capturePage on a buried window fails with UnknownVizError.
      let last = null;
      for (let attempt = 0; attempt < 3 && !fs.existsSync(file); attempt++) {
        try {
          st.win.show();
          st.win.focus();
          await new Promise((r) => setTimeout(r, 900 + attempt * 700));
          const img = await st.win.webContents.capturePage();
          const png = img.toPNG();
          if (!png || !png.length) throw new Error('empty image');
          fs.writeFileSync(file, png);
          // Detail crop of the chrome itself: the full window is 2x2-tiled and
          // scales down badly when reviewed at small sizes.
          const b = st.win.getContentBounds();
          // In vertical-tabs mode the chrome runs down the left edge instead, so
          // the crop has to follow the orientation or it photographs the page.
          const vert = await st.win.webContents.executeJavaScript("document.body.classList.contains('vertical')").catch(() => false);
          const rect = vert
            ? { x: 0, y: 0, width: Math.min(320, b.width), height: b.height }
            : { x: 0, y: 0, width: b.width, height: 150 };
          const crop = await st.win.webContents.capturePage(rect);
          if (crop) fs.writeFileSync(file.replace(/\.png$/, vert ? '-rail.png' : '-strip.png'), crop.toPNG());
          out.push(file);
        } catch (e) { last = e; }
      }
      if (!fs.existsSync(file)) out.push('ERR ' + file + ': ' + (last && last.message));
    }
    // ...and one full window (chrome + page) showing the Theme picker, so the
    // settings page can be reviewed too. A WebContentsView has no capturable
    // surface of its own, so this goes through desktopCapturer and filters to
    // our own window by title.
    const host = [...windows.values()].find((st) => st.preview);
    if (host) {
      const file = path.join(dir, 'settings-theme.png');
      try {
        newTab(host.id, 'dexerion://settings', false);
        await new Promise((r) => setTimeout(r, 2600));
        const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1440, height: 960 } });
        const title = host.win.getTitle();
        const src = sources.find((s) => s.name === title) || sources.find((s) => s.name.indexOf(BRAND.name) >= 0);
        if (src && src.thumbnail && !src.thumbnail.isEmpty()) {
          fs.writeFileSync(file, src.thumbnail.toPNG());
          out.push(file);
        } else out.push('ERR ' + file + ': no window source');
      } catch (e) { out.push('ERR ' + file + ': ' + (e && e.message)); }
    }
    return out;
  }
  function focusedState() {
    const w = BrowserWindow.getFocusedWindow();
    for (const st of windows.values()) if (st.win === w) return st;
    return windows.values().next().value || null;
  }
  // The browser shell and its native child views have separate keyboard
  // ownership. Focusing the input DOM alone can paint a caret while the next
  // keystroke goes to a page or preview. This is a native menu action, never
  // a renderer IPC, and must not fall back to another browser window.
  function focusAddressBar(win) {
    const st = [...windows.values()].find(state => state.win === win);
    if (!st || st.preview || st.htmlFullscreen || st.commandPaletteOpen || snipState.has(st.id) ||
        reportOverlayState.get(st.id)?.fullscreen || siteOverlayState.get(st.id)?.fullscreen) return false;
    try {
      const stillOwnsWindow = () => windows.get(st.id) === st && !win.isDestroyed() &&
        win.isVisible() && !win.isMinimized() && win.isFocused() && BrowserWindow.getFocusedWindow() === win;
      if (!stillOwnsWindow()) return false;
      const shell = win.webContents;
      const frame = !shell.isDestroyed() && shell.mainFrame;
      if (!frame || pageWithoutQuery(frame.url) !== nativeShellUrl) return false;
      const stillOwnsShell = () => stillOwnsWindow() && !shell.isDestroyed() &&
        shell.mainFrame === frame && pageWithoutQuery(frame.url) === nativeShellUrl;
      closeOptionsMenu(st);
      // A resize may have sampled the formerly focused composer. The
      // explicit shortcut wins while still publishing the new layout.
      if (st.artifactFocusPending) syncArtifactPreviewCoverage(st);
      if (!stillOwnsShell()) return false;
      shell.focus();
      if (!stillOwnsShell()) return false;
      shell.send('dex:menu', 'focus-url');
      return true;
    } catch { return false; }
  }
  // Default-browser / "open with" entry: a link or .html file arriving via
  // CLI or second-instance lands in the focused window (or a new one).
  function showExternalWindow(win) {
    try {
      if (win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
      if (!win.isFocused()) win.focus();
    } catch { /* the window may close during native activation */ }
  }
  function appendExternalTab(st, url) {
    try { newTab(st.id, url, false); }
    catch (err) { console.warn('[dexerion] could not open an external tab:', err.message); }
  }
  function openExternalUrl(url, preferredWindowId) {
    if (!url) return;
    const focused = BrowserWindow.getFocusedWindow();
    const live = [...windows.values()].filter(st => !st.preview && !st.win.isDestroyed());
    const st = live.find(st => st.id === preferredWindowId) ||
      live.find(st => st.win === focused) || live.find(st => st.id === lastAudioWin) ||
      live.find(st => st.readyForExternalLinks) || live[0];
    if (!st) return newWindow([url]);
    if (!st.readyForExternalLinks) {
      const pending = st.pendingExternalLinks ||= [];
      if (pending.length < 100) pending.push(url);
      return;
    }
    appendExternalTab(st, url);
    showExternalWindow(st.win);
  }

  // ---------- tabs (WebContentsView per tab = real Chromium tab) ----------
  // Idle tabs get their renderer torn down; the entry keeps url/title/favicon
  // so waking is one click. The strip shows a zzz mark while they sleep.
  // Debloat V131-V180 lowers this from 5 minutes to 3 minutes; the A/B perf
  // harness can restore the legacy value with DEX_DEBLOAT_BASELINE=1.
  const SLEEP_IDLE_MS = BUDGETS.idleSleepMs;
  function createTabView(winId, tabId) {
    const st = windows.get(winId);
    const view = new WebContentsView({
      // Per-account partition isolates cookies/site data (Gmail, Teams…).
      // Preload gives dexerion:// pages the controlled window.dexerion API.
      // Untrusted https pages get the same object but every privileged
      // channel verifies the sender (see chromeSender/needChrome below).
      webPreferences: {
        partition: st.accountId === 'default' ? undefined : 'persist:dexacc-' + st.accountId,
        preload: path.join(__dirname, '../../preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
        // Video fullscreen in this tab must never resize the window behind our
        // back — the built-in behaviour fullscreened the window and failed to
        // restore it (borderless, no taskbar) until force-closed. The
        // enter/leave-html-full-screen handlers own the window transitions.
        disableHtmlFullscreenWindowResize: true,
      },
    });
    view.webContents.setWindowOpenHandler((details) => handleWindowOpen(winId, details, view.webContents));
    view.webContents.on('did-create-window', (pop, d) => {
      try { trackPopupWindow(windows.get(winId), pop, d && d.url, d, popOpenCtx.get(view.webContents)); } catch {}
    });
    try { view.webContents.setUserAgent(cleanUaString(view.webContents.getUserAgent())); } catch {}
    wireTabEvents(winId, tabId, view.webContents);
    // Extension storage bridge (chrome.storage.sync fallback): attach before
    // any navigation so content-script worlds are bridged as they are created.
    try { attachSyncBridge(view.webContents); } catch {}
    return view;
  }
  // Single choke point for every window.open / target=_blank / popup.
  // Links become tabs in the same window; only sign-in opens (isSignInOpen)
  // keep a separate window — they need a live window.opener and self-close.
  // Tab paths deny the default (the URL is opened as a Dexerion tab instead);
  // the popup path ALLOWS it so Chromium hands the opener a live Window
  // reference — denying while opening our own window leaves window.open() ===
  // null in the page, which is exactly what sites report as "popup blocked".
  function handleWindowOpen(winId, details, opener) {
    const st = windows.get(winId);
    const url = details?.url || 'about:blank';
    if (!st || !canOpenWebWindow(url)) return { action: 'deny' };
    let openerUrl = '';
    try { if (opener && !opener.isDestroyed()) openerUrl = opener.getURL(); }
    catch (error) { debugNavigation?.('popup opener unavailable', error.code); }
    if (!openerUrl) openerUrl = String((details && details.referrer) || '');
    const d = { ...(details || {}), openerUrl };
    const kind = classifyWindowOpen(d);
    if (kind === 'ignore') return { action: 'deny' };
    // The browser's top-level committed opener identifies this rule (even
    // when the open originates in an embedded frame). The target/referrer
    // is not a permission, and private/preview sessions do not inherit it.
    if (kind === 'popup' || kind === 'popup-hidden') {
      const session = st.accountId === 'default' ? ses : accountSessions.get(st.accountId);
      try {
        if (!st.preview && !st.private && getAccountMeta(st.accountId) && opener && !opener.isDestroyed() &&
            opener.session === session && blocksSeparatePopup(popupBlocksFor(st.accountId), kind, opener.mainFrame?.url)) {
          return { action: 'deny' };
        }
      } catch { /* spent opener or unavailable account data: keep the prior default */ }
    }
    if (kind === 'tab-background') {
      try { newTab(winId, url, true); } catch (error) { debugNavigation?.('background tab open', error.code); }
      return { action: 'deny' };
    }
    if (kind === 'tab-foreground') {
      try { newTab(winId, url, false); } catch (error) { debugNavigation?.('foreground tab open', error.code); }
      return { action: 'deny' };
    }
    try {
      const opts = popupOverrideOptions(st, details || {});
      // Blank pre-opens stay invisible: the opener keeps its live handle, and
      // the first real navigation is moved into a tab (wireHiddenPreopen);
      // a script that never navigates gets the window revealed instead.
      if (kind === 'popup-hidden') opts.show = false;
      // Hand the opening context to did-create-window so the pre-open wiring
      // can judge its first navigation like a fresh open would be judged.
      if (opener) { try { popOpenCtx.set(opener, { frameName: d.frameName, features: d.features, openerUrl }); } catch {} }
      return { action: 'allow', outlivesOpener: true, overrideBrowserWindowOptions: opts };
    } catch (e) {
      try { openPopup(st, details || {}); } catch {
        // A popup that fails to open must never wedge the opener: fall back
        // to the legacy behaviour (foreground tab) so the URL is reachable.
        try { newTab(winId, url, false); } catch (error) { debugNavigation?.('popup fallback', error.code); }
      }
      return { action: 'deny' };
    }
  }
  // Override options for Electron's allow path: same session/account,
  // preload and sizing as the manual fallback so behaviour matches.
  function popupOverrideOptions(st, details) {
    const parent = st && st.win && !st.win.isDestroyed() ? st.win : undefined;
    let parentBounds = null;
    try { if (parent) parentBounds = parent.getContentBounds(); } catch {}
    const bounds = buildPopupBounds(details && details.features, parentBounds);
    const accountId = (st && st.accountId) || 'default';
    const opts = {
      ...bounds,
      resizable: true,
      title: BRAND.name,
      autoHideMenuBar: true,
      icon: APP_ICON,
      backgroundColor: (S.settings.theme || 'dark') === 'light' ? '#f6f6f4' : '#0a0a0c',
      webPreferences: {
        partition: accountId === 'default' ? undefined : 'persist:dexacc-' + accountId,
        preload: path.join(__dirname, '../../preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
        // Same rule as tabs: a video fullscreen in a popup must never resize
        // the window behind our back (see enterHtmlFullscreen).
        disableHtmlFullscreenWindowResize: true,
      },
    };
    if (parent) opts.parent = parent;
    return opts;
  }
  // Electron fires this on the OPENER's webContents for every window created
  // via the allow path (including nested popups from a popup's contents).
  // Central tracking so allow-created windows get the same treatment the
  // manual fallback applied: nested-popup routing + shell notification.
  function trackPopupWindow(st, pop, targetUrl, created, openCtx) {
    if (!st || !pop) return pop;
    popupWindows.add(pop);
    pop.on('closed', () => popupWindows.delete(pop));
    // A video (or any element) going fullscreen in a popup gets the same
    // ownership pattern as tabs, minus the shell chrome (a popup has none to
    // hide): the window transitions below, never Electron's built-in resize.
    try {
      pop.webContents.on('enter-html-full-screen', () => {
        try {
          if (pop.isDestroyed()) return;
          if (!popupFsRestore.has(pop)) {
            let maximized = false, bounds = null;
            try { maximized = pop.isMaximized(); } catch {}
            try { if (!maximized) bounds = pop.getNormalBounds ? pop.getNormalBounds() : pop.getBounds(); } catch {}
            popupFsRestore.set(pop, { maximized, bounds });
          }
          if (!pop.isFullScreen()) pop.setFullScreen(true);
        } catch {}
      });
      pop.webContents.on('leave-html-full-screen', () => {
        try {
          if (pop.isDestroyed()) return;
          const r = popupFsRestore.get(pop) || { maximized: false, bounds: null };
          popupFsRestore.delete(pop);
          if (pop.isFullScreen()) pop.setFullScreen(false);
          if (r.maximized) {
            if (!pop.isMaximized()) pop.maximize();
          } else if (r.bounds) {
            restoreWindowBounds(pop, r.bounds);
          }
        } catch {}
      });
    } catch {}
    // Extension pages can open here too (and content scripts match by URL in
    // any frame), so bridge storage the same way tabs and popups are bridged.
    try { attachSyncBridge(pop.webContents); } catch {}
    const guard = (event) => {
      if (event.isMainFrame !== false && !canOpenWebWindow(event.url)) event.preventDefault();
    };
    pop.webContents.on('will-frame-navigate', guard);
    pop.webContents.on('will-redirect', guard);
    // Nested popups (a popup opening its own popup) behave the same way.
    try {
      pop.webContents.setWindowOpenHandler((nested) => handleWindowOpen(st.id, nested, pop.webContents));
      pop.webContents.on('did-create-window', (child, d) => trackPopupWindow(st, child, d && d.url, d, popOpenCtx.get(pop.webContents)));
    } catch {}
    try { st.win.webContents.send('dex:popup-opened', { url: String(targetUrl || '') }); } catch {}
    try { wireHiddenPreopen(st, pop, created, openCtx); } catch {}
    return pop;
  }
  // Hidden blank pre-opens (handleWindowOpen's 'popup-hidden', created with
  // show:false — see did-create-window's resolved options): the opener keeps
  // its live window.open() handle, and the first real navigation the script
  // performs moves into a foreground tab in the opener's window, so an
  // "Open with …" flow lands as a normal tab instead of a popup that can fail
  // to load. Scripts that fill the window without navigating (document.write /
  // messaging windows) get it revealed after a short grace — the pre-change
  // behaviour, only delayed.
  function wireHiddenPreopen(st, pop, created, openCtx) {
    if (!pop || pop.isDestroyed()) return;
    if (!created || !created.options || created.options.show !== false) return;
    const ctx = openCtx || {};
    // Judge the first navigation with the same policy as a fresh open, using
    // the details captured when the blank window was created (name, features,
    // opener). A Google page navigating to accounts.google.com stays internal
    // routing → tab; a third-party sign-in keeps its popup.
    const isSignInNav = (u) => isSignInOpen({ url: u, frameName: ctx.frameName, features: ctx.features, openerUrl: ctx.openerUrl });
    let converted = false;
    const convert = (url) => {
      const u = String(url || '');
      if (converted || !canOpenWebWindow(u) || pop.isDestroyed()) return;
      converted = true;
      try {
        if (st && st.win && !st.win.isDestroyed() && windows.has(st.id)) {
          newTab(st.id, u, false);
          try { pop.close(); } catch {}
          return;
        }
      } catch {}
      // No opener window to receive the tab: show the window and load it.
      try { pop.show(); pop.loadURL(u).catch(() => {}); } catch {}
    };
    try {
      pop.webContents.on('will-navigate', (e, url) => {
        const u = String(url || '');
        if (!u || /^about:blank$/i.test(u)) return;
        if (!canOpenWebWindow(u)) { e.preventDefault(); return; }
        // A sign-in navigation needs the live opener: show the window and let
        // it load as the popup the flow was built for (no conversion).
        if (isSignInNav(u)) {
          converted = true;
          try { pop.show(); } catch {}
          return;
        }
        try { e.preventDefault(); } catch {}
        convert(u);
      });
      // A navigation that raced the wiring still moves into a tab exactly once
      // (sign-in navigations keep their window instead).
      pop.webContents.on('did-navigate', (e, url) => {
        const u = String(url || '');
        if (!u || /^about:blank$/i.test(u)) return;
        if (isSignInNav(u)) { converted = true; try { pop.show(); } catch {} return; }
        convert(u);
      });
    } catch {}
    const revealT = setTimeout(() => {
      if (converted) return;
      try { if (!pop.isDestroyed()) pop.show(); } catch {}
    }, 2500);
    pop.on('closed', () => { clearTimeout(revealT); });
  }
  // Generic web popup: separate child BrowserWindow in the OPENER's session
  // (cookies/logins follow the account), tracked in popupWindows (never in
  // windows/tabs, so session-restore, layout and pushState are untouched).
  // Manual fallback for when the allow path cannot be used; the primary
  // popup path returns allow + overrideBrowserWindowOptions so the opener
  // keeps a live window.open() reference (see handleWindowOpen).
  function openPopup(st, details) {
    const rawUrl = (details && details.url) || 'about:blank';
    const target = /^about:blank/i.test(String(rawUrl).trim()) ? 'about:blank' : resolveInput(rawUrl);
    const opts = popupOverrideOptions(st, details || {});
    const parent = opts.parent;
    const pop = new BrowserWindow(opts);
    trackPopupWindow(st, pop, target);
    void parent;
    try { pop.loadURL(target).catch(() => {}); } catch {}
    return pop;
  }
  function loadExplicitTabAddress(st, tab, target) {
    const wc = tab.view.webContents;
    const attempt = !st.preview && !st.private ? firstNoDocument.begin(wc, target) : null;
    let load;
    try { load = wc.loadURL(target); }
    catch (error) {
      debugNavigation?.('explicit load start', error.code);
      firstNoDocument.finish(wc, attempt, false);
      return false;
    }
    void load.then(
      () => firstNoDocument.finish(wc, attempt, false),
      (error) => {
        debugNavigation?.('explicit load rejected', error.code);
        const retry = firstNoDocument.finish(wc, attempt, true);
        if (!retry || st.win.isDestroyed() || st.tabs.get(tab.id) !== tab || tab.view?.webContents !== wc || tab.failure) return;
        // This is a server response with no document, not a network failure.
        // After settling, expose only the notice; don't persist the retry target.
        tabPatch(st.id, tab.id, { url: '', failure: { kind: 'no-document', target: retry }, loading: false, stalledNavigation: false });
      },
    );
    return true;
  }
  function newTab(winId, url, background, opts = {}) {
    const st = windows.get(winId); if (!st) return null;
    const tabId = 't' + (++tabSeq);
    const target = resolveInput(url || 'dexerion://newtab');
    const lazy = Boolean(opts.lazy);
    const view = lazy ? null : createTabView(winId, tabId);
    const workspaceId = st.workspaces.has(opts.workspaceId) ? opts.workspaceId : st.activeWorkspace;
    st.tabs.set(tabId, {
      id: tabId, view, url: target, title: typeof opts.title === 'string' && opts.title ? opts.title : (lazy ? target : 'New Tab'),
      loading: !lazy, groupId: null, pinned: Boolean(opts.pinned), workspaceId,
      lazy, pendingUrl: lazy ? target : null, sleeping: false, lastActive: Date.now(),
      ...(opts.pinned && parity.webUrl(opts.sidebarBookmarkUrl) ? { sidebarBookmarkUrl:opts.sidebarBookmarkUrl } : {}),
    });
    st.order.push(tabId);
    if (opts.pinned && !opts.restoring) st.order = pinnedTabs.pinPrefix(st.order, st.tabs);
    if (view) {
      view.setVisible(false);
      if (opts.explicitAddress) loadExplicitTabAddress(st, st.tabs.get(tabId), target);
      else view.webContents.loadURL(target).catch(error => debugNavigation?.('new tab load rejected', error.code));
    }
    if (opts.restoring) return tabId;
    if (!background) activateTab(winId, tabId);
    else {
      layout(winId);
      pushState(winId);
      nowPlaying.sync(st);
    }
    return tabId;
  }

  function activateTab(winId, tabId) {
    const st = windows.get(winId); if (!st || !workspaceTabs.belongs(st, st.tabs.get(tabId))) return;
    if (st.split && !st.split.includes(tabId)) clearSplit(st, tabId);
    // Switching away from the video-fullscreen tab drops fullscreen first (like
    // Chrome): the outgoing tab's element exits and the window/chrome restore
    // before the next tab takes the view slot.
    if (st.htmlFullscreen && st.htmlFullscreenTab && st.htmlFullscreenTab !== tabId) {
      const prev = st.tabs.get(st.htmlFullscreenTab);
      if (prev && prev.view && !prev.view.webContents.isDestroyed()) {
        try { prev.view.webContents.executeJavaScript('document.exitFullscreen()', true).catch(() => {}); } catch {}
      }
      exitHtmlFullscreen(winId);
    }
    if (st.active !== tabId) {
      st.commandPalettePending = st.commandPaletteInvoker = null;
      clearTabCredentials(st, st.tabs.get(st.active)?.view?.webContents);
      closeSuggest(winId);
      closeOptionsMenu(st);
      try { st.tabs.get(st.active)?.view?.webContents.stopFindInPage('clearSelection'); } catch {}
    }
    const cur = st.tabs.get(tabId);
    let needLoad = false;
    if (cur) {
      cur.lastActive = Date.now();
      if (cur.view) sleepGuard.invalidate(cur.view.webContents);
      // Waking a slept tab recreates its view; it still needs its page loaded.
      if (!cur.view) { wakeTab(winId, tabId, false); needLoad = true; }
    }
    for (const [id, t] of st.tabs) {
      if (id !== tabId && !st.split?.includes(id) && t.view) detachView(winId, t.view);
    }
    st.active = tabId;
    st.workspaces.get(st.activeWorkspace).lastTab = tabId;
    layout(winId);
    // First activation of a lazily restored tab actually loads it.
    if (cur && cur.lazy) {
      cur.lazy = false;
      cur.sleeping = false;
      const u = cur.pendingUrl || cur.url;
      delete cur.pendingUrl;
      cur.loading = true;
      try { cur.view.webContents.loadURL(u).catch(error => debugNavigation?.('restored tab load rejected', error.code)); }
      catch (error) { debugNavigation?.('restored tab load start', error.code); }
    } else if (cur && needLoad && cur.view && !cur.failure) {
      cur.loading = true;
      try { cur.view.webContents.loadURL(cur.url).catch(error => debugNavigation?.('woken tab load rejected', error.code)); }
      catch (error) { debugNavigation?.('woken tab load start', error.code); }
    }
    nowPlaying.sync(st);
    pushState(winId);
  }

  // Recreate a slept tab's view (no navigation yet — callers load after).
  function wakeTab(winId, tabId, notify = true) {
    const st = windows.get(winId);
    const t = st && st.tabs.get(tabId);
    if (!t || t.view || !workspaceTabs.belongs(st, t)) return t;
    const view = createTabView(winId, tabId);
    t.view = view;
    t.sleeping = false;
    view.setVisible(false);
    if (notify) {
      layout(winId);
      pushState(winId);
      nowPlaying.sync(st);
    }
    return t;
  }

  // A positive answer belongs only to this view and document. Navigation,
  // input, tab activation or a renderer replacement invalidates the answer.
  // Missing preload, busy/detached renderers and child frames all fail closed.
  function sleepDecision(st, t, idle) {
    let audible;
    try { audible = Boolean(t.view && t.view.webContents.isCurrentlyAudible()); } catch { return 'no'; }
    return shouldSleepTab({
      active: isPresented(st, t.id), loading: t.loading, lazy: t.lazy, sleeping: t.sleeping,
      audible, hasView: Boolean(t.view), lastActive: t.lastActive || 0,
    }, Date.now(), idle);
  }
  async function sleepTabNow(st, t, idle, pressure = false) {
    const view = t.view, wc = view && view.webContents;
    if (!wc) return false;
    const activity = t.lastActive;
    return sleepGuard.discardIfSafe(wc, () =>
      windows.get(st.id) === st && st.tabs.get(t.id) === t && t.view === view && t.lastActive === activity &&
      !(st.htmlFullscreen && st.htmlFullscreenTab === t.id) && !st.split?.includes(t.id) &&
      (!pressure || (S.settings.memorySaver !== false && !String(t.url).startsWith('dexerion://blocked'))) &&
      sleepDecision(st, t, idle) === 'sleep', () => {
        wc.close();
        try { st.win.contentView.removeChildView(view); } catch {}
        t.view = null;
        t.sleeping = true;
      });
  }

  async function sleepSweep(maxIdleMs) {
    const idle = maxIdleMs === undefined ? SLEEP_IDLE_MS : maxIdleMs;
    const candidates = [], budget = createProbeBudget(), round = ++probeRound;
    const changed = new Set();
    for (const st of windows.values()) {
      for (const t of st.tabs.values()) {
        if (!t) continue;
        const decision = sleepDecision(st, t, idle);
        if (decision === 'mark') {
          t.sleeping = true;
          changed.add(st);
        } else if (decision === 'sleep') {
          candidates.push({ st, t });
        }
      }
    }
    candidates.sort((a, b) => (lastIdleProbe.get(a.t) || 0) - (lastIdleProbe.get(b.t) || 0));
    await budget.run(candidates, async ({ st, t }) => {
      lastIdleProbe.set(t, round);
      if (await sleepTabNow(st, t, idle)) changed.add(st);
    });
    for (const st of changed) { if (windows.has(st.id)) { layout(st.id); pushState(st.id); } }
  }

  // ---------- memory budget ("Memory Saver") ----------
  // One snapshot of every Dexerion process from Electron's own metrics.
  // workingSetSize is what Task Manager shows; the old `…KB` field names never
  // existed in Electron 44, which is why the readout showed ~0 forever.
  function memSnapshot() {
    let workingSetKB = 0, privateKB = 0;
    const procs = [];
    try {
      for (const m of require('electron').app.getAppMetrics()) {
        const mem = (m && m.memory) || {};
        const ws = mem.workingSetSize || 0;
        workingSetKB += ws;
        privateKB += mem.privateBytes || 0;
        procs.push({
          pid: m.pid, type: m.type || 'Unknown', name: m.name || m.serviceName || '',
          mb: Math.round(ws / 1024), cpu: Math.round((m.cpu && m.cpu.percentCPUUsage) || 0),
        });
      }
    } catch {}
    procs.sort((a, b) => b.mb - a.mb);
    const byType = {};
    for (const p of procs) byType[p.type] = (byType[p.type] || 0) + 1;
    return {
      workingSetMB: Math.round(workingSetKB / 1024), privateMB: Math.round(privateKB / 1024),
      processes: procs.length, byType, procs,
      pidMB: new Map(procs.map(p => [p.pid, p.mb])),
    };
  }

  function buildMemoryReport() {
    const snap = memSnapshot();
    const tabs = [];
    let asleep = 0;
    for (const st of windows.values()) {
      for (const [id, t] of st.tabs) {
        if (!t) continue;
        if (t.sleeping) asleep += 1;
        let pid = 0;
        try { pid = t.view && !t.view.webContents.isDestroyed() ? t.view.webContents.getOSProcessId() : 0; } catch {}
        tabs.push({ winId: st.id, tabId: id, pid, mb: pid ? (snap.pidMB.get(pid) || 0) : 0, sleeping: Boolean(t.sleeping) });
      }
    }
    return {
      workingSetMB: snap.workingSetMB, privateMB: snap.privateMB,
      processes: snap.processes, byType: snap.byType, procs: snap.procs,
      tabs, asleep,
      capMB: clampCapMB(S.settings.memoryCapMB),
      saverOn: S.settings.memorySaver !== false,
    };
  }

  function buildMemorySummary() {
    let workingSetKB = 0, processes = 0;
    try {
      for (const m of require('electron').app.getAppMetrics()) {
        // Keep the full report's prefix if a metric row is absent.
        if (m == null) break;
        workingSetKB += (m.memory || {}).workingSetSize || 0;
        processes += 1;
      }
    } catch {}
    let asleep = 0;
    for (const st of windows.values()) {
      for (const tab of st.tabs.values()) {
        if (tab && tab.sleeping) asleep += 1;
      }
    }
    return {
      workingSetMB: Math.round(workingSetKB / 1024), processes, asleep,
      capMB: clampCapMB(S.settings.memoryCapMB),
      saverOn: S.settings.memorySaver !== false,
    };
  }

  function collectTabSnaps(snap) {
    const out = [];
    for (const st of windows.values()) {
      for (const [id, t] of st.tabs) {
        if (!t) continue;
        let pid = 0, audible = false;
        try { pid = t.view && !t.view.webContents.isDestroyed() ? t.view.webContents.getOSProcessId() : 0; } catch {}
        try { audible = Boolean(t.view && t.view.webContents.isCurrentlyAudible()); } catch {}
        out.push({
          winId: st.id, tabId: id, url: t.url, pid,
          memMB: pid ? (snap.pidMB.get(pid) || 0) : 0,
          active: isPresented(st, id), loading: Boolean(t.loading), lazy: Boolean(t.lazy),
          sleeping: Boolean(t.sleeping), hasView: Boolean(t.view), audible,
          lastActive: t.lastActive || 0,
        });
      }
    }
    return out;
  }

  function rendererStillUsed(pid) {
    for (const st of windows.values()) {
      for (const tab of st.tabs.values()) {
        if (!tab?.view) continue;
        try {
          const wc = tab.view.webContents;
          if (!wc.isDestroyed() && wc.getOSProcessId() === pid) return true;
        } catch {
          // Without a reliable process association, don't credit that group.
          return true;
        }
      }
    }
    return false;
  }

  // Over budget → sleep LRU background tabs until the projected total fits.
  // Runs on the same 30s tick as the idle sweep; the next tick re-measures,
  // so a shared-renderer estimate can never snowball. No auto-wake, ever.
  async function memorySweep(forcedTotalMB, floorMs) {
    if (S.settings.memorySaver === false) {
      const st0 = focusedState();
      if (st0 && st0.memNotice) { st0.memNotice = null; pushState(st0.id); }
      return { skipped: 'off' };
    }
    const snap = memSnapshot();
    const totalMB = Number.isFinite(Number(forcedTotalMB)) ? Number(forcedTotalMB) : snap.workingSetMB;
    const capMB = clampCapMB(S.settings.memoryCapMB);
    const plan = { projectedMB: totalMB };
    let slept = 0;
    const changed = new Set();
    if (totalMB > capMB) {
      const floor = Number.isFinite(floorMs) ? floorMs : IDLE_FLOOR_MS;
      const snaps = collectTabSnaps(snap);
      // All eligible groups in existing priority order. If a group contains a
      // protected tab, never credit its RSS; try the next group if still over.
      const groups = orderedEligibleGroups(snaps, Date.now(), floor);
      const tab = v => windows.get(v.winId)?.tabs.get(v.tabId);
      const last = v => lastPressureProbe.get(tab(v)) || 0;
      // Stable order for equally recent probes preserves heaviest-first/LRU.
      // Across ticks, rotate past non-discardable candidates instead of
      // spending the whole bounded budget repeatedly querying the same views.
      for (const group of groups) group.sort((a, b) => last(a) - last(b));
      groups.sort((a, b) => last(a[0]) - last(b[0]));
      const budget = createProbeBudget(), round = ++probeRound;
      for (const group of groups) {
        if (plan.projectedMB <= capMB || !budget.available()) break;
        let discards = 0;
        await budget.run(group, async v => {
          const st = windows.get(v.winId), t = st && st.tabs.get(v.tabId);
          if (!t) return;
          lastPressureProbe.set(t, round);
          if (await sleepTabNow(st, t, floor, true)) {
            changed.add(v.winId); discards++; slept++;
          }
        });
        const first = group[0];
        if (discards === group.length && first.pid && !rendererStillUsed(first.pid)) {
          plan.projectedMB = Math.max(0, plan.projectedMB - first.memMB);
        }
      }
    }
    for (const wid of changed) { if (windows.has(wid)) { layout(wid); pushState(wid); } }
    memoryNoticeCheck(snap, plan, capMB);
    return { totalMB, capMB, slept, projectedMB: plan.projectedMB };
  }

  // Still over budget with nothing left to sleep: when the CURRENT tab is a
  // notable consumer, tell the user and let them decide (Allow / Close tab).
  // The notice clears itself once the tab stops being the problem, and
  // Allow/Close mute it for this window so it never nags every sweep.
  function memoryNoticeCheck(snap, plan, capMB) {
    const st = focusedState();
    if (!st) return;
    const clear = () => { if (st.memNotice) { st.memNotice = null; pushState(st.id); } };
    if (plan.projectedMB <= capMB) { clear(); return; }
    if (Date.now() < (st.memNoticeMutedUntil || 0)) return;
    const t = st.tabs.get(st.active);
    if (!t || !t.view) { clear(); return; }
    let mb = 0;
    try { mb = snap.pidMB.get(t.view.webContents.getOSProcessId()) || 0; } catch {}
    if (!shouldNoticeHog(mb, capMB, Math.max(0, plan.projectedMB - capMB))) { clear(); return; }
    const total = Math.round(plan.projectedMB);
    const cur = st.memNotice;
    if (cur && cur.tabId === t.id) {
      // Keep the figures fresh without spamming state writes.
      if (Math.abs((cur.mb || 0) - mb) >= 128 || Math.abs((cur.total || 0) - total) >= 128) {
        st.memNotice = { tabId: t.id, mb, total, capMB, at: Date.now() };
        pushState(st.id);
      }
      return;
    }
    st.memNotice = { tabId: t.id, mb, total, capMB, at: Date.now() };
    pushState(st.id);
  }

  // Adaptive power scheduler (see adaptive-power.js + the power controller):
  // one timeout, re-armed by the current plan, replaces the fixed 30/60s
  // interval. Idle/battery/minimized windows stretch the cadence; interaction
  // and power transitions pull the next sweep forward immediately.
  applyPowerPlan('boot');

  function closeTab(winId, tabId) {
    const st = windows.get(winId); if (!st || !st.tabs.has(tabId)) return;
    const otherPane = splitPeer(st, tabId);
    let focusOther = false;
    if (otherPane && st.active === tabId) {
      try { focusOther = st.tabs.get(tabId)?.view?.webContents.isFocused(); } catch {}
    }
    if (otherPane) clearSplit(st, otherPane);
    if (otherPane || st.active === tabId) closeOptionsMenu(st);
    // Closing the video-fullscreen tab must restore the window first: the
    // leave event dies with the webContents below, and without this the
    // window would stay borderless with no taskbar.
    if (st.htmlFullscreen && st.htmlFullscreenTab === tabId) exitHtmlFullscreen(winId);
    if (agentInstance) { try { agentRef().tabClosed(tabId); } catch {} } // a run acting on this tab halts: its refs are gone
    // The inspected target is going away, so the panel goes with it.
    if (st.inspector && st.inspector.open && st.inspector.tabId === tabId) closeInspector(winId);
    const t = st.tabs.get(tabId);
    if (!isOnboardingUrl(t.url)) pushClosed(winId, { url: restorableTabUrl(t.url, st.accountId), title: t.title });
    clearNet(t);   // stop any offline wait this tab was running
    try {
      if (t.view) {
        try { st.win.contentView.removeChildView(t.view); } catch {}
        try { t.view.webContents.close(); } catch {}
      }
    } catch {}
    st.tabs.delete(tabId);
    st.order = st.order.filter(x => x !== tabId);
    sweepGroups(st); // drop groups left with no members
    if (st.active === tabId) {
      const visible = workspaceTabs.visibleIds(st);
      ensureWorkspaceTab(st, otherPane || (visible.includes(t.onboardingReturnId) ? t.onboardingReturnId : visible.at(-1)));
      if (focusOther) focusSplitPage(st);
    } else {
      if (otherPane) layout(winId);
      pushState(winId);
    }
    nowPlaying.sync(st);
    persistSoon();
  }

  function duplicateTab(winId, tabId) {
    const st = windows.get(winId); const t = st && st.tabs.get(tabId);
    if (!t || !workspaceTabs.belongs(st, t)) return;
    const nid = newTab(winId, t.url, false);
    const nt = nid && st.tabs.get(nid);
    if (nt && t.groupId && st.groups.has(t.groupId)) {
      nt.groupId = t.groupId;
      settleInGroup(st, nid, t.groupId);
      pushState(st.id);
      persistSoon();
    }
  }

  function reopenClosed(winId) {
    const st = windows.get(winId) || focusedState();
    if (!st || st.private || st.preview || !getAccountMeta(st.accountId)) return null;
    const A = accData(st.accountId);
    if (!Array.isArray(A.closedTabs) || !A.closedTabs.length) return null;
    const { entries } = require('./recently-closed').normaliseClosedTabs(A.closedTabs);
    const last = entries.at(-1);
    if (!last || !newTab(st.id, last.url, false)) return null;
    A.closedTabs = entries.slice(0, -1);
    saveAcc(st.accountId);
    scheduleReopenedSession();
    return last;
  }

  function scheduleReopenedSession() {
    // A reopen can arrive after the close snapshot, leaving the tab out of both stores.
    if (S.settings.restoreSession !== false) persistSoon();
  }

  function splitPeer(st, id) {
    return st?.split?.includes(id) ? st.split.find(other => other !== id) : null;
  }

  function clearSplit(st, keep = st.active) {
    if (!st.split) return false;
    const previous = st.split;
    st.split = null;
    for (const id of previous) {
      const view = st.tabs.get(id)?.view;
      if (id !== keep && view) detachView(st.id, view);
    }
    return true;
  }

  function splitSurfaceAvailable(st) {
    return !st.preview && !st.htmlFullscreen && !st.inspector?.open
      && !reportOverlayState.has(st.id) && !siteOverlayState.has(st.id);
  }

  function splitCandidate(st, id) {
    return id !== st.active && workspaceTabs.belongs(st, st.tabs.get(id))
      && splitView.readyToSplit(st.tabs.get(id)) && splitView.readyToSplit(st.tabs.get(st.active));
  }

  function startSplit(st, id) {
    if (st.split || snipState.has(st.id) || !splitSurfaceAvailable(st) || st.commandPaletteOpen || !splitCandidate(st, id)
        || !splitView.splitRects(reportOverlayBounds(st))) return false;
    closeSuggest(st.id);
    closeOptionsMenu(st);
    st.split = [st.active, id];
    for (const tabId of st.split) {
      const view = st.tabs.get(tabId)?.view;
      if (view) sleepGuard.invalidate(view.webContents);
    }
    layout(st.id);
    pushState(st.id);
    return Boolean(st.split);
  }

  function focusSplitPage(st) {
    try { if (st.win.isVisible() && !st.win.isMinimized() && !st.commandPaletteOpen) st.tabs.get(st.active)?.view?.webContents.focus(); } catch {}
  }

  function selectSplitPane(st, id) {
    if (!st?.split?.includes(id) || snipInputLocked(st) || st.active === id || st.syncingSplitViews || st.commandPaletteOpen
        || st.win.isDestroyed() || !st.win.isVisible() || st.win.isMinimized()) return;
    const view = st.tabs.get(id)?.view;
    if (view?.getVisible()) activateTab(st.id, id);
  }

  function brokenSplitPane(st, id) {
    const peer = splitPeer(st, id);
    if (!peer) return;
    const changeFocus = st.active === id;
    clearSplit(st, peer);
    if (changeFocus) activateTab(st.id, peer);
    else { layout(st.id); pushState(st.id); }
  }

  // Use the existing native view surface. Never add a browser renderer or
  // reparent a tab just to draw a corner.
  const pageCornerRadii = new WeakMap();
  function updatePageCornerRadius(view, radius) {
    if ((pageCornerRadii.get(view) || 0) === radius || typeof view.setBorderRadius !== 'function') return;
    view.setBorderRadius(radius);
    pageCornerRadii.set(view, radius);
  }

  const sizingGesture = new WeakMap();
  let sizingPreviewOwner = null;
  const isSizingDocument = frame => /^dexerion:\/\/settings(?:[/?#]|$)/i.test(frame?.url || '');
  function sizingPreviewAllowed(st, tab, sender) {
    try {
      return !st.preview && !st.private && !st.split && !st.htmlFullscreen && !st.commandPaletteOpen &&
        !st.inspector?.open && !reportOverlayState.has(st.id) && !siteOverlayState.has(st.id) && !snipState.has(st.id) &&
        !st.win.isDestroyed() && st.win.isVisible() && !st.win.isMinimized() && st.win.isFocused() &&
        st.active === tab && st.tabs.get(tab)?.view?.webContents === sender && !sender.isDestroyed() &&
        isSizingDocument(sender.mainFrame);
    } catch { return false; }
  }
  function paintSizingPreview(contents, kind, level) {
    try {
      if (contents.isDestroyed()) return;
      if (kind === 'web') websiteZoom.preview(contents, level);
      else contents.send('dex:sizing-preview-paint', level);
    } catch {}
  }
  function sendSizingPreview(st, preview, level) {
    // Match the saved setting across visible regular windows, without waking
    // hidden tabs, touching private windows, or moving the held Settings view.
    const next = new Map();
    if (level !== null) {
      next.set(st.win.webContents, 'chrome');
      for (const other of windows.values()) {
        if (other === st || other.private || other.preview || other.htmlFullscreen) continue;
        try {
          if (other.win.isDestroyed() || !other.win.isVisible() || other.win.isMinimized()) continue;
          next.set(other.win.webContents, 'chrome');
          for (const id of other.split || [other.active]) {
            const contents = other.tabs.get(id)?.view?.webContents;
            if (!contents || contents.isDestroyed()) continue;
            const url = contents.getURL();
            if (/^dexerion:\/\/(?!assets(?:[/?#]|$)|avatar(?:[/?#]|$))/i.test(url)) next.set(contents, 'internal');
            else if (/^https?:\/\//i.test(url)) next.set(contents, 'web');
          }
        } catch {}
      }
    }
    for (const [contents, kind] of preview.painted) {
      if (next.get(contents) !== kind) paintSizingPreview(contents, kind, null);
    }
    for (const [contents, kind] of next) paintSizingPreview(contents, kind, level);
    preview.painted = next;
  }
  function clearSizingPreview(st, sender, redraw = true, abort = true) {
    const preview = st?.sizingPreview;
    if (!preview || (sender && preview.sender !== sender)) return;
    st.sizingPreview = null;
    if (sizingPreviewOwner === st) sizingPreviewOwner = null;
    const fence = sizingGesture.get(preview.sender);
    if (fence && fence.frame === preview.frame && fence.gesture === preview.gesture) fence.ended = true;
    sendSizingPreview(st, preview, null);
    if (abort) try { preview.sender.send('dex:sizing-preview-abort', preview.gesture); } catch {}
    if (redraw) layout(st.id);
  }

  function layout(winId) {
    const st = windows.get(winId); if (!st) return;
    if (st.sizingPreview && !sizingPreviewAllowed(st, st.sizingPreview.tab, st.sizingPreview.sender))
      clearSizingPreview(st, null, false);
    try {
      const b = st.win.getContentBounds();
      // Video fullscreen owns every pixel of the window: no chrome height, no
      // rail, no AI sidebar, and the inspector keeps its geometry until the
      // page leaves fullscreen (opening one exits fullscreen first).
      const fs = Boolean(st.htmlFullscreen);
      const top = fs ? 0 : chromeH(st);
      const rail = fs ? 0 : railW(st);
      // An open inspector takes a docked slice of the window; the page keeps the
      // rest, so the panel never covers content.
      const ins = fs ? null : inspectorRect(st);
      const page = ins ? ins.page : {
        x: rail, y: top,
        width: Math.max(0, b.width - rail - (fs ? 0 : (st.aiOpen ? aiSidebarWidth(st, b.width) : 0))),
        height: Math.max(0, b.height - top),
      };
      const pair = st.split;
      const panes = pair && splitSurfaceAvailable(st) ? splitView.splitRects(page) : null;
      const endedSplit = pair && !panes && clearSplit(st);
      const radius = !fs && !ins && (st.skin || uiSkin()) === 'dexerion' ? 10 : 0;
      // A slept tab has no view (and a destroyed one throws): skip it per-tab so
      // one dead entry can never abort positioning for the tabs after it.
      for (const [id, t] of st.tabs) {
        if (!t || !t.view) continue;
        try {
          const pane = panes && panes[pair.indexOf(id)];
          // Only the active gesture's Settings view retains its native bounds.
          // Moving it with the shell during a drag would move its range track
          // out from under the cursor. Apply the final layout on commit/cancel.
          const bounds = st.sizingPreview?.tab === id ? st.sizingPreview.bounds
            : pane || (id === st.active ? page : null);
          if (bounds) {
            t.view.setBounds(bounds);
            updatePageCornerRadius(t.view, radius);
          } else t.view.setBounds({ x: 0, y: top, width: 0, height: 0 });
        } catch {}
      }
      const visible = st.win.isVisible() && !st.win.isMinimized();
      // The fullscreen AI surface and the command palette are the only chrome
      // that intentionally cover the whole page. The ⋮ menu lives above it.
      try { syncActivePage(st, visible, false); } catch {}
      if (ins && st.inspector.win && !st.inspector.win.isDestroyed()) {
        // The DevTools surface is a frameless child window pinned to the panel's
        // body; the header above it is drawn by the shell in the user's theme.
        st.inspector.win.setBounds({
          x: Math.round(b.x + ins.body.x), y: Math.round(b.y + ins.body.y),
          width: ins.body.width, height: ins.body.height,
        });
      }
      // An open report viewer keeps tracking the page area (rail → sidebar),
      // so it stays "on top of the current tab" through resizes and rail
      // drags while the chat remains visible beside it.
      const rv = reportOverlayState.get(winId);
      if (rv && rv.view && !rv.view.webContents.isDestroyed()) {
        try {
          st.win.contentView.addChildView(rv.view); // re-add keeps it above the tab views
          rv.view.setBounds(overlayViewBounds(st, rv));
        } catch {}
      }
      // The Focus preview rides the same page area when it is open.
      const sv = siteOverlayState.get(winId);
      if (sv && sv.view && !sv.view.webContents.isDestroyed()) {
        try {
          if (sv.editorOwner) layoutSiteEditor(st, sv);
          else {
            st.win.contentView.addChildView(sv.view);
            sv.view.setBounds(overlayViewBounds(st, sv));
          }
        } catch {}
      }
      if (rv || sv || st.artifactPreviewCoversChat) syncArtifactPreviewCoverage(st, false, false, true);
      repositionSuggest(st);
      positionOptionsMenu(st, b);
      // Last child is the input shield, including over menus/previews that re-layout.
      const snip = snipState.get(st.id);
      if (snip) positionSnip(st, snip);
      if (endedSplit) pushState(winId);
    } catch {}
  }

  // The report viewer covers exactly the page area: everything the current tab
  // owns, with the browser chrome and the AI chat untouched around it.
  function reportOverlayBounds(st) {
    const b = st.win.getContentBounds();
    const top = chromeH(st);
    const rail = railW(st);
    return {
      x: rail, y: top,
      width: Math.max(0, b.width - rail - (st.aiOpen ? aiSidebarWidth(st, b.width) : 0)),
      height: Math.max(0, b.height - top),
    };
  }

  function editorPresentation(st, rec) {
    return require('./site-editor').presentation({
      width: st.win.getContentBounds().width,
      dock: reportOverlayBounds(st),
      aiOpen: st.aiOpen,
      chatSelected: rec.chatSelected,
    });
  }

  function layoutSiteEditor(st, rec) {
    const next = editorPresentation(st, rec);
    const { canSwitch, chatVisible, coversChat, bounds } = next;
    if (!canSwitch) rec.chatSelected = false;
    const visible = !chatVisible && st.win.isVisible() && !st.win.isMinimized();
    if (visible) {
      rec.view.setBounds(bounds);
      attachView(st.id, rec.view);
    } else detachView(st.id, rec.view);
    if (!rec.presentation || rec.presentation.canSwitch !== canSwitch || rec.presentation.chatVisible !== chatVisible) {
      rec.presentation = next;
      try { st.win.webContents.send('dex:site-editor-presentation', { chatVisible, coversChat }); } catch {}
      // The initial page receives the flag with its first load response. A
      // view being attached, resized, or closing may not have a frame yet.
      try { rec.view.webContents.send('dex:site-editor-switch-visible', canSwitch); } catch {}
    }
  }

  // The default narrow Chat dock may occupy the whole page. Keep a usable
  // Report or Website preview over the body until there is room to dock it
  // again. Code, ordinary tabs and explicit fullscreen have their own layout.
  const MIN_DOCKED_PREVIEW_W = 300;
  const isCompactPreview = (st, dock) => st.aiOpen && dock.width < MIN_DOCKED_PREVIEW_W;
  function overlayViewBounds(st, rec) {
    if (rec?.fullscreen) {
      const b = st.win.getContentBounds();
      return { x: 0, y: 0, width: b.width, height: b.height };
    }
    const dock = reportOverlayBounds(st);
    if (!isCompactPreview(st, dock)) return dock;
    return { ...dock, width: Math.max(0, st.win.getContentBounds().width - dock.x) };
  }

  function artifactHandoffTarget(st) {
    try {
      const { win } = st;
      if (windows.get(st.id) !== st || st.preview || st.htmlFullscreen || st.commandPaletteOpen ||
          snipState.has(st.id) || win.isDestroyed() || !win.isVisible() || win.isMinimized() || !win.isFocused()) return null;
      const view = win.contentView.children.at(-1), wc = view?.webContents;
      const rec = [siteOverlayState.get(st.id), reportOverlayState.get(st.id)].find(item => item?.view === view);
      if (!rec || rec.editorOwner || rec.fullscreen || !wc || wc.isDestroyed() || !view.getVisible()) return null;
      const { width, height } = view.getBounds();
      if (width <= 0 || height <= 0) return null;
      const normal = url => String(url ?? '').replace(/^dexerion:\/\/(report|artifact)\/(?=\?)/, 'dexerion://$1');
      const frame = wc.mainFrame;
      return frame && normal(frame.url) === normal(rec.url) ? rec : null;
    } catch { return null; }
  }

  function syncArtifactPreviewCoverage(st, restoreFocus = false, replay = false, fromLayout = false) {
    const hasPreview = [reportOverlayState.get(st.id), siteOverlayState.get(st.id)].some(
      rec => rec?.view && !rec.editorOwner && !rec.view.webContents.isDestroyed());
    const coversChat = Boolean(st.aiOpen && hasPreview && isCompactPreview(st, reportOverlayBounds(st)));
    const wasCovered = Boolean(st.artifactPreviewCoversChat);
    // If the closing compact preview owned the keyboard, hand it to the
    // newly exposed preview without uncovering inert Chat or reloading it.
    if (restoreFocus && coversChat) {
      try { artifactHandoffTarget(st)?.view.webContents.focus(); } catch {}
    }
    if (!replay && coversChat === wasCovered && (fromLayout || !st.artifactFocusPending)) return;
    st.artifactPreviewCoversChat = coversChat;
    st.artifactFocusPending = null;
    const publish = () => {
      try {
        const focusChat = restoreFocus && !coversChat && st.aiOpen && st.win.isFocused();
        if (focusChat) st.win.webContents.focus();
        st.win.webContents.send('dex:artifact-preview-coverage', { coversChat, focusChat });
      } catch {}
    };
    // A resize, not an explicit preview open, can strand keyboard focus in a
    // composer about to become inert. Only transfer from that exact focused
    // shell panel. Widening, explicit opens, replays and other owners don't ask.
    const rec = fromLayout && coversChat && !wasCovered && !replay && artifactHandoffTarget(st);
    if (rec) try {
      const shell = st.win.webContents, shellFrame = shell.mainFrame;
      if (shellFrame?.url.split(/[?#]/, 1)[0] === nativeShellUrl) {
        const wc = rec.view.webContents, targetFrame = wc.mainFrame;
        const url = targetFrame.url, shellUrl = shellFrame.url, account = st.accountId;
        const pending = st.artifactFocusPending = {};
        // Only a Boolean about focus leaves our own top-level document. The
        // short deadline also makes a slow or closing shell fail closed.
        const check = shellFrame.executeJavaScript(`(() => {
          const panel = document.getElementById('ai-sidebar');
          return document.hasFocus() && document.visibilityState === 'visible' &&
            !!panel && !panel.hidden && !panel.inert && panel.contains(document.activeElement);
        })()`);
        execTimeout(check, 300, 'preview focus check timed out').then(owned => {
          if (owned === true && st.artifactFocusPending === pending && st.accountId === account &&
              artifactHandoffTarget(st) === rec && st.aiOpen && isCompactPreview(st, reportOverlayBounds(st)) &&
              shell.mainFrame === shellFrame && shellFrame.url === shellUrl &&
              wc.mainFrame === targetFrame && targetFrame.url === url) wc.focus();
        }).catch(() => {}).finally(() => {
          if (st.artifactFocusPending !== pending) return;
          st.artifactFocusPending = null;
          if (windows.get(st.id) === st) publish();
        });
        return;
      }
    } catch { st.artifactFocusPending = null; }
    publish();
  }

  function focusOpenedArtifactPreview(st, rec) {
    syncArtifactPreviewCoverage(st);
    try {
      if (st.artifactPreviewCoversChat && !rec.fullscreen && st.win.isFocused() && st.win.isVisible() && !st.win.isMinimized()) {
        rec.view.webContents.focus();
      }
    } catch {}
  }

  function restoreCoveredChatFocus(st, rec) {
    try {
      return Boolean(st.artifactPreviewCoversChat && !rec.editorOwner && !rec.view.webContents.isDestroyed() &&
        rec.view.webContents.isFocused());
    } catch { return false; }
  }

  // Tell the overlay page that fullscreen changed. Every exit path funnels
  // through this helper, so the in-page button can never disagree with the
  // main-process record (and a reload can ask for the current state again).
  function broadcastOverlayFullscreen(st, rec) {
    const on = !!(rec && rec.fullscreen);
    const wc = rec && rec.view && !rec.view.webContents.isDestroyed() ? rec.view.webContents : null;
    if (wc) { try { wc.send(OVERLAY_FULLSCREEN_EVENT, on); } catch {} }
  }

  // A failed overlay load still gets a real, styled error page. Classes (not
  // inline styles) keep the dark/light palettes honest, and system colours
  // avoid hard-coding a theme in a data: document with no stylesheet of ours.
  function overlayErrorHtml(title, message, retryUrl) {
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    return '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>' + esc(title) + '</title>'
      + '<style>:root{color-scheme:light dark}'
      + 'body{margin:0;padding:40px;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:CanvasText;background:Canvas}'
      + '.dxa-overlay-error h1{font-size:20px;margin:0 0 12px}'
      + '.dxa-overlay-error p{font-size:14px;line-height:1.5;margin:0 0 18px}'
      + '.dxa-overlay-retry{padding:8px 16px;font:inherit;border:0;border-radius:5px;cursor:pointer;background:Highlight;color:HighlightText}'
      + '.dxa-overlay-retry:focus-visible{outline:2px solid Highlight;outline-offset:2px}'
      + '@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}'
      + '</style></head><body><div class="dxa-overlay-error"><h1>' + esc(title) + '</h1><p>' + esc(message) + '</p>'
      + '<button class="dxa-overlay-retry" data-url="' + esc(retryUrl) + '">Try again</button></div>'
      + '<script>document.querySelector(".dxa-overlay-retry").onclick=function(){window.location.href=this.dataset.url;};</script>'
      + '</body></html>';
  }

  // ---------- video fullscreen in a tab (HTML fullscreen) ----------
  // A page's fullscreen request used to fall through to Electron's built-in
  // behaviour, which force-resized the host window into OS fullscreen on
  // enter and failed to restore it on exit — the window stayed borderless with
  // no taskbar until it was force-closed, and the shell chrome (toolbar,
  // rail, AI sidebar) kept covering the video. Every tab/popup now runs with
  // disableHtmlFullscreenWindowResize, so Chromium only fills the tab's view
  // and the transitions below own the window state entirely.
  const FS_HEAL_MS = 400;

  // A saved normal rectangle can overlap the taskbar after the work area
  // changes while fullscreen. Leave normal placement and native maximize
  // alone; only adjust the axes that would cover a reserved desktop edge.
  function restoreWindowBounds(win, bounds) {
    let next = bounds;
    if (process.platform === 'win32') {
      try {
        const { bounds: monitor, workArea: area } = screen.getDisplayMatching(bounds);
        const right = r => r.x + r.width;
        const bottom = r => r.y + r.height;
        if (area.width > 0 && area.height > 0 &&
            bounds.x < right(monitor) && right(bounds) > monitor.x &&
            bounds.y < bottom(monitor) && bottom(bounds) > monitor.y) {
          const fitX = (monitor.x < area.x && bounds.x < area.x) ||
            (right(area) < right(monitor) && right(area) < right(bounds));
          const fitY = (monitor.y < area.y && bounds.y < area.y) ||
            (bottom(area) < bottom(monitor) && bottom(area) < bottom(bounds));
          if (fitX || fitY) {
            const width = fitX ? Math.min(bounds.width, area.width) : bounds.width;
            const height = fitY ? Math.min(bounds.height, area.height) : bounds.height;
            next = {
              x: fitX ? Math.max(area.x, Math.min(bounds.x, right(area) - width)) : bounds.x,
              y: fitY ? Math.max(area.y, Math.min(bounds.y, bottom(area) - height)) : bounds.y,
              width, height,
            };
          }
        }
      } catch {} // A display may be removed while Windows updates its geometry.
    }
    win.setBounds(next);
  }

  function sendHtmlFullscreen(st, on) {
    try { st.win.webContents.send('dex:html-fullscreen', on); } catch {}
  }

  function retireHtmlFullscreenHeal(st) {
    clearTimeout(st.fsHealTimer);
    st.fsHealTimer = null;
  }

  function enterHtmlFullscreen(winId, tabId) {
    const st = windows.get(winId); if (!st || st.win.isDestroyed()) return;
    if (st.htmlFullscreen && st.htmlFullscreenTab === tabId) return;
    if (st.split?.includes(tabId) && st.active !== tabId) activateTab(winId, tabId);
    clearTabIdentifier(st.tabs.get(st.active)?.view?.webContents);
    clearCredentialChoice(st);
    if (!st.htmlFullscreen) {
      if (process.platform === 'win32') retireHtmlFullscreenHeal(st);
      // One snapshot per fullscreen run: a window that was maximised comes
      // back maximised, a window with normal bounds comes back to them.
      let maximized = false, bounds = null;
      try { maximized = st.win.isMaximized(); } catch {}
      try { if (!maximized) bounds = st.win.getNormalBounds ? st.win.getNormalBounds() : st.win.getBounds(); } catch {}
      st.fsRestore = { maximized, bounds };
    }
    closeOptionsMenu(st);
    st.htmlFullscreen = true;
    st.htmlFullscreenTab = tabId;
    try { if (!st.win.isFullScreen()) st.win.setFullScreen(true); } catch {}
    sendHtmlFullscreen(st, true);
    layout(winId);
  }

  function exitHtmlFullscreen(winId) {
    const st = windows.get(winId); if (!st) return;
    if (!st.htmlFullscreen) return;
    st.htmlFullscreen = false;
    st.htmlFullscreenTab = null;
    sendHtmlFullscreen(st, false);
    const restore = st.fsRestore || { maximized: false, bounds: null };
    st.fsRestore = null;
    try { if (st.win.isFullScreen()) st.win.setFullScreen(false); } catch {}
    try {
      if (restore.maximized) {
        if (!st.win.isMaximized()) st.win.maximize();
      } else if (restore.bounds) {
        restoreWindowBounds(st.win, restore.bounds);
      }
    } catch {}
    layout(winId);
    // Self-heal: Windows can process the fullscreen transition out of order —
    // exactly how this feature used to wedge a window until it was force-
    // closed. Verify shortly after; if the window is somehow still fullscreen,
    // re-assert the exit and the saved geometry, then re-layout.
    retireHtmlFullscreenHeal(st);
    const timer = setTimeout(() => {
      if (st.fsHealTimer !== timer) return;
      st.fsHealTimer = null;
      if (!windows.has(winId) || st.win.isDestroyed()) return;
      try {
        if (st.win.isFullScreen()) {
          st.win.setFullScreen(false);
          if (restore.maximized) {
            if (!st.win.isMaximized()) st.win.maximize();
          } else if (restore.bounds) {
            restoreWindowBounds(st.win, restore.bounds);
          }
        }
      } catch {}
      layout(winId);
    }, FS_HEAL_MS);
    st.fsHealTimer = timer;
  }

  // Leave fullscreen and put the window back where the person had it, so the
  // chat/rail are exactly as they were before the preview took over.
  function exitOverlayFullscreen(st, rec) {
    if (!rec || !rec.fullscreen) return;
    rec.fullscreen = false;
    broadcastOverlayFullscreen(st, rec);
    try {
      if (rec.priorMaximized) {
        if (!st.win.isMaximized()) st.win.maximize();
      } else {
        if (st.win.isMaximized()) st.win.restore();
        if (rec.priorBounds) restoreWindowBounds(st.win, rec.priorBounds);
      }
    } catch {}
    rec.priorBounds = null;
  }

  function openReportOverlay(st, chatId, index, panel, edit = false) {
    // The overlay needs the chrome back: video fullscreen hands the window
    // over first, so the preview can never open inside a fullscreen window.
    if (st.htmlFullscreen) exitHtmlFullscreen(st.id);
    const query = [];
    if (chatId) query.push('chat=' + encodeURIComponent(chatId));
    if (Number.isInteger(index) && index >= 0) query.push('i=' + String(index));
    if (panel) query.push('panel=' + encodeURIComponent(panel));
    if (edit) query.push('edit=1');
    query.push('overlay=1');
    const url = 'dexerion://report?' + query.join('&');
    const cur = reportOverlayState.get(st.id);
    if (cur && cur.view && cur.view.webContents.isDestroyed()) {
      // A dead view cannot be reused: restore any fullscreen window state
      // before replacing the record so the new overlay starts in-page.
      exitOverlayFullscreen(st, cur);
    }
    if (cur && cur.view && !cur.view.webContents.isDestroyed()) {
      // Reuse: re-show (a stale view must never look dead) and navigate.
      try {
        st.win.contentView.addChildView(cur.view);
        cur.view.setBounds(overlayViewBounds(st, cur));
        cur.url = url;
        cur.view.webContents.loadURL(url).catch(() => {});
        focusOpenedArtifactPreview(st, cur);
      } catch {}
      return true;
    }
    const view = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, '../../preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
      },
    });
    try { view.setBackgroundColor((S.settings.theme || 'dark') === 'light' ? '#f6f6f4' : '#171614'); } catch {}
    reportOverlayState.set(st.id, { view, url, chatId, index, panel, fullscreen: false });
    // A fresh document has no listeners yet when a state change is broadcast;
    // replay the current state once it finishes loading (also covers reuse).
    view.webContents.on('did-finish-load', () => {
      const cur = reportOverlayState.get(st.id);
      if (cur && cur.view === view) broadcastOverlayFullscreen(st, cur);
    });
    view.webContents.on('did-fail-load', (ev, code, desc, failedUrl) => {
      if (!failedUrl || !String(failedUrl).startsWith('dexerion://report')) return;
      const rec = reportOverlayState.get(st.id);
      if (!rec || rec.view !== view) return;
      // Show an error page inside the overlay instead of silently closing it.
      // The "Try again" button re-attempts the original URL stored in state.
      const retryUrl = String(rec.url || 'dexerion://report?overlay=1');
      const errHtml = overlayErrorHtml('Report failed to load', 'The report preview could not be displayed.', retryUrl);
      view.webContents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(errHtml)).catch(() => {});
    });
    try {
      st.win.contentView.addChildView(view);
      const rec = reportOverlayState.get(st.id);
      view.setBounds(overlayViewBounds(st, rec));
      view.webContents.loadURL(url).catch(() => {});
      focusOpenedArtifactPreview(st, rec);
    } catch {
      closeReportOverlay(st);
      return false;
    }
    return true;
  }

  function closeReportOverlay(st) {
    const rec = reportOverlayState.get(st.id);
    if (!rec) return false;
    const restoreFocus = restoreCoveredChatFocus(st, rec);
    exitOverlayFullscreen(st, rec);
    reportOverlayState.delete(st.id);
    try { st.win.contentView.removeChildView(rec.view); } catch {}
    try { rec.view.webContents.close(); } catch {}
    syncArtifactPreviewCoverage(st, restoreFocus);
    return true;
  }

  // The Focus preview: a served website over the page area with the chat
  // still beside it — the dedicated interactive surface, without spending a
  // tab. Same overlay machinery as the report viewer, same *page area* (the
  // bounds function is shared), and the same one-per-window rule: opening a
  // second site replaces the first.
  function openSiteOverlay(st, chatId, index, editing = false) {
    const openedChat = editing && chatStore(st, accData(st.accountId)).find(chatId);
    const owner = openedChat?.messages?.[index];
    if (editing && (!owner || owner.artifact?.kind !== 'site')) return false;
    // Same rule as the report viewer: video fullscreen hands the window over
    // first, so the Focus preview always opens with the chrome in place.
    if (st.htmlFullscreen) exitHtmlFullscreen(st.id);
    const query = [];
    if (chatId) query.push('chat=' + encodeURIComponent(chatId));
    if (Number.isInteger(index) && index >= 0) query.push('i=' + String(index));
    query.push('overlay=1');
    if (editing) query.push('edit=1');
    const url = 'dexerion://artifact?' + query.join('&');
    const cur = siteOverlayState.get(st.id);
    if (cur && cur.view && cur.view.webContents.isDestroyed()) {
      exitOverlayFullscreen(st, cur); // restore window before a fresh overlay
    }
    if (cur?.editorOwner && cur.view && !cur.view.webContents.isDestroyed()) {
      // An unrelated click in chat must not navigate an unsaved editor away.
      if (editing && cur.editorOwner === owner && cur.accountId === st.accountId) {
        cur.chatSelected = false;
        layoutSiteEditor(st, cur);
        cur.view.webContents.focus();
        return true;
      }
      return false;
    }
    if (cur && cur.view && !cur.view.webContents.isDestroyed() && !editing) {
      try {
        st.win.contentView.addChildView(cur.view);
        cur.view.setBounds(overlayViewBounds(st, cur));
        Object.assign(cur, { url, chatId, index });
        cur.view.webContents.loadURL(url).catch(() => {});
        focusOpenedArtifactPreview(st, cur);
      } catch {}
      return true;
    }
    if (cur) closeSiteOverlay(st);
    const view = new WebContentsView({
      webPreferences: {
        ...(editing ? { session: sesFor(st.accountId) } : {}),
        preload: path.join(__dirname, '../../preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
      },
    });
    try { view.setBackgroundColor((S.settings.theme || 'dark') === 'light' ? '#f6f6f4' : '#171614'); } catch {}
    siteOverlayState.set(st.id, { view, url, chatId, index, fullscreen: false, editorOwner: owner || null, openedLength: openedChat?.messages?.length || 0, accountId: st.accountId });
    if (editing) {
      // Only the host app navigates the top-level editor. Website navigation
      // is confined to the generated site's sandboxed child frame.
      view.webContents.on('will-frame-navigate', (event) => {
        if (event.isMainFrame) { event.preventDefault(); return; }
        const host = siteOverlayState.get(st.id)?.editorPreviewHost;
        try {
          const dest = new URL(event.url);
          if (!host || dest.protocol !== 'dexsite:' || dest.host !== host) event.preventDefault();
        } catch { event.preventDefault(); }
      });
      view.webContents.on('will-attach-webview', (event) => event.preventDefault());
      view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    }
    // Replay fullscreen state once the overlay document is ready (covers a
    // fresh load, a reload, and the reuse path above).
    view.webContents.on('did-finish-load', () => {
      const cur = siteOverlayState.get(st.id);
      if (!cur || cur.view !== view) return;
      if (cur.editorOwner && editorPresentation(st, cur).coversChat && view.getVisible()) view.webContents.focus();
      else broadcastOverlayFullscreen(st, cur);
    });
    view.webContents.on('did-fail-load', (ev, code, desc, failedUrl) => {
      if (!failedUrl || !String(failedUrl).startsWith('dexerion://artifact')) return;
      const rec = siteOverlayState.get(st.id);
      if (!rec || rec.view !== view) return;
      if (editing) {
        // A failed top-level load has not yet read a draft. Close the inert
        // surface so the user can retry from chat; never navigate the privileged
        // editor to an error document with a different origin.
        closeSiteOverlay(st);
        if (!st.win.webContents.isDestroyed()) st.win.webContents.send('dex:site-editor-open-failed');
        return;
      }
      // Show an error page inside the overlay instead of silently closing it.
      // The "Try again" button re-attempts the original URL stored in state.
      const retryUrl = String(rec.url || 'dexerion://artifact?overlay=1');
      const errHtml = overlayErrorHtml('Preview failed to load', 'The site preview could not be displayed.', retryUrl);
      view.webContents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(errHtml)).catch(() => {});
    });
    try {
      const rec = siteOverlayState.get(st.id);
      if (editing) layoutSiteEditor(st, rec);
      else {
        st.win.contentView.addChildView(view);
        view.setBounds(overlayViewBounds(st, rec));
      }
      view.webContents.loadURL(url).catch(() => {});
      if (!editing) focusOpenedArtifactPreview(st, rec);
    } catch {
      closeSiteOverlay(st);
      return false;
    }
    return true;
  }

  // An open code workspace identifies the website a follow-up refers to,
  // even when another card was created earlier in this conversation. Once a
  // new artifact answer arrives, normal latest-answer semantics take over.
  function selectedEditorMessage(st, chat) {
    const rec = siteOverlayState.get(st.id);
    if (!rec?.editorOwner || !chat || rec.chatId !== chat.id || rec.accountId !== st.accountId ||
        chat.messages[rec.index] !== rec.editorOwner) return null;
    for (let i = rec.openedLength; i < chat.messages.length; ++i) if (chat.messages[i]?.artifact) return null;
    return rec.editorOwner;
  }

  function closeSiteOverlay(st) {
    const rec = siteOverlayState.get(st.id);
    if (!rec) return false;
    const restoreFocus = restoreCoveredChatFocus(st, rec);
    exitOverlayFullscreen(st, rec);
    siteOverlayState.delete(st.id);
    try { st.win.contentView.removeChildView(rec.view); } catch {}
    try { rec.view.webContents.close(); } catch {}
    if (rec.editorOwner && !st.win.webContents.isDestroyed()) {
      try {
        st.win.webContents.send('dex:site-editor-presentation', { chatVisible: false, coversChat: false });
        if (rec.presentation?.coversChat) st.win.webContents.focus();
      } catch {}
    }
    syncArtifactPreviewCoverage(st, restoreFocus);
    return true;
  }

  // ---------- printing served pages to PDF ----------
  // The researched pipeline: a hidden window loads the page from the
  // artifact's own in-memory host (never file://), waits for load + fonts +
  // lazy images + two frames, then prints with backgrounds and CSS page size.
  // Jobs are serialized (one hidden window at a time) and each page is its
  // own PDF — byte-concatenating PDFs is invalid and a merge library is a new
  // dependency, so per-page files are the honest no-dependency form.
  function pdfNameFor(page) {
    const base = String(page || 'index.html').split('/').pop().replace(/\.html?$/i, '') || 'index';
    return base.toLowerCase().replace(/[^\w-]+/g, '-').slice(0, 40) + '.pdf';
  }
  async function printSitePages(artifact, pages) {
    const info = aiSiteHost.registerSiteArtifact(siteRegistry, artifact);
    if (!info) return [];
    const wanted = (Array.isArray(pages) && pages.length ? pages : info.pages).slice(0, 12);
    const out = [];
    let win = null;
    try {
      win = new BrowserWindow({
        show: false,
        width: 1120, height: 900,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
      });
    } catch { return []; }
    try {
      for (const page of wanted) {
        try {
          await win.loadURL('dexsite://' + info.id + '/' + page + '?print=1');
          await win.webContents.executeJavaScript(`(async () => {
            try { if (document.fonts && document.fonts.ready) await document.fonts.ready; } catch (e) {}
            const imgs = Array.from(document.images || []);
            for (const img of imgs) {
              img.loading = 'eager';
              try { if (img.decode) await img.decode(); } catch (e) {}
            }
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          })()`).catch(() => {});
          const buffer = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true });
          if (buffer && buffer.length) out.push({ page, buffer });
        } catch { /* one page failing never kills the export */ }
      }
    } finally {
      try { if (win) win.destroy(); } catch {}
    }
    return out;
  }

  // ---------- offline handling ----------
  // Chromium's own error page cannot tell you whether the *network* is down or
  // that one site is. Dexerion waits instead: a network-level main-frame failure
  // opens the waiting page, which probes the real target once a second for ten
  // seconds — that cadence is what the page's bars and its "Retrying n/10" line
  // read out — and a wait that runs out gives way to the offline page, which
  // keeps checking in the background so a reconnection repairs the tab whether or
  // not anyone touches it. A connection that works is never touched;
  // offlineVerdict is the single place that decision is made.
  const NET_GRACE_MS = 10000;
  const NET_ATTEMPT_MS = 1000;      // one attempt per second while waiting
  const NET_TICK_MS = 250;          // heartbeat: keeps the count on its second
  const NET_PAGE_WAIT_MS = 6000;    // waiting page never painted: count anyway
  const NET_PROBE_MS = 900;         // …so a probe finishes inside its own second
  const NET_ATTEMPTS = 10;          // grace / cadence: the "n/10" the page shows
  const NET_RECOVER_DWELL_MS = 1200; // hold the green "connected" state so it registers
  const NET_OFFLINE_MS = 2000;      // offline page: every 2s…
  const NET_OFFLINE_SLOW_MS = 5000; // …backing off after half a minute
  const NET_OFFLINE_SLOW_AFTER = 30000;
  const NET_MAX_RECOVERIES = 3;     // a page that loads and dies again cannot loop
  // Errors that mean "the wire", not "that site": a refused connection, a reset,
  // a certificate problem or an HTTP error all mean the network is fine.
  // ERR_BLOCKED_BY_CLIENT (-20) is a client/extension decision, never proof of
  // an outage; a network change (-21) is transient and needs a live probe.
  const NET_CODE_OFFLINE = new Set([-106 /* INTERNET_DISCONNECTED */]);
  const NET_CODE_MAYBE = new Set([-21 /* NETWORK_CHANGED */, -109 /* ADDRESS_UNREACHABLE */, -104 /* CONNECTION_FAILED */, -118 /* CONNECTION_TIMED_OUT */, -105 /* NAME_NOT_RESOLVED */]);
  function offlineVerdict(code, { isMainFrame, url, online } = {}) {
    if (!isMainFrame) return null;
    if (!/^https?:/i.test(String(url || ''))) return null;   // our own pages and files are never the network's fault
    if (NET_CODE_OFFLINE.has(code)) return 'offline';        // the OS says there is no link
    if (!NET_CODE_MAYBE.has(code)) return null;              // a broken site is not a broken connection
    // Ambiguous: a name that does not resolve while the network is up is a typo
    // or a dead domain, and a timeout while the network is up is that host's
    // problem. Only a second, independent signal may call this offline.
    if (online) return null;
    return 'maybe';
  }
  function hostOf(u) {
    try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return String(u || ''); }
  }
  // Reachability of a URL, from the tab's own session so partitions and cookies
  // behave. Local schemes are reachable by definition — no network involved.
  function netProbe(sess, url, ms = NET_PROBE_MS) {
    if (/^(file|dexerion):/i.test(String(url || ''))) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (v) => { if (!settled) { settled = true; resolve(v); } };
      const ctl = new AbortController();
      const timer = setTimeout(() => { try { ctl.abort(); } catch {} finish(false); }, ms);
      try {
        sess.fetch(url, { method: 'GET', redirect: 'follow', signal: ctl.signal })
          .then(() => { clearTimeout(timer); finish(true); })
          .catch(() => { clearTimeout(timer); finish(false); });
      } catch { clearTimeout(timer); finish(false); }
    });
  }
  // Is there a working connection at all? Cached briefly, and only ever consulted
  // for the ambiguous codes — the definite ones cost no round trip.
  let connCache = { at: 0, ok: false };
  async function connectivityOk() {
    if (Date.now() - connCache.at < 8000) return connCache.ok;
    let ok = false;
    try { ok = await netProbe(ses, 'http://connectivitycheck.gstatic.com/generate_204', 3000); } catch {}
    connCache = { at: Date.now(), ok };
    return ok;
  }
  function tabNet(t) { return t && t.net ? t.net : null; }
  function clearNet(t) {
    const net = tabNet(t);
    if (!net) return;
    clearTimeout(net.timer);
    t.net = null;
  }
  // The page shows what the main process is actually doing: it owns the loop, so
  // the count on screen is the real count even in a background tab.
  function sendNetProgress(t, patch) {
    try {
      const wc = t && t.view && t.view.webContents;
      if (!wc || wc.isDestroyed()) return;
      wc.send('dex:net-progress', Object.assign({
        state: 'waiting', attempt: 0, of: NET_ATTEMPTS,
        host: hostOf(tabNet(t) && tabNet(t).target),
      }, patch));
    } catch {}
  }
  function startWaiting(winId, tabId, target, opts = {}) {
    const st = windows.get(winId);
    const t = st && st.tabs.get(tabId);
    // Any real scheme: http(s) in practice, and a local target is "reachable at
    // once" by netProbe, so waiting on one resolves immediately rather than
    // lying. Anything else (javascript:, data:) is refused outright.
    if (!t || !/^(https?|file|dexerion):/i.test(String(target || ''))) return false;
    const prev = tabNet(t);
    if (prev && prev.state === 'waiting' && prev.target === target) return false;
    if (prev && prev.state === 'offline' && !opts.manual) return false;   // already given up: the page offers Try again
    const grace = Math.max(1000, Math.min(60000, Number(opts.graceMs) || NET_GRACE_MS));
    const of = Math.max(1, Math.round(grace / NET_ATTEMPT_MS));
    // A manual Try again always gets a fresh count: the recovery budget exists to
    // stop automatic re-entry from looping, never to refuse the person asking.
    const recoveries = opts.manual ? 0 : ((prev && prev.recoveries) || (t.netRecoveries || 0));
    const now = Date.now();
    t.net = {
      target, state: 'waiting', grace, of, recoveries,
      tries: 0, shown: 0, born: now,
      // The ten seconds are counted from when the waiting page is actually up,
      // not from the redirect: on a loaded machine the document can take longer
      // than the whole wait, and the count would be over before anyone saw it.
      started: 0, deadline: 0, lastProbe: 0, timer: null, probing: false,
    };
    const u = 'dexerion://connecting?t=' + encodeURIComponent(target) + '&host=' + encodeURIComponent(hostOf(target));
    t.view.webContents.loadURL(u).catch(() => {});
    tickNet(st.id, tabId);
    return true;
  }
  // Which attempt is on screen, derived from the clock rather than from how long
  // the last probe took: an offline target answers by timing out, and timing the
  // count off the probe stretched every step to nearly two seconds.
  function netAttempt(net, now) {
    if (!net.started) return 1;
    return Math.max(1, Math.min(net.of, Math.floor((now - net.started) / NET_ATTEMPT_MS) + 1));
  }
  // The waiting page is up: start (or restart) the clock it is counting down.
  function startNetClock(net) {
    net.started = Date.now();
    net.deadline = net.started + net.grace;
    net.shown = 0;
  }
  function scheduleNetPoll(st, tabId) {
    const t = st.tabs.get(tabId);
    const net = tabNet(t);
    if (!net || net.state !== 'waiting') return;
    clearTimeout(net.timer);
    // The poll lives in the main process, not the page: a background tab has its
    // renderer timers throttled, and the wait must finish on time regardless.
    net.timer = setTimeout(() => { tickNet(st.id, tabId); }, NET_TICK_MS);
  }
  function tickNet(winId, tabId) {
    const st = windows.get(winId);
    const t = st && st.tabs.get(tabId);
    const net = tabNet(t);
    if (!net || net.state !== 'waiting') return;
    const now = Date.now();
    // A page that never arrives must not wedge the tab: after a few seconds the
    // clock starts anyway and the wait ends as it should.
    if (!net.started && now - (net.born || now) > NET_PAGE_WAIT_MS) startNetClock(net);
    // The count is pushed the moment its second turns over, and 10/10 stands for
    // its own second before the offline page takes the tab.
    const attempt = netAttempt(net, now);
    if (attempt !== net.shown) {
      net.shown = attempt;
      net.tries = attempt;
      sendNetProgress(t, { state: 'waiting', attempt, of: net.of });
    }
    if (net.deadline && now >= net.deadline) { showOffline(winId, tabId, net.target); return; }
    if (!net.probing && now - net.lastProbe >= NET_ATTEMPT_MS) {
      net.probing = true;
      net.lastProbe = now;
      netProbe(t.view.webContents.session, net.target).then((ok) => {
        net.probing = false;
        if (tabNet(t) !== net || net.state !== 'waiting') return;   // the user moved on
        if (ok) recoverTarget(winId, tabId, net);
      }).catch(() => { net.probing = false; });
    }
    scheduleNetPoll(st, tabId);
  }
  // Reconnection is reported first, then the page opens: long enough to read the
  // green state, short enough not to feel like another wait.
  function recoverTarget(winId, tabId, net) {
    const st = windows.get(winId);
    const t = st && st.tabs.get(tabId);
    if (!t) return;
    clearTimeout(net.timer);
    net.state = 'recovered';
    t.netRecoveries = (net.recoveries || 0) + 1;
    // A durable record of the announced recovery. The page's green state lives
    // under a second and dies with the navigation that follows it, so anything
    // observing that transition from outside can miss it on a stalled machine;
    // this timestamp survives and says the same thing.
    t.netRecoveredAt = Date.now();
    sendNetProgress(t, { state: 'recovered', attempt: net.tries, of: net.of });
    setTimeout(() => {
      if (tabNet(t) !== net) return;
      const target = net.target;
      clearNet(t);
      try { t.view.webContents.loadURL(target); } catch {}
    }, NET_RECOVER_DWELL_MS);
  }
  function showOffline(winId, tabId, target) {
    const st = windows.get(winId);
    const t = st && st.tabs.get(tabId);
    if (!t) return false;
    const prev = tabNet(t);
    const recoveries = (prev && prev.recoveries) || (t.netRecoveries || 0);
    clearNet(t);
    // The offline page keeps checking by itself: a reconnection repairs the tab
    // whether or not anyone clicks Try again.
    t.net = {
      target, state: 'offline', tries: prev ? prev.tries : 0, of: prev ? prev.of : NET_ATTEMPTS,
      recoveries, grace: NET_GRACE_MS, timer: null, probing: false, offSince: Date.now(),
    };
    const u = 'dexerion://offline?t=' + encodeURIComponent(target) + '&host=' + encodeURIComponent(hostOf(target));
    t.view.webContents.loadURL(u).catch(() => {});
    sendNetProgress(t, { state: 'offline', attempt: t.net.tries, of: t.net.of });
    scheduleOfflinePoll(st, tabId);
    return true;
  }
  function scheduleOfflinePoll(st, tabId) {
    const t = st.tabs.get(tabId);
    const net = tabNet(t);
    if (!net || net.state !== 'offline') return;
    clearTimeout(net.timer);
    const waited = Date.now() - (net.offSince || Date.now());
    net.timer = setTimeout(() => { pollOffline(st.id, tabId); }, waited > NET_OFFLINE_SLOW_AFTER ? NET_OFFLINE_SLOW_MS : NET_OFFLINE_MS);
  }
  async function pollOffline(winId, tabId) {
    const st = windows.get(winId);
    const t = st && st.tabs.get(tabId);
    const net = tabNet(t);
    if (!net || net.state !== 'offline' || net.probing) return;
    net.probing = true;
    const ok = await netProbe(t.view.webContents.session, net.target);
    net.probing = false;
    if (tabNet(t) !== net || net.state !== 'offline') return;
    if (ok) {
      if ((net.recoveries || 0) >= NET_MAX_RECOVERIES) {
        // This page has been handed back and died again enough times; keep the
        // offline page up and let the person decide.
        sendNetProgress(t, { state: 'offline', attempt: net.tries, of: net.of, looping: true });
        scheduleOfflinePoll(st, tabId);
        return;
      }
      recoverTarget(winId, tabId, net);
      return;
    }
    scheduleOfflinePoll(st, tabId);
  }

  // ---------- inspector (Chromium DevTools, framed by Dexerion) ----------
  // Chromium's own DevTools is the only sensible inspector, and its UI is not
  // ours to restyle. So Dexerion frames it instead: the panel's header bar is
  // drawn by the shell (in the user's theme, accent and light/dark), and the
  // DevTools surface is Chromium's `devtools://` frontend hosted in a frameless
  // child window pinned to the body below that header. `setDevToolsWebContents`
  // is the only way to decide where the frontend lives; without it Electron
  // would spawn its own detached window and we would have no chrome to show.
  const INSPECT_HEAD = 30;     // header height — must match #inspector in shell.css
  const INSPECT_MIN_PAGE = 220; // the page always keeps this much of the window
  function inspectorRect(st) {
    const ins = st && st.inspector;
    if (!ins || !ins.open) return null;
    const b = st.win.getContentBounds();
    const top = chromeH(st);
    const rail = railW(st);
    const heading = Math.round(INSPECT_HEAD * uiZoom.scale(S.settings.uiZoom));
    if (ins.dock === 'right') {
      const w = Math.max(320, Math.min(Math.round(b.width * 0.46), b.width - rail - INSPECT_MIN_PAGE));
      return {
        dock: 'right',
        header: { x: b.width - w, y: top, width: w, height: heading },
        body: { x: b.width - w, y: top + heading, width: w, height: Math.max(0, b.height - top - heading) },
        page: { x: rail, y: top, width: Math.max(0, b.width - rail - w), height: Math.max(0, b.height - top) },
      };
    }
    const h = Math.max(220, Math.min(Math.round(b.height * 0.42), b.height - top - INSPECT_MIN_PAGE));
    return {
      dock: 'bottom',
      header: { x: rail, y: b.height - h, width: Math.max(0, b.width - rail), height: heading },
      body: { x: rail, y: b.height - h + heading, width: Math.max(0, b.width - rail), height: Math.max(0, h - heading) },
      page: { x: rail, y: top, width: Math.max(0, b.width - rail), height: Math.max(0, b.height - top - h) },
    };
  }
  function inspectorHost(st) {
    const ins = st.inspector;
    const t = ins && ins.tabId ? st.tabs.get(ins.tabId) : null;
    const url = (t && t.url) || '';
    if (/^https?:/i.test(url)) { try { return new URL(url).hostname; } catch {} }
    if (/^file:/i.test(url)) { try { return decodeURIComponent(url.split('/').pop() || 'file'); } catch { return 'file'; } }
    if (/^dexerion:\/\//i.test(url)) return url.replace(/^dexerion:\/\//i, '').split(/[?#]/)[0] || 'newtab';
    return url;
  }
  function openInspector(winId, tabId, x, y, opts = {}) {
    const st = windows.get(winId);
    if (!st) return false;
    const t = st.tabs.get(tabId || st.active);
    if (!t) return false;
    // The inspector is docked geometry around the page: video fullscreen hands
    // the window over first so the panel never docks against a fullscreen view.
    if (st.htmlFullscreen) exitHtmlFullscreen(winId);
    if (!st.inspector) st.inspector = { open: false, dock: 'bottom', tabId: null, win: null };
    const ins = st.inspector;
    // A different tab means a different DevTools target, so start over.
    if (ins.open && ins.tabId !== t.id) closeInspector(winId);
    if (!t.view) wakeTab(winId, t.id);
    if (!t.view) return false;
    const wc = t.view.webContents;
    const pick = Number.isFinite(x) && Number.isFinite(y);
    if (!ins.open) {
      // One side tool at a time: the AI sidebar and the inspector both want the
      // right edge, and the inspector is the one you opened deliberately.
      if (st.aiOpen) st.aiOpen = false;
      const devtools = new BrowserWindow({
        width: 800, height: 400, show: false, frame: false, hasShadow: false,
        skipTaskbar: true, resizable: false, parent: st.win, autoHideMenuBar: true,
        backgroundColor: S.settings.theme === 'light' ? '#f3f3f3' : '#282828',
        webPreferences: { preload: path.join(__dirname, '../../preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
      });
      ins.win = devtools;
      ins.open = true;
      ins.tabId = t.id;
      ins.fallback = false;
      ins.reason = '';
      const watchdog = setTimeout(() => checkInspectorStarted(winId), Number(opts.watchdogMs) || 6000);
      devtools.on('closed', () => {
        clearTimeout(watchdog);
        // A replaced surface (fallback, retry) also fires 'closed' — only the
        // window that is still current may clear the inspected state.
        if (ins.win !== devtools) return;
        ins.win = null;
        if (ins.open) { ins.open = false; ins.tabId = null; try { layout(winId); pushState(winId); } catch {} }
      });
      devtools.webContents.on('did-fail-load', (e, code, desc, url, isMain) => {
        if (isMain) showInspectorFallback(winId, 'load ' + code + ': ' + desc);
      });
      try { devtools.webContents.setBackgroundThrottling(false); } catch {}
      // opts.failForTest leaves the surface unloaded so the fallback path can be
      // exercised without breaking DevTools for real.
      if (!opts.failForTest) {
        wc.setDevToolsWebContents(devtools.webContents);
        wc.openDevTools({ mode: 'detach' });
      }
      // Position before showing, then show unconditionally: relying on a load
      // event (or on focus() implying show()) is how a panel ends up invisible
      // while the state says it is open.
      layout(winId);
      try { devtools.showInactive(); } catch {}
      // Chromium's DevTools frontend draws its panels when its document counts as
      // visible. A freshly shown, unfocused child window can therefore paint the
      // tab strip with EMPTY panels — the "blank inspector" a user sees. Force the
      // repaint, twice: once now and once when the frontend has finished loading.
      const kickSurface = () => {
        try { if (devtools.isDestroyed()) return; devtools.webContents.invalidate(); } catch {}
        try {
          if (devtools.isDestroyed()) return;
          // Restore through layout(), never a stale snapshot: overlapping kicks
          // (DevTools fires did-finish-load per navigation) used to restore
          // each other's +1 and ratchet the surface taller on every open.
          const b = devtools.getBounds();
          devtools.setBounds({ ...b, height: b.height + 1 });
          setTimeout(() => { try { if (devtools.isDestroyed()) return; layout(winId); } catch {} }, 60);
        } catch {}
      };
      kickSurface();
      devtools.webContents.on('did-finish-load', () => setTimeout(kickSurface, 250));
      if (pick) setTimeout(() => { try { if (!devtools.isDestroyed()) devtools.focus(); } catch {} }, 250);
      if (pick) {
        // Selecting the node needs the frontend to be up; a short beat is enough
        // and never blocks the click that asked for it.
        setTimeout(() => { try { wc.inspectElement(Math.round(x), Math.round(y)); } catch {} }, 700);
      }
    } else if (pick) {
      try { wc.inspectElement(Math.round(x), Math.round(y)); } catch {}
      try { ins.win.focus(); } catch {}
    }
    layout(winId);
    pushState(winId);
    return true;
  }
  function closeInspector(winId) {
    const st = windows.get(winId);
    const ins = st && st.inspector;
    if (!ins || !ins.open) return false;
    const t = ins.tabId ? st.tabs.get(ins.tabId) : null;
    const w = ins.win;
    ins.open = false;
    ins.tabId = null;
    ins.win = null;
    ins.fallback = false;
    try { if (t) t.view.webContents.closeDevTools(); } catch {}
    if (w) inspectorWindows.delete(w);
    try { if (w && !w.isDestroyed()) w.destroy(); } catch {}
    layout(st.id);
    pushState(st.id);
    return true;
  }
  // Never leave an empty rectangle where the inspector should be. When Chromium's
  // frontend does not come up (failed load, or nothing loaded at all within the
  // watchdog), the panel is replaced by a Dexerion page that says what happened
  // and offers to try again — the same surface, in the user's theme.
  function showInspectorFallback(winId, reason) {
    const st = windows.get(winId);
    const ins = st && st.inspector;
    if (!ins || !ins.open || ins.fallback) return false;
    const old = ins.win;
    let host = null;
    try {
      host = new BrowserWindow({
        width: 600, height: 400, show: false, frame: false, hasShadow: false,
        skipTaskbar: true, resizable: false, parent: st.win, autoHideMenuBar: true,
        backgroundColor: S.settings.theme === 'light' ? '#f3f3f3' : '#282828',
        webPreferences: { preload: path.join(__dirname, '../../preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
      });
      host.webContents.once('did-finish-load', () => { try { host.showInactive(); } catch {} });
      host.on('closed', () => {
        inspectorWindows.delete(host);
        if (ins.win !== host) return;
        ins.win = null;
        ins.open = false;
        ins.fallback = false;
        try { layout(winId); pushState(winId); } catch {}
      });
      inspectorWindows.set(host, winId);
      host.loadURL('dexerion://inspector?reason=' + encodeURIComponent(String(reason || '')));
    } catch (e) { return false; }
    ins.win = host;
    ins.fallback = true;
    ins.reason = String(reason || '');
    try { if (old && !old.isDestroyed()) { inspectorWindows.delete(old); old.destroy(); } } catch {}
    layout(winId);
    pushState(winId);
    return true;
  }
  // The frontend is up when its own document is a devtools:// page; the watchdog
  // is the only thing that catches "the host window is there but nothing loaded".
  // It must not kill a frontend that is still on its way, though: Chromium's
  // DevTools frontend has been measured taking 6-12+ s to arrive on a busy
  // machine, and the old fixed 6 s deadline declared failure while the load was
  // still progressing — the person then saw "The inspector did not start" and a
  // "Try again" that would fail the same way. While a DevTools session is live
  // (or the surface is loading / has already committed to a devtools: URL), the
  // deadline is extended a bounded number of times; an idle surface with
  // DevTools closed still falls back on the first check.
  const INSPECTOR_GRACE_MS = 6000;
  const INSPECTOR_MAX_GRACE = 4;
  function checkInspectorStarted(winId, grace) {
    const st = windows.get(winId);
    const ins = st && st.inspector;
    if (!ins || !ins.open || ins.fallback) return;
    const w = ins.win;
    let url = '';
    let loading = false;
    let expected = false;
    try {
      if (w && !w.isDestroyed()) {
        url = w.webContents.getURL();
        loading = w.webContents.isLoading();
      }
      const t = ins.tabId ? st.tabs.get(ins.tabId) : null;
      expected = Boolean(t && t.view && t.view.webContents && t.view.webContents.isDevToolsOpened());
    } catch { /* an unreadable surface is treated as idle */ }
    const used = Number(grace) || 0;
    const onItsWay = loading || expected || /^devtools:/.test(url);
    if (!/^devtools:/.test(url) && onItsWay && used < INSPECTOR_MAX_GRACE) {
      setTimeout(() => checkInspectorStarted(winId, used + 1), INSPECTOR_GRACE_MS);
      return;
    }
    if (!/^devtools:/.test(url)) showInspectorFallback(winId, url ? 'unexpected surface' : 'nothing loaded');
  }
  function setInspectorDock(winId, dock) {
    const st = windows.get(winId);
    const ins = st && st.inspector;
    if (!ins || !ins.open) return false;
    const want = dock === 'right' ? 'right' : 'bottom';
    if (want === ins.dock) return true;
    ins.dock = want;
    layout(winId);
    pushState(winId);
    return true;
  }

  // ---------- accent selection highlight ----------
  // Chromium paints the same stock blue selection on every site. Dexerion tints
  // it with the user's accent instead — the treatment dexerion:// pages already
  // get (assets/page-theme.css) — so highlighting text reads as this browser's.
  // Injected as a USER-origin stylesheet, which the page's CSP cannot block. It
  // needs !important: plain user declarations rank BELOW author ones in the
  // cascade, so without it a site that styles ::selection keeps its own colour
  // (a user+!important declaration is the one level nothing on the page beats).
  const SELECTION_ALPHA = 0.45;
  function selectionCss(accent) {
    const hex = /^#([0-9a-f]{6})$/i.exec(String(accent || ''));
    const plain = hex
      ? `rgba(${parseInt(hex[1].slice(0, 2), 16)},${parseInt(hex[1].slice(2, 4), 16)},${parseInt(hex[1].slice(4, 6), 16)},${SELECTION_ALPHA})`
      : accent;
    // color-mix keeps the accent's hue instead of darkening towards transparent
    // black; the rgba() line above is the fallback for older engines.
    return `::selection{background:${plain} !important;background:color-mix(in srgb, ${accent} ${Math.round(SELECTION_ALPHA * 100)}%, transparent) !important}`;
  }
  function accentSelectionCss() { return selectionCss((S.settings && S.settings.accent) || DEFAULT_ACCENT); }
  // Replace (don't stack) the previous sheet, so switching the accent never
  // leaves the old colour behind.
  function applySelectionAccent(wc) {
    if (!wc || wc.isDestroyed()) return;
    const css = accentSelectionCss();
    Promise.resolve(wc.insertCSS(css, { cssOrigin: 'user' }))
      .then((key) => {
        const prev = wc.__dexSelectionKey;
        wc.__dexSelectionKey = key;
        if (prev) wc.removeInsertedCSS(prev).catch(() => {});
      })
      .catch(() => {});
  }
  // webContents.insertCSS only reaches the main frame. Subframes get a
  // constructed stylesheet instead — adoptedStyleSheets is also outside CSP's
  // reach, so this works on strict pages too.
  function applySelectionAccentToFrame(frame) {
    try {
      frame.executeJavaScript(`(() => { try {
        const css = ${JSON.stringify(accentSelectionCss())};
        if (document.__dexSelCss === css) return true;
        const ss = new CSSStyleSheet(); ss.replaceSync(css);
        ss.__dexSel = true;
        document.adoptedStyleSheets = [...(document.adoptedStyleSheets || []), ss];
        document.__dexSelCss = css;
        return true;
      } catch (e) { return false; } })()`).catch(() => {});
    } catch {}
  }
  function applySelectionAccentAll() {
    for (const st of windows.values()) {
      for (const t of st.tabs.values()) {
        // Slept tabs have no view until woken — skipping them here keeps an
        // accent change from throwing mid-broadcast and aborting the loop.
        if (!t || !t.view) continue;
        let wc = null;
        try { wc = t.view.webContents; } catch { continue; }
        if (!wc || wc.isDestroyed()) continue;
        applySelectionAccent(wc);
        try {
          for (const f of wc.mainFrame.framesInSubtree) if (!f.isMainFrame) applySelectionAccentToFrame(f);
        } catch {}
      }
    }
  }

  function retryTarget(raw, allowInternal = false) {
    const web = parity.webUrl(raw);
    if (web) return web.href;
    if (!allowInternal || typeof raw !== 'string' || raw.length > 8192) return null;
    if (raw === 'about:blank' || /^dexerion:\/\//i.test(raw)) return raw;
    return null;
  }

  function wireTabEvents(winId, tabId, wc) {
    sleepGuard.watch(wc);
    // Tracks real document changes, including same-URL reloads, for pending
    // tab consent. Frame input does not invalidate a tab list.
    wc.on('did-start-navigation', (_e, details, _inPage, mainFrame) => {
      if (details?.isMainFrame ?? mainFrame ?? true) {
        tabReadDocumentEpoch.set(wc, (tabReadDocumentEpoch.get(wc) || 0) + 1);
      }
    });
    const leaveOmnibox = () => {
      const st = windows.get(winId);
      if (st && st.active === tabId) st.win.webContents.send('dex:omnibox-release', tabId);
    };
    // A native page view is outside the shell DOM. Dismiss address-bar rows
    // when the pointer goes into the page, without dismissing New Tab's own
    // embedded suggestions on a click into that input (or an option).
    function closeShellSuggestions() {
      const request = suggestRequests.get(winId);
      if (request && !request.tab && windows.get(winId)?.active === tabId) closeSuggest(winId);
    }
    wc.on('focus', () => selectSplitPane(windows.get(winId), tabId));
    wc.on('before-mouse-event', (event, mouse) => {
      if (snipInputLocked(windows.get(winId))) { event.preventDefault(); return; }
      if (mouse?.type === 'mouseDown') {
        selectSplitPane(windows.get(winId), tabId);
        leaveOmnibox();
      }
      if (mouse?.type === 'mouseDown' || mouse?.type === 'mouseWheel') closeShellSuggestions();
    });
    wc.on('before-input-event', (ev, input) => {
      if (!input) return;
      const st = windows.get(winId);
      if (snipInputLocked(st)) { ev.preventDefault(); return; }
      if (input.type === 'keyDown') {
        selectSplitPane(st, tabId);
        closeShellSuggestions();
        if (st?.active === tabId) closeOptionsMenu(st);
      }
      if (st && st.active === tabId && input.type === 'keyDown' && !input.isAutoRepeat) {
        const mod = process.platform === 'darwin' ? input.meta : input.control;
        const key = input.key.toLowerCase();
        const command = !input.alt && (mod
          ? (input.shift ? ({ d: 'bookmark-all-tabs', e: 'tab-search', p: 'new-private-window', '+': 'zoom-in' })[key] : ({
            f: 'find-page', k: 'command-palette', p: 'print', s: 'save-page',
            '=': 'zoom-in', '+': 'zoom-in', '-': 'zoom-out', '0': 'zoom-reset',
          })[key])
          : ({ f9: 'reader', f11: 'fullscreen' })[key]);
        if (command) {
          ev.preventDefault();
          let invocation;
          // The native child has focus here, before the shell receives the shortcut.
          // Record only this live view/document; ordinary shell openers stay local.
          if ((command === 'tab-search' || command === 'command-palette') &&
              !st.commandPaletteOpen && !st.htmlFullscreen && wc.isFocused()) {
            invocation = st.commandPaletteSequence = (st.commandPaletteSequence || 0) + 1;
            st.commandPalettePending = { invocation, wc, tabId, workspace: st.activeWorkspace,
              epoch: tabReadDocumentEpoch.get(wc) || 0 };
          }
          st.win.webContents.focus();
          if (invocation === undefined) st.win.webContents.send('dex:menu', command);
          else st.win.webContents.send('dex:menu', command, invocation);
          return;
        }
      }
      // Esc must always leave video fullscreen. Chromium normally exits and
      // fires leave-html-full-screen, but if that event ever fails to arrive
      // (the Electron bug class that used to wedge a window until force-close),
      // verify shortly after and force the exit from here.
      if (input.type === 'keyDown' && input.key === 'Escape') {
        const st = windows.get(winId);
        if (st && st.htmlFullscreen && st.htmlFullscreenTab === tabId) {
          const restore = st.fsRestore;
          setTimeout(() => {
            const cur = windows.get(winId);
            if (!cur || !cur.htmlFullscreen || cur.htmlFullscreenTab !== tabId) return;
            // The same tab may have started a new fullscreen run since Escape.
            if (process.platform === 'win32' && cur.fsRestore !== restore) return;
            try { wc.executeJavaScript('document.exitFullscreen()', true).catch(() => {}); } catch {}
            try { exitHtmlFullscreen(winId); } catch {}
          }, 350);
        }
      }
    });
    watchOptionsMenuKeys(windows.get(winId), wc);
    wc.on('found-in-page', (_event, result) => {
      const st = windows.get(winId);
      if (st && st.active === tabId) st.win.webContents.send('dex:find-result', { ...result, tabId });
    });
    // Video fullscreen in this tab: the transitions below own the window
    // (tabs run with disableHtmlFullscreenWindowResize, so Electron's built-in
    // window-resize path never runs and nothing is left to auto-restore).
    wc.on('enter-html-full-screen', () => {
      try { enterHtmlFullscreen(winId, tabId); } catch {}
    });
    wc.on('leave-html-full-screen', () => {
      const st = windows.get(winId);
      if (st && st.htmlFullscreen && st.htmlFullscreenTab === tabId) {
        try { exitHtmlFullscreen(winId); } catch {}
      }
    });
    // Chrome's loading signal also covers subresources after the document
    // has committed. Keep that old spinner cap separate from the case where
    // the user is still waiting for the first main-frame response.
    let loadTimer = null, navigation = 0, requestedUrl, awaitingDocument = false;
    const currentTab = () => {
      const tab = windows.get(winId)?.tabs.get(tabId);
      return tab?.view?.webContents === wc ? tab : null;
    };
    let historyVisit = null;
    function updateVisitTitle(title, finish = false) {
      const visit = historyVisit;
      if (!visit) return;
      const early = visit.remaining > 0 && performance.now() < visit.until;
      if (!early && !finish) {
        if (visit.finished) historyVisit = null;
        return;
      }
      const { tab, accountId, row, frame } = visit;
      if (navigation !== visit.navigation || currentTab() !== tab || tab.failure ||
          windows.get(winId).accountId !== accountId || wc.isDestroyed() ||
          wc.mainFrame !== frame || frame.isDestroyed() || frame.detached || wc.getURL() !== row.url) {
        historyVisit = null;
        return;
      }
      if (finish) {
        // Consume even a blank or unchanged finish. Never extend the event budget.
        if (visit.finished) return;
        visit.finished = true;
        if (!early) historyVisit = null;
      }
      if (typeof title !== 'string' || !title.trim() || title === row.title || wc.getTitle() !== title) return;
      if (finish) {
        const address = row.url.replace(/^https?:\/\//i, '');
        if (title.trim() === row.url || title.trim() === address || title.trim() === address.replace(/\/$/, '')) return;
      }
      // Other tabs can prepend visits. Recheck by identity only if our slot
      // moved. Deletion, clear and eviction must never recreate a visit.
      const rows = accountCache.get(accountId)?.history;
      if (!rows) return;
      if (rows[visit.index] !== row) visit.index = rows.indexOf(row);
      if (visit.index < 0) { historyVisit = null; return; }
      row.title = title;
      if (!finish) visit.remaining--;
      // A title correction must never delay an existing account save.
      const pending = accountTimers.get(accountId);
      if (pending) pending.scopes.add('navigation');
      else saveAcc(accountId, 'navigation');
    }
    function notePlayer(delta) {
      if (!currentTab() || wc.isDestroyed()) return;
      const before = playingMedia.get(wc) || 0;
      const now = Math.max(0, Math.min(4096, before + delta));
      if (now > 0) playingMedia.set(wc, now);
      else playingMedia.delete(wc);
      if (Boolean(before) !== Boolean(now) && isPresented(windows.get(winId), tabId)) applyPowerPlan('media');
    }
    function forgetPlayers() {
      if (playingMedia.delete(wc)) applyPowerPlan('media-ended');
    }
    wc.on('media-started-playing', () => notePlayer(1));
    wc.on('media-paused', () => notePlayer(-1));
    const owner = windows.get(winId);
    if (owner && !owner.private && !owner.preview)
      websiteZoom.bind(wc, owner.accountId, () => Boolean(currentTab()));
    const clearWatchdog = () => { clearTimeout(loadTimer); loadTimer = null; };
    const armWatchdog = () => {
      clearWatchdog();
      const seen = navigation;
      loadTimer = setTimeout(() => {
        loadTimer = null;
        const tab = currentTab();
        if (!tab || wc.isDestroyed() || seen !== navigation) return;
        if (awaitingDocument && wc.isLoadingMainFrame()) {
          // Keep Stop available. Do not replace the previous content, issue
          // another request, or assume a response will never arrive.
          if (!tab.stalledNavigation) tabPatch(winId, tabId, { stalledNavigation: true, loading: true });
        } else if (tab.loading) {
          tabPatch(winId, tabId, { loading: false });
        }
      }, 30000);
      loadTimer.unref();
    };
    wc.once('destroyed', () => {
      forgetPlayers();
      clearSizingPreview(windows.get(winId), wc);
      sizingGesture.delete(wc);
      clearWatchdog();
      firstNoDocument.cancel(wc);
      const st = windows.get(winId);
      clearTabCredentials(st, wc);
      if (st && !st.win.isDestroyed()) brokenSplitPane(st, tabId);
    });
    function markFailure(kind, target) {
      const tab = currentTab();
      if (!tab) return;
      clearWatchdog();
      awaitingDocument = false;
      tabPatch(winId, tabId, { failure: { kind, target }, stalledNavigation: false, loading: false });
      brokenSplitPane(windows.get(winId), tabId);
    }
    wc.on('did-start-navigation', (event, oldUrl, oldInPlace, oldMainFrame) => {
      const url = event.url ?? oldUrl;
      if (!(event.isMainFrame ?? oldMainFrame)) return;
      historyVisit = null;
      clearCredentialChoice(windows.get(winId), wc);
      if (event.isSameDocument ?? oldInPlace) { clearTabIdentifier(wc); return; }
      clearSizingPreview(windows.get(winId), wc);
      sizingGesture.delete(wc);
      advanceTabIdentifier(wc, 'start', url);
      forgetPlayers();
      nowPlaying.forgetDocument(wc);
      clearCredentialPrompt(windows.get(winId), wc);
      advanceTabCredential(wc, 'start', url);
      if (typeof url !== 'string' || /^chrome-error:/i.test(url)) { firstNoDocument.cancel(wc); return; }
      firstNoDocument.started(wc, url);
      navigation += 1;
      requestedUrl = url;
      awaitingDocument = /^https?:\/\//i.test(url);
      const tab = currentTab();
      if (tab && (!tab.loading || tab.failure || tab.stalledNavigation)) {
        tabPatch(winId, tabId, { loading: true, failure: null, stalledNavigation: false });
      }
      nowPlaying.sync(windows.get(winId));
      // A replacement navigation may begin while WebContents is already
      // loading, in which case did-start-loading need not fire again.
      armWatchdog();
    });
    wc.on('did-redirect-navigation', (event, url, _inPlace, mainFrame) => {
      if (event.isMainFrame ?? mainFrame) {
        firstNoDocument.cancel(wc); // no guessing or retrying a redirect chain
        requestedUrl = event.url ?? url;
        advanceTabCredential(wc, 'redirect', requestedUrl);
        advanceTabIdentifier(wc, 'redirect', requestedUrl);
        awaitingDocument = /^https?:\/\//i.test(requestedUrl || '');
      }
    });
    wc.on('did-start-loading', () => { tabPatch(winId, tabId, { loading: true }); armWatchdog(); });
    wc.on('did-stop-loading', () => {
      const tab = currentTab();
      if (!tab || (awaitingDocument && wc.isLoadingMainFrame())) return;
      clearWatchdog();
      awaitingDocument = false;
      const patch = { loading: false, stalledNavigation: false };
      if (!tab.failure) patch.url = wc.getURL();
      tabPatch(winId, tabId, patch);
    });
    wc.on('page-title-updated', (e, title) => {
      updateVisitTitle(title);
      tabPatch(winId, tabId, { title });
    });
    wc.on('page-favicon-updated', (e, favs) => {
      tabPatch(winId, tabId, { favicon: favs && favs.length ? favs[0] : undefined });
    });
    wc.on('render-process-gone', (_event, details) => {
      historyVisit = null;
      forgetPlayers();
      clearSizingPreview(windows.get(winId), wc);
      sizingGesture.delete(wc);
      firstNoDocument.cancel(wc);
      clearTabCredentials(windows.get(winId), wc);
      const tab = currentTab();
      if (!tab || wc.isDestroyed() || details.reason === 'clean-exit') return;
      debugNavigation?.('renderer exit', details.reason);
      // Do not infer that this was a network failure (or auto-reload a tab).
      // Capture a safe retry address without surfacing process details.
      const target = retryTarget(tabNet(tab)?.target || wc.getURL() || tab.url, true);
      clearNet(tab);
      navigation += 1;
      const st = windows.get(winId);
      if (st?.htmlFullscreenTab === tabId) exitHtmlFullscreen(winId);
      markFailure('renderer', target);
      nowPlaying.sync(st);
    });
    wc.on('did-fail-load', (_event, code, _description, failedUrl, isMainFrame) => {
      if (isMainFrame && (!failedUrl || failedUrl === historyVisit?.row.url)) historyVisit = null;
      // Ignore subframe failures, displaced navigations and downloads
      // (ERR_ABORTED). None is a failed tab navigation.
      if (isMainFrame && code !== -3) clearTabCredentials(windows.get(winId), wc);
      if (!isMainFrame || code === -3 || !currentTab()) return;
      debugNavigation?.('main frame load failed', code);
      const target = failedUrl || wc.getURL();
      const safeTarget = retryTarget(target);
      const requested = retryTarget(requestedUrl);
      if (safeTarget && requested && safeTarget.split('#')[0] !== requested.split('#')[0]) return;
      clearWatchdog();
      awaitingDocument = false;
      tabPatch(winId, tabId, { loading: false, stalledNavigation: false });
      // Pomodoro restriction and existing connecting/offline UX take priority.
      if (pomoBlocked(target)) {
        wc.loadURL(blockedUrl(target, pomodoro.blockInfo(target))).catch(() => {});
        return;
      }
      if (code === -20) return; // an extension deliberately blocked the page
      const seen = navigation;
      const fail = () => {
        if (!safeTarget || navigation !== seen || !currentTab()) return;
        markFailure(code <= -200 && code > -300 ? 'certificate' : 'navigation', safeTarget);
      };
      const verdict = offlineVerdict(code, { isMainFrame, url: target, online: net.isOnline() });
      if (verdict === 'offline') startWaiting(winId, tabId, target);
      else if (verdict === 'maybe') {
        connectivityOk().then((ok) => {
          if (navigation !== seen || !currentTab()) return;
          if (ok) fail();
          else startWaiting(winId, tabId, target);
        }).catch(fail);
      } else fail();
    });
    wc.on('did-navigate', (_event, url, status) => {
      onboardingThemeDrafts.delete(wc);
      historyVisit = null;
      firstNoDocument.didCommit(wc);
      advanceTabCredential(wc, 'commit', url, status);
      advanceTabIdentifier(wc, 'commit', url, status);
      awaitingDocument = false;
      // The user went somewhere themselves: stop waiting on the old target.
      const navSt = windows.get(winId);
      const navTab = navSt && navSt.tabs.get(tabId);
      const net = tabNet(navTab);
      if (net && net.state === 'waiting' && !/^dexerion:\/\/(connecting|offline)/i.test(url)) clearNet(navTab);
      if (!navTab || navTab.view?.webContents !== wc || navTab.failure) return;
      // Late success clears the notice. Give any subresources the same
      // bounded spinner window without presenting a stalled-page notice.
      if (navTab.stalledNavigation) armWatchdog();
      // Drop the previous page's favicon immediately so it never lingers.
      tabPatch(winId, tabId, { url, favicon: undefined, stalledNavigation: false });
      if (shouldRecord(url)) {
        const row = addHistory(winId, { url, title: wc.getTitle() });
        // Bound title events independently of a slow document’s one finish.
        historyVisit = { row, index: 0, navigation, tab: navTab, accountId: navSt.accountId,
          frame: wc.mainFrame, finished: status >= 400, until: performance.now() + 1000, remaining: 5 };
      }
      trackTopSite(winId, url);
    });
    wc.on('did-finish-load', () => {
      if (currentTab()?.failure) return;
      const url = wc.getURL();
      tabPatch(winId, tabId, { url, title: wc.getTitle(), loading: false });
      // A real page loaded, so the connection works: the next failure gets a
      // fresh set of attempts. Internal pages keep the wait alive.
      if (!/^dexerion:\/\//i.test(url)) {
        const finSt = windows.get(winId);
        const finTab = finSt && finSt.tabs.get(tabId);
        if (finTab && tabNet(finTab)) clearNet(finTab);
        if (finTab) finTab.netRecoveries = 0;   // a page loaded: the connection is good again
      } else {
        // A progress push sent while the waiting page was still loading is lost
        // with the document, so the count is handed over again once it is ready.
        const finSt = windows.get(winId);
        const finTab = finSt && finSt.tabs.get(tabId);
        const finNet = finTab && tabNet(finTab);
        if (finNet && finNet.state === 'waiting') { startNetClock(finNet); tickNet(winId, tabId); }
      }
      // Web Store detection: notify shell to offer in-Dexerion install.
      if (/chromewebstore\.google\.com\/detail\//i.test(url)) {
        const st = windows.get(winId);
        if (st) st.win.webContents.send('dex:store-detected', { tabId, url });
      }
    });
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      // A fragment or SPA route changes the current address without loading
      // a new document. An iframe's own route must never become the tab URL.
      if (isMainFrame) {
        historyVisit = null;
        clearTabIdentifier(wc);
        clearCredentialChoice(windows.get(winId), wc);
        tabPatch(winId, tabId, { url });
      }
    });
    textSize.bindTabDocuments(wc, () => S.settings.fontSize);
    // Accent selection: re-apply per document (the sheet lives with the loaded
    // page) and per subframe, which insertCSS cannot reach.
    wc.on('dom-ready', () => applySelectionAccent(wc));
    wc.on('did-frame-finish-load', (e, isMainFrame, pid, rid) => {
      if (isMainFrame) {
        // Unlike did-finish-load, this event identifies the completing frame.
        const frame = historyVisit?.frame;
        if (frame && !wc.isDestroyed() && !frame.isDestroyed() && !frame.detached &&
            frame.processId === pid && frame.routingId === rid) {
          updateVisitTitle(wc.getTitle(), true);
        }
        applySelectionAccent(wc);
        return;
      }
      try { applySelectionAccentToFrame(webFrameMain.fromId(pid, rid)); } catch {}
    });
    wc.on('focus', leaveOmnibox);
    wc.on('context-menu', (e, params) => showContextMenu(winId, tabId, wc, params));
  }

  function tabPatch(winId, tabId, patch) {
    const st = windows.get(winId); const t = st && st.tabs.get(tabId);
    if (!t) return;
    Object.assign(t, patch);
    pushState(winId);
  }

  // ---------- history (per account) ----------
  function shouldRecord(url) {
    return url && !url.startsWith('dexerion://') && !url.startsWith('chrome-extension://') && !url.startsWith('about:');
  }
  function addHistory(winId, entry) {
    const st = windows.get(winId);
    const A = accData(st ? st.accountId : 'default');
    const row = { url: entry.url, title: entry.title || entry.url, at: Date.now() };
    A.history.unshift(row);
    if (A.history.length > 5000) A.history.length = 5000;
    saveAcc(st ? st.accountId : 'default', 'navigation');
    for (const w of windows.values()) w.win.webContents.send('dex:history-updated');
    return row;
  }
  function trackTopSite(winId, url) {
    try {
      const host = new URL(url).hostname;
      if (!host) return;
      const st = windows.get(winId);
      const A = accData(st ? st.accountId : 'default');
      A.topSites[host] = (A.topSites[host] || 0) + 1;
      saveAcc(st ? st.accountId : 'default', 'navigation');
    } catch {}
  }
  function pushClosed(winId, entry) {
    if (!entry.url || entry.url === 'dexerion://newtab') return;
    if (/^dexerion:\/\/welcome/i.test(String(entry.url))) return; // disposable daily page
    const st = windows.get(winId);
    if (!st || st.private || st.preview || !getAccountMeta(st.accountId)) return;
    const A = accData(st.accountId);
    if (!Array.isArray(A.closedTabs)) return;
    A.closedTabs = require('./recently-closed').appendClosedTab(A.closedTabs, entry);
    saveAcc(st.accountId);
  }

  // ---------- profile-scoped password manager ----------
  function clearCredentialSubmission(wc) {
    clearTimeout(credentialSubmissions.get(wc)?.timer);
    credentialSubmissions.delete(wc);
  }
  function clearCredentialPrompt(st, wc, notify = true) {
    if (!st) return;
    const pending = credentialPrompts.get(st.id);
    if (!pending || (wc && pending.wc !== wc)) return;
    clearTimeout(pending.timer);
    credentialPrompts.delete(st.id);
    if (notify) {
      try { st.win.webContents.send('dex:login-dismiss', pending.token); } catch {}
    }
  }
  function clearTabIdentifier(wc) {
    clearTimeout(credentialIdentifiers.get(wc)?.timer);
    credentialIdentifiers.delete(wc);
  }
  function currentIdentifier(wc) {
    const step = credentialIdentifiers.get(wc);
    if (step?.expiry > Date.now()) return step;
    if (step) clearTabIdentifier(wc);
    return null;
  }
  function advanceTabIdentifier(wc, event, url, detail) {
    const step = currentIdentifier(wc);
    if (step && !advanceIdentifier(step, event, url, detail)) clearTabIdentifier(wc);
  }
  function liveCredentialRecord(k, record) {
    const matches = profileLogins(k.profileId).filter(item => item?.origin === k.origin && item.username === record.username);
    return matches.length === 1 && matches[0] === record;
  }
  function clearTabCredentials(st, wc) {
    clearTabIdentifier(wc);
    clearCredentialSubmission(wc);
    clearCredentialPrompt(st, wc);
    clearCredentialChoice(st, wc);
  }
  function clearCredentialChoice(st, wc, notifyFrame = true) {
    const pending = st && credentialChoices.get(st.id);
    if (!pending || (wc && wc !== pending.wc)) return;
    clearTimeout(pending.timer);
    credentialChoices.delete(st.id);
    try { if (!st.win.isDestroyed()) st.win.webContents.send('dex:login-choice-dismiss', pending.token); } catch {}
    if (notifyFrame) try { pending.frame.send('dex:credential-choice-close', pending.intent); } catch {}
  }
  function isCurrentChoice(st, pending) {
    try {
      return Boolean(pending && pending.expiry > Date.now() && pending.profileId === st.accountId &&
        !st.preview && !st.private && !st.htmlFullscreen && !st.win.isMinimized() && getAccountMeta(st.accountId) &&
        st.tabs.get(st.active)?.view?.webContents === pending.wc && !pending.wc.isDestroyed() &&
        !pending.wc.isLoadingMainFrame() && pending.wc.mainFrame === pending.frame &&
        pending.frame.url === pending.href && credentialOrigin(pending.href) === pending.origin);
    } catch { return false; }
  }
  function frameOf(e) {
    try {
      const frame = e.senderFrame;
      return frame && !e.sender.isDestroyed() && frame === e.sender.mainFrame ? frame : null;
    } catch { return null; }
  }
  function credentialSender(e) {
    const frame = frameOf(e);
    if (!frame) return null;
    const origin = credentialOrigin(frame.url);
    if (!origin) return null;
    const k = chromeSender(e);
    if (!k.st || !k.tab || k.internal || k.shell || k.st.active !== k.tab ||
        k.st.preview || k.st.private || !getAccountMeta(k.st.accountId)) return null;
    return { st: k.st, frame, wc: e.sender, origin, profileId: k.st.accountId };
  }
  function profileLogins(id) {
    const data = accData(id);
    const records = data.logins;
    if (!Array.isArray(records)) return [];
    if (!records.some(record => typeof record?.secret?.enc === 'boolean')) return records;
    const migrated = credentialVault.importLegacyRows(id, records);
    if (!migrated || !profile.saveAccountLogins(id, migrated)) return records;
    data.logins = migrated;
    return migrated;
  }
  function advanceTabCredential(wc, event, url, status) {
    const candidate = credentialSubmissions.get(wc);
    if (candidate && !advanceCredentialSubmission(candidate, event, url, status)) {
      clearCredentialSubmission(wc);
    }
  }

  // ---------- downloads ----------
  function isDownloadsTab(tab) {
    return Boolean(tab && (tab.url || '').startsWith('dexerion://downloads'));
  }

  function notifyDownloads() {
    for (const st of windows.values()) {
      if (st.win.isDestroyed()) continue;
      for (const tabId of st.order) {
        const t = st.tabs.get(tabId);
        if (!t?.view || !isDownloadsTab(t)) continue;
        t.view.webContents.send('dex:downloads-updated');
      }
    }
  }

  function showDownloads(initiatingWebContents) {
    let st = null;
    if (initiatingWebContents) {
      for (const candidate of windows.values()) {
        for (const [tabId, tab] of candidate.tabs) {
          if (!tab.view) continue;   // slept tabs have no renderer to match
          if (tab.view.webContents === initiatingWebContents) {
            st = candidate;
            break;
          }
        }
        if (st) break;
      }
    }
    if (!st) st = focusedState();
    if (!st) return;
    const existing = workspaceTabs.visibleIds(st).find(tabId => isDownloadsTab(st.tabs.get(tabId)));
    if (existing) activateTab(st.id, existing);
    else newTab(st.id, 'dexerion://downloads', false);
    try { st.win.focus(); } catch {}
  }

  function downloadPathKey(value) {
    if (typeof value !== 'string' || !value || !path.isAbsolute(value)) return null;
    const normal = path.normalize(value);
    return process.platform === 'win32' ? normal.toLowerCase() : normal;
  }

  function sharedDownloadPath(rec) {
    const directories = new Map();
    return S.downloads.some(other => other !== rec && downloadRouting.sameSavePath(rec.path, other?.path, directories));
  }

  function refuseDownloadFile(rec, reason, message) {
    rec.error = message;
    pendingDownloadDeletes.delete(rec.id);
    profile.saveSoon();
    notifyDownloads();
    return { ok: false, reason, error: rec.error };
  }

  function refuseSharedDownload(rec) {
    return refuseDownloadFile(rec, 'shared-path', 'This file belongs to more than one download record. No file was deleted.');
  }

  async function removeDownload(id, trashFile) {
    const rec = S.downloads.find(download => download.id === id);
    if (!rec) return true;
    if (downloadRemovals.has(id)) return { ok: false, reason: 'busy' };
    downloadRemovals.add(id);
    try {
      if (trashFile && downloadPathKey(rec.path) && fs.existsSync(rec.path)) {
        if (sharedDownloadPath(rec)) return refuseSharedDownload(rec);
        // A folder, link or relocated target may now occupy a historical
        // download name. Never trash a replacement that is not a file.
        let stillFile = false;
        try { stillFile = fs.lstatSync(rec.path).isFile(); } catch {}
        if (!stillFile) return refuseDownloadFile(rec, 'not-a-file', 'The downloaded file is no longer at this path. Nothing was deleted.');
        try { await shell.trashItem(rec.path); }
        catch (error) {
          rec.error = 'Could not remove this downloaded file. Close it if it is in use or check permissions, then try again.';
          profile.saveSoon();
          notifyDownloads();
          return { ok: false, error: rec.error };
        }
      }
      // New transfers insert at the front during the native Trash await.
      // Remove only the original record, not whatever took its position.
      const index = S.downloads.indexOf(rec);
      if (index >= 0) S.downloads.splice(index, 1);
      downloadItems.delete(id);
      profile.saveSoon();
      notifyDownloads();
      return true;
    } finally {
      downloadRemovals.delete(id);
      pendingDownloadDeletes.delete(id);
    }
  }

  function resolveDownloadDir() {
    // The settings value is user-editable and can point at a removed drive,
    // a file, or a path with no write access. Try it first, then fall back
    // so a bad folder can never turn every download into 'interrupted'.
    const configured = (S.settings && S.settings.downloadDir && String(S.settings.downloadDir)) || '';
    const candidates = [];
    if (configured) candidates.push(configured);
    try { candidates.push(app.getPath('downloads')); } catch {}
    candidates.push(os.homedir());
    for (const dir of candidates) {
      if (!dir) continue;
      try {
        fs.mkdirSync(dir, { recursive: true });
        const usable = downloadRouting.nativeDirectory(path.resolve(dir));
        if (usable) return usable;
      } catch {}
    }
    return configured || os.homedir();
  }

  function downloadRuleFor(accountId) {
    if (!getAccountMeta(accountId)) return null;
    if (!accountDownloadRules.has(accountId)) {
      accountDownloadRules.set(accountId, downloadRouting.storedRule(profile.loadAccountDownloadRule(accountId)));
    }
    return accountDownloadRules.get(accountId);
  }

  function setupDownloadHandling(targetSes, accountId = 'default') {
    const s = targetSes || ses;
    s.on('will-download', (e, item, initiatingWebContents) => {
      const name = downloadRouting.safeDownloadName(item.getFilename());
      const routed = downloadRouting.routedDirectory(downloadRuleFor(accountId), name);
      // Old terminal records retain ownership of their recorded path too.
      const reserved = S.downloads.map(d => d?.path).filter(downloadPathKey);
      const routedPath = routed && downloadRouting.uniqueSavePath(routed, name, reserved);
      const savePath = routedPath
        || downloadRouting.uniqueSavePath(resolveDownloadDir(), name, reserved);
      if (!savePath) { e.preventDefault(); return; }
      const fileName = path.basename(savePath);
      const stage = routedPath && downloadRouting.stageRoutedPdf(routedPath);
      if (stage) stagedDownloads.add(stage);
      item.setSavePath(stage ? stage.file : savePath);
      const rec = {
        id: 'd' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
        fileName,
        path: savePath,
        url: item.getURL(),
        state: 'progressing',
        received: 0,
        total: 0,
        percent: 0,
        bytesPerSecond: 0,
        canResume: false,
        active: true,
        error: '',
        at: Date.now(),
        ...(stage ? { pendingPublication: true } : {}),
      };
      S.downloads.unshift(rec);
      downloadItems.set(rec.id, item);
      item.on('updated', (ev, state) => {
        if (rec.state === 'cancelled' || downloadItems.get(rec.id) !== item) return;
        rec.received = item.getReceivedBytes();
        rec.total = item.getTotalBytes();
        const percent = item.getPercentComplete();
        rec.percent = percent < 0 ? 0 : Math.max(0, Math.min(1, percent / 100));
        rec.bytesPerSecond = item.getCurrentBytesPerSecond() || 0;
        rec.canResume = item.canResume();
        if (state === 'interrupted') rec.state = 'interrupted';
        else {
          rec.state = item.isPaused() ? 'paused' : 'progressing';
          rec.error = '';
        }
        rec.active = rec.state === 'progressing' || rec.state === 'paused' || (rec.state === 'interrupted' && rec.canResume);
        notifyDownloads();
      });
      item.on('done', (ev, state) => {
        downloadItems.delete(rec.id);
        rec.received = item.getReceivedBytes();
        rec.total = item.getTotalBytes();
        if (stage) {
          try {
            if (rec.state === 'cancelled') state = 'cancelled';
            if (state === 'completed') {
              const reserved = S.downloads.filter(d => d !== rec).map(d => d?.path).filter(downloadPathKey);
              rec.path = downloadRouting.publishStagedPdf(stage, savePath, name, reserved, rec.received);
              rec.fileName = path.basename(rec.path);
            }
          } catch {
            state = 'interrupted';
            rec.error = 'Could not save the downloaded PDF to the chosen folder. Check the folder and retry.';
          } finally {
            if (state !== 'completed') rec.path = '';
            delete rec.pendingPublication;
            if (state === 'completed') cleanDownloadStage(stage);
            else setTimeout(() => cleanDownloadStage(stage), 250).unref();
          }
        }
        rec.percent = state === 'completed' ? 1 : rec.percent;
        rec.bytesPerSecond = 0;
        rec.canResume = false;
        rec.active = false;
        rec.state = state === 'completed' ? 'completed' : (state === 'cancelled' ? 'cancelled' : 'interrupted');
        if (state !== 'completed' && state !== 'cancelled' && !rec.error) {
          rec.error = 'Download was interrupted before it finished. You can retry it below.';
        }
        if (state === 'cancelled' && !rec.error) rec.error = '';
        if (pendingDownloadDeletes.has(rec.id)) {
          rec.state = 'cancelled';
          removeDownload(rec.id, true).catch(() => notifyDownloads());
          return;
        }
        profile.saveSoon();
        notifyDownloads();
      });
      showDownloads(initiatingWebContents);
      profile.saveSoon();
      notifyDownloads();
    });
  }

  // ---------- context menus (page + links + text + extensions API surface) ----------
  // Dexerion-styled glass popup (a frameless transparent window): native OS
  // menus cannot be styled to match the UI.
  const ctxResolvers = new Map();
  const ctxWindows = new Set();
  // A context menu is a Dexerion window, not a page. The sheet that reports a
  // result lives in one of the registered context windows, so the sender has
  // to be one of them - otherwise any page on the web could guess an id and
  // resolve somebody else's menu (the id is a timestamp plus a 6-digit
  // random number, which is brute-forceable).
  function ctxSender(e) {
    if (!e.senderFrame || e.senderFrame !== e.sender.mainFrame || e.senderFrame.url !== contextMenuUrl) return false;
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w) return false;
    // ctxWindows holds the context-menu BrowserWindows themselves.
    for (const cw of ctxWindows) if (cw === w) return true;
    return false;
  }
  ipcMain.handle('dex:ctx-result', (e, { id, index }) => {
    if (!ctxSender(e)) return 0;
    const r = ctxResolvers.get(id);
    if (r?.win.webContents === e.sender && e.senderFrame === e.sender.mainFrame) r.done(index);
    return 0;
  });
  ipcMain.handle('dex:ctx-dismiss', (e) => {
    // Dismissing a menu is Dexerion UI work. The shell and the internal
    // pages ask for it (Escape, a blur, a suggestion closing), and so does
    // the menu window itself. A page on the web must not be able to
    // dismiss the menu the person is using.
    const k = chromeSender(e);
    const fromChrome = Boolean(k.st && (k.shell || k.internal));
    if (!fromChrome && !ctxSender(e)) return false;
    closeAllCtx();
    return true;
  });
  ipcMain.handle('dex:confirm', async (e, { message, action } = {}) => {
    const { st } = needChrome(e);
    if (e.senderFrame !== e.sender.mainFrame || typeof message !== 'string' || !message.trim()) return false;
    const { response } = await showBrowserDialog(st.win, { title: 'Confirm action', type: 'danger',
      message: message.slice(0, 2048), buttons: ['Cancel', typeof action === 'string' && action.trim() ? action.slice(0, 40) : 'Confirm'],
      cancelId: 0, defaultId: 0,
    }, S.settings);
    return response === 1;
  });
  ipcMain.handle('dex:notice', async (e, message) => {
    const { st } = needChrome(e);
    if (e.senderFrame !== e.sender.mainFrame || typeof message !== 'string' || !message.trim()) return;
    await showBrowserDialog(st.win, { message: message.slice(0, 2048) }, S.settings);
  });
  function closeAllCtx() {
    for (const w of [...ctxWindows]) { try { w.destroy(); } catch {} }
    ctxWindows.clear();
    for (const wid of suggestRequests.keys()) closeSuggest(wid);
  }
  function popupMenu(items, pt, opts = {}) {
    closeAllCtx();
    return new Promise((resolve) => {
      const id = 'ctx' + Date.now() + Math.floor(Math.random() * 1e6);
      // Edge-to-edge sheet: the panel fills the window (body gutter 0, no
      // radius), so there is no exposed window surface anywhere. A floating
      // rounded panel needs per-pixel transparency, which this compositor
      // cannot do — the gutter and corners showed as raw white.
      // Chrome: the panel's own 5px padding + 1px borders (box-sizing is
      // border-box). Rows are 36px (see ctxmenu.html).
      const level = uiZoom.level(S.settings.uiZoom), zoom = uiZoom.scale(level);
      let h = 12;
      for (const it of items) h += it.separator ? 9 : 36;
      h = Math.min(h, (opts.maxHeight || 408) + 12);
      const area = screen.getDisplayNearestPoint({ x: pt.x, y: pt.y }).workArea;
      const width = Math.min(Math.round((opts.width || 300) * zoom), area.width);
      h = Math.min(Math.round(h * zoom), area.height);
      const x = Math.max(area.x, Math.min(pt.x, area.x + area.width - width - 8));
      const y = Math.max(area.y, Math.min(pt.y, area.y + area.height - h - 8));
      const win = new BrowserWindow({
        ...(opts.parent ? { parent: opts.parent } : {}),
        width, height: h, x, y: Math.round(y), frame: false, transparent: false,
        // Opaque on purpose: this compositor
        // leaves a transparent window's raw surface visible as white, which
        // showed as ugly borders around the rounded panel. The sheet panel
        // below fills the window edge-to-edge in the theme color.
        backgroundColor: (S.settings.theme || 'dark') === 'light' ? '#f6f6f4' : '#171614',
        alwaysOnTop: !opts.parent, skipTaskbar: true, resizable: false, show: false,
        hasShadow: false, icon: APP_ICON, autoHideMenuBar: true,
        webPreferences: {
          preload: path.join(__dirname, '../../preload.js'),
          contextIsolation: true, nodeIntegration: false, sandbox: true,
        },
      });
      localUiPages.set(win.webContents, contextMenuUrl);
      let settled = false;
      const done = (v) => {
        if (settled) return; settled = true;
        ctxResolvers.delete(id);
        ctxWindows.delete(win);
        try { win.destroy(); } catch {}
        resolve(v);
      };
      ctxResolvers.set(id, { win, done });
      ctxWindows.add(win);
      win.once('closed', () => done(null));
      win.once('blur', () => { if (!opts.stickyFocus) done(null); });
      win.webContents.once('did-finish-load', () => {
        win.webContents.send('dex:ctx-data', {
          id, items, variant: 'sheet', uiZoom: level, fontSize: S.settings.fontSize, menuLabel: opts.menuLabel,
          theme: S.settings.theme || DEFAULT_THEME,
          accent: S.settings.accent || DEFAULT_ACCENT,
        });
        if (opts.inactive) win.showInactive(); else win.show();
      });
      // A menu whose page never loads must never linger as an invisible
      // window (holding the app alive windowless) or park its promise.
      win.webContents.once('did-fail-load', () => done(null));
      win.loadFile(path.join(__dirname, '../renderer/ctxmenu.html'));
    });
  }
  // Builds the page context menu. Split out from showing it so the menu can be
  // inspected (and its actions driven) without a real right-click.
  function contextMenuFor(winId, tabId, wc, p) {
    const st = windows.get(winId); if (!st) return null;
    const items = [];
    const actions = [];
    const add = (label, fn, o = {}) => { items.push({ label, icon: o.icon, kbd: o.kbd, disabled: o.disabled, danger: o.danger, actionIdx: actions.length }); actions.push(fn); };
    const sep = () => items.push({ separator: true });
    if (p.linkURL) {
      if (canOpenWebWindow(p.linkURL)) {
        add('Open link in new tab', () => newTab(winId, p.linkURL, true), { icon: '＋' });
        add('Open link in new window', () => newWindow([p.linkURL]), { icon: '❐' });
      }
      add('Copy link address', () => require('electron').clipboard.writeText(p.linkURL), { icon: '⧉' });
      sep();
    }
    if (p.hasImageContents) {
      add('Save image as…', () => wc.downloadURL(p.srcURL), { icon: '⤓' });
      add('Copy image address', () => require('electron').clipboard.writeText(p.srcURL), { icon: '⧉' });
      sep();
    }
    if (p.selectionText) {
      add('Copy', () => wc.copy(), { icon: '⧉', kbd: 'Ctrl C' });
      add(`Search Dexerion for “${p.selectionText.slice(0, 32)}”`, () => newTab(winId, resolveInput(p.selectionText), false), { icon: '⌕' });
      add('Ask Dexerion AI about selection', () => stashAiPrompt(winId, { kind: 'selection', text: String(p.selectionText || '') }), { icon: '✦' });
      sep();
    } else {
      add('Ask Dexerion AI about this page', () => stashAiPrompt(winId, { kind: 'page', text: '' }), { icon: '✦' });
    }
    add('Back', () => wc.goBack(), { icon: '←', disabled: !wc.navigationHistory.canGoBack() });
    add('Forward', () => wc.goForward(), { icon: '→', disabled: !wc.navigationHistory.canGoForward() });
    add('Reload', () => wc.reload(), { icon: '↻', kbd: 'Ctrl R' });
    sep();
    add('Save page as…', () => wc.downloadURL(wc.getURL()), { icon: '⤓' });
    add('Print…', () => wc.print(), { icon: '🖨' });
    sep();
    // Chromium's DevTools, framed by Dexerion (see the inspector section above).
    add('Inspect element', () => openInspector(winId, tabId, p.x, p.y), { icon: '⌗', kbd: 'F12' });
    // Note: extension-contributed chrome.contextMenus entries are not shown
    // in this custom menu (see EXTENSIONS.md limitations).
    return { items, actions };
  }
  function showContextMenu(winId, tabId, wc, p) {
    const built = contextMenuFor(winId, tabId, wc, p);
    if (!built) return;
    const { items, actions } = built;
    const st = windows.get(winId);
    let pt = screen.getCursorScreenPoint();
    if (p.menuSourceType === 'keyboard' && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      const bounds = st.win.getContentBounds();
      const view = st.tabs.get(tabId)?.view?.getBounds();
      if (view) pt = { x: bounds.x + view.x + p.x, y: bounds.y + view.y + p.y };
    }
    popupMenu(items, { x: pt.x + 2, y: pt.y + 2 }, { parent: st.win, menuLabel: 'Page actions' }).then((idx) => {
      if (idx == null || idx < 0) return;
      const item = items[idx];
      if (item && !item.separator && !item.disabled && actions[item.actionIdx]) {
        try { actions[item.actionIdx](); } catch {}
      }
    });
  }

  // ---------- state sync to shell ----------
  function accountPublic(id) {
    const m = getAccountMeta(id) || { id, name: id, color: '#35c4ff' };
    return {
      id: m.id, name: m.name, email: m.email || '', color: m.color || '#35c4ff',
      googleEmail: m.googleEmail || '', activeEmail: m.activeEmail || '',
      avatar: m.avatar ? 'dexerion://avatar/' + m.id : '',
    };
  }
  function serial(winId) {
    const st = windows.get(winId);
    if (!st) return null;
    const A = accData(st.accountId);
    const active = st.active;
    const draftTheme = onboardingThemeDrafts.get(st.tabs.get(active)?.view?.webContents);
    const visible = workspaceTabs.visibleIds(st);
    const groupIds = new Set(visible.map(id => st.tabs.get(id)?.groupId).filter(Boolean));
    return {
      winId, active, activeWorkspace: st.activeWorkspace, split: st.split ? [...st.split] : null,
      workspaces: [...st.workspaces.values()].map(({ id, name }) => ({ id, name })),
      memNotice: st.memNotice ? { ...st.memNotice } : null,
      navigationWaiting: Boolean(st.tabs.get(active)?.stalledNavigation),
      tabFailure: (() => {
        const failure = st.tabs.get(active)?.failure;
        // Never expose the failed URL, request body, or Chromium's detail to
        // the chrome panel. The retry address stays with the tab in main.
        return failure ? { kind: failure.kind, canRetry: Boolean(failure.target) } : null;
      })(),
      account: accountPublic(st.accountId),
      accounts: listAccounts().map(a => accountPublic(a.id)),
      defaultAccountId: S.defaultAccountId || 'default',
      tabs: visible.map(id => {
        const t = st.tabs.get(id);
        const wc = t.view && t.view.webContents;
        let canBack = false, canForward = false;
        if (!skipMissingNavHistoryProbe || wc != null) {
          try { canBack = wc.navigationHistory.canGoBack(); canForward = wc.navigationHistory.canGoForward(); } catch {}
        }
        return { id, title: t.title, url: t.url, loading: t.loading, favicon: t.favicon, canBack, canForward, groupId: t.groupId || null, pinned: Boolean(t.pinned), sleeping: Boolean(t.sleeping),
          ...(t.pinned && t.lazy ? { lazy:true } : {}),
          ...(t.pinned && t.sidebarBookmarkUrl ? { sidebarBookmarkUrl:t.sidebarBookmarkUrl } : {}) };
      }),
      groups: [...st.groups.values()].filter(group => groupIds.has(group.id)),
      bookmarks: A.bookmarks,
      starredShortcuts: starredShortcuts(A.bookmarks, true),
      bookmarksBar: S.settings.showBookmarksBar,
      ui: {
        fontSize: S.settings.fontSize,
        uiZoom: uiZoom.level(S.settings.uiZoom),
        theme: S.settings.theme || DEFAULT_THEME,
        accent: S.settings.accent || DEFAULT_ACCENT,
        ...(draftTheme ? { onboardingTheme: draftTheme } : {}),
        verticalTabs: true,
        skin: uiSkin(),
        // The inspector's geometry travels with the state so the shell's header
        // bar lands exactly on the panel the main process laid out.
        inspector: (() => {
          const r = inspectorRect(st);
          if (!r) return null;
          const ins = st.inspector;
          return { dock: r.dock, header: r.header, host: inspectorHost(st), fallback: Boolean(ins && ins.fallback), reason: (ins && ins.reason) || '' };
        })(),
      },
      extensions: extensions.records().map(r => ({ id: extensions.displayId(r), name: r.name, version: r.version, description: r.description, enabled: r.enabled, unpacked: r.unpacked, loadError: r.loadError })),
       downloads: S.downloads.slice(0, 20),
       aiOpen: Boolean(st.aiOpen),
       pomodoro: pomodoro.state(),
       pomoAudio: st.id === lastAudioWin,
       tasks: tasksPublic(st.accountId),
     };
  }
  function pushState(winId) {
    const st = windows.get(winId); if (!st) return;
    st.win.webContents.send('dex:state', serial(winId));
  }
  function broadcast(ch, ...args) {
    for (const st of windows.values()) st.win.webContents.send(ch, ...args);
  }
  // Publish the same small committed palette to the window chrome and the
  // open internal documents. Updating chrome must not depend on tab layout.
  function broadcastUiTheme() {
    const theme = S.settings.theme || DEFAULT_THEME, accent = S.settings.accent || DEFAULT_ACCENT;
    const appearance = { theme, accent, fontSize: S.settings.fontSize };
    const chrome = { ...appearance, uiZoom: uiZoom.level(S.settings.uiZoom) };
    privateWindows?.setAppearance(theme, accent, chrome.uiZoom);
    for (const st of windows.values()) {
      try { st.win.webContents.send('dex:ui-theme', chrome); } catch {}
      try { st.optionsMenu?.view?.webContents.send('dex:options-ui-zoom', chrome.uiZoom); } catch {}
      const suggestion = suggestRequests.get(st.id);
      if (suggestion?.anchor && st.suggestView?.ready) paintSuggest(st, suggestion);
      for (const t of st.tabs.values()) {
        if (!t?.view) continue;
        try {
          const wc = t.view.webContents;
          const firstParty = /^dexerion:\/\/(?!assets(?:[/?#]|$)|avatar(?:[/?#]|$))/i.test(wc.getURL());
          wc.send('dex:ui-theme', firstParty ? chrome : appearance);
        } catch {}
      }
      for (const views of [reportOverlayState, siteOverlayState, snipState]) {
        try { views.get(st.id)?.view?.webContents.send('dex:ui-theme', chrome); } catch {}
      }
    }
  }

  // ---------- persistence / session restore ----------
  // A window closed a moment ago is usually part of a quit: menu Quit, "X" on
  // each window, or a WM_CLOSE sweep all close every window back-to-back. Its
  // row stays in the saved session until the burst settles, so relaunching
  // restores every window. A window closed deliberately (the app keeps
  // running) drops out of the session once CLOSE_GRACE_MS passes with no
  // further closes. Without this, a multi-window quit saved only the last
  // window closed — every other window was silently dropped from the session.
  const CLOSE_GRACE_MS = 5000;
  const MAX_STARTUP_WINDOWS = 10;
  const pendingRows = new Map(); // winId -> row of a window closed within the grace
  const deferredRestoreRows = new Map(); // token -> intact session row with no native window
  let lastRowWids = [];          // ordered native window IDs and deferred row tokens
  let shrinkTimer = null;

  // Only a confirmed close relinquishes the first window's priority. A
  // same-account shell can finish loading on either side of that event,
  // including a new normal window opened after the original was closed.
  let pendingStartup = null;
  function finishStartup() {
    const batch = pendingStartup;
    if (!batch || batch.draining || batch.retiring) return;
    const { id, accountId, links } = batch;
    const eligible = st => st && st.accountId === accountId && !st.preview && !st.private &&
      st.readyForExternalLinks && !st.win.isDestroyed() && getAccountMeta(accountId);
    batch.draining = true;
    try {
      // A close or another shell-ready event can fire inside newTab. The
      // outer loop reselects after each attempt, including a throwing one.
      while (pendingStartup === batch && !batch.retiring) {
        const original = windows.get(id);
        const target = original || [...windows.values()].find(eligible);
        if (!eligible(target)) return;
        if (links.length) {
          // An exception may follow a tab side effect. Consume only the
          // attempted URL and retain the untouched tail in the capped FIFO.
          appendExternalTab(target, links.shift());
          // Even the final append can close its shell. Select a live owner
          // for the once-only startup hooks without retrying that URL.
          continue;
        }
        pendingStartup = null;
        try { batch.complete(target.id, !original, eligible); } catch { /* startup hooks are best effort */ }
        return;
      }
    } finally {
      batch.draining = false;
    }
  }

  function restorableTabUrl(url, accountId) {
    const match = /^dexerion:\/\/reader\/([^/?#]+)/.exec(String(url));
    if (!match) return url;
    const article = readerPages.get(match[1]);
    return article?.accountId === accountId ? article.source : 'dexerion://newtab';
  }
  function snapshotRow(st) {
    if (st.pendingRestore) return st.pendingRestore;
    // Startup-only pages are not part of the browsing session.
    const keep = st.order.filter(id => {
      const t = st.tabs.get(id);
      return t && !isOnboardingUrl(t.url) && !/^dexerion:\/\/welcome/i.test(String(t.url || ''));
    });
    return {
      accountId: st.accountId,
      activeIndex: keep.indexOf(st.active),
      activeWorkspace: st.activeWorkspace,
      workspaces: [...st.workspaces.values()].map(({ id, name, lastTab }) => ({ id, name, activeIndex: keep.indexOf(lastTab) })),
      tabs: keep.map(id => {
        const t = st.tabs.get(id);
        return { url: restorableTabUrl(t.url, st.accountId), title: t.title, groupId: t.groupId || null, workspaceId: t.workspaceId, ...(t.pinned ? { pinned: true } : {}),
          ...(t.pinned && t.sidebarBookmarkUrl ? { sidebarBookmarkUrl:t.sidebarBookmarkUrl } : {}) };
      }),
      groups: [...st.groups.values()],
    };
  }
  function scheduleSessionShrink() {
    if (shrinkTimer) clearTimeout(shrinkTimer);
    shrinkTimer = setTimeout(() => {
      shrinkTimer = null;
      // Never write an empty session (darwin keeps running windowless): the
      // last saved rows survive until a window exists again.
      if (!windows.size) return;
      pendingRows.clear();
      try { persistAll(); } catch {}
    }, CLOSE_GRACE_MS);
  }
  function refreshSessionSnapshot() {
    // If account identity needs recovery, do not replace the session with
    // the fallback account's windows. The saved rows remain available after repair.
    if (profile.accountRegistryNeedsRecovery) return false;
    // Private windows have their own registry. Preview windows are inspection
    // surfaces, not part of the saved session.
    const live = [...windows.values()].filter(st => !st.preview && getAccountMeta(st.accountId));
    const liveById = new Map(live.map(st => [st.id, st]));
    for (const [key, row] of deferredRestoreRows) {
      if (!getAccountMeta(row.accountId ?? 'default')) deferredRestoreRows.delete(key);
    }
    // Keep original order (including delayed restores), plus the short-lived
    // snapshot of each recently closed window so a quit burst loses nothing.
    const wids = new Set(lastRowWids.filter(id => liveById.has(id) || pendingRows.has(id) || deferredRestoreRows.has(id)));
    for (const st of live) wids.add(st.id);
    for (const id of pendingRows.keys()) wids.add(id);
    lastRowWids = [...wids];
    S.tabs.windows = lastRowWids.map(id => {
      const st = liveById.get(id);
      return st ? snapshotRow(st) : pendingRows.get(id) ?? deferredRestoreRows.get(id);
    });
    return true;
  }

  function prepareGraphicsRestartSession() {
    if (S.settings.restoreSession === false) return true;
    try {
      if (!refreshSessionSnapshot()) return false;
      const receipt = profile.saveGraphicsRestartSession();
      return receipt === 'saved' || (receipt === 'retry' && profile.saveGraphicsRestartSession() === 'saved');
    } catch { return false; }
  }

  function persistAll() {
    refreshSessionSnapshot();
    flushAccounts();
    profile.save();
  }
  // Hang fix: persistAll() does ~17 synchronous JSON disk writes on the main
  // thread (all accounts + all profile files, history up to 5000 entries). Hot
  // paths (tab close, drag/group ops) called it per gesture, so rapid gestures
  // blocked the event loop long enough for Windows to flag Not Responding.
  // Debounce those paths; quit paths (win 'close', flushOnQuit) keep the
  // synchronous persistAll so the session is never lost on exit.
  let persistTimer = null;
  function persistSoon() {
    if (persistTimer) return;
    persistTimer = setTimeout(() => { persistTimer = null; try { persistAll(); } catch {} }, 800);
  }
  // Hang fix: resize + rail/chrome-measure IPCs fire many times per second and
  // each layout() walks every tab calling native setBounds. Coalesce to one
  // layout per tick; geometry callers that need it now keep calling layout().
  const layoutPending = new Set();
  function layoutSoon(winId) {
    if (layoutPending.has(winId)) return;
    layoutPending.add(winId);
    setImmediate(() => { layoutPending.delete(winId); try { layout(winId); } catch {} });
  }
  function restoreSessionOrNewTab(opts = {}) {
    // The welcome goes to the FIRST window and only once its shell is up —
    // by then the restored tabs exist, so "a lone newtab becomes the welcome"
    // sees the real tab list instead of racing the deferred creation.
    const welcome = (id, recovered, eligible) => {
      const hasLaunchTarget = typeof opts.noWelcome === 'function' ? opts.noWelcome() : opts.noWelcome;
      opts.onReady?.(id);
      if (hasLaunchTarget && windows.has(id)) showExternalWindow(windows.get(id).win);
      // Show/focus may synchronously close the target. Transfer only the
      // one-time hook, without activating a second window or replaying links.
      let st = windows.get(id);
      if (hasLaunchTarget && !eligible(st)) st = [...windows.values()].find(eligible);
      // Quick setup is opt-in from Welcome or Settings, never a startup takeover.
      if (!recovered && !hasLaunchTarget) maybeOpenWelcome();
      if (st) opts.onFirstReady?.(st.win);
    };
    const startup = { links: opts.startupLinks || [], complete: welcome, cancel: opts.onStartupCancelled };
    const wins = S.settings.restoreSession === false ? [] : S.tabs.windows;
    // A named profile is never interchangeable with the current default.
    // Pre-account session rows belong to the built-in Personal account.
    const valid = (Array.isArray(wins) ? wins : []).filter(w => Array.isArray(w?.tabs)
      && (w.tabs.length || w.workspaces?.length > 1) && getAccountMeta(w.accountId ?? 'default'));
    if (!valid.length) {
      newWindow(undefined, S.defaultAccountId || 'default', null, { startup });
      return;
    }
    // Keep every saved row in order, but only make the first ten native
    // windows. As windows are closed deliberately, deferred rows become
    // eligible on a later startup without jumping ahead of today's windows.
    lastRowWids = valid.map(row => {
      const key = Symbol();
      deferredRestoreRows.set(key, row);
      return key;
    });
    for (let index = 0; index < Math.min(valid.length, MAX_STARTUP_WINDOWS); index++) {
      const key = lastRowWids[index], row = deferredRestoreRows.get(key);
      // Keep activeIndex and workspace metadata for the original account.
      const options = index === 0 ? { startup } : {};
      if (opts.traceRestore && index < 2) options.traceRestore = phase => opts.traceRestore(index + 1, phase);
      lastRowWids[index] = newWindow(null, row.accountId ?? 'default', row, options);
      deferredRestoreRows.delete(key);
    }
  }

  function openOnboarding(st) {
    const open = st.order.find(id => isOnboardingUrl(st.tabs.get(id)?.url));
    if (open) {
      focusWorkspaceTab(st, open);
      return open;
    }
    const returnId = st.active;
    const id = newTab(st.id, TOUR_URL, false);
    const tab = st.tabs.get(id);
    if (tab) tab.onboardingReturnId = returnId;
    return id;
  }

  // One quiet hello per launch: after the session is up, the welcome page
  // opens as the active tab — every time Dexerion starts (a window restore
  // from minimized is not a start), and "Welcome to Dexerion" on the first
  // launch ever. Real launches only: previews, the selftest and the e2e
  // harness (DEX_AI_TEST) never see it, and a link/file launch skips it in
  // main.js — the user asked for that destination, not a greeting.
  function maybeOpenWelcome() {
    if (process.env.DEX_AI_TEST === '1') return false;
    if (S.settings.welcomeDaily === false) return false;
    const firstRun = S.settings.welcomeFirstRunDone !== true;
    S.settings.welcomeFirstRunDone = true;
    try { profile.saveSoon(); } catch {}
    const st = focusedState();
    if (!st) return false;
    const url = 'dexerion://welcome' + (firstRun ? '?first=1' + (needsOnboarding(S.settings) ? '&setup=1' : '') : '');
    // A fresh start's lone new tab becomes the welcome; otherwise a new tab.
    const visible = workspaceTabs.visibleIds(st);
    if (visible.length === 1) {
      const only = st.tabs.get(visible[0]);
      if (only && only.view && /^dexerion:\/\/newtab/i.test(String(only.url || ''))) {
        try {
          only.url = url;
          only.title = 'Welcome — Dexerion';
          only.loading = true;
          only.view.webContents.loadURL(url).catch(() => {});
          pushState(st.id);
          return true;
        } catch {}
      }
    }
    newTab(st.id, url, false);
    return true;
  }

  // ---------- IPC ----------
  // Sender trust: the shell and dexerion:// pages are privileged ("chrome").
  // Websites use ordinary Chromium navigation, not privileged browser IPC.
  function chromeSender(e) {
    const wc = e.sender;
    const frame = e.senderFrame;
    if (!frame || frame !== wc.mainFrame) return { st: null, shell: false, internal: false, tab: null };
    const url = frame.url;
    const internalPage = url.startsWith('dexerion://');
    for (const st of windows.values()) {
      if (st.win.webContents === wc && pageWithoutQuery(url) === nativeShellUrl)
        return { st, shell: true, internal: true, tab: null };
      for (const [id, t] of st.tabs) {
        if (!t.view) continue;
        if (t.view.webContents === wc) {
          return { st, shell: false, internal: internalPage, tab: id };
        }
      }
    }
    // The snip overlay is Dexerion UI hosted as a child view of its window.
    for (const [wid, rec] of snipState) {
      if (rec.view && !rec.view.webContents.isDestroyed() && rec.view.webContents === wc) {
        const st = windows.get(wid);
        if (st && url === snipPage) return { st, shell: false, internal: true, tab: null, snip: true };
      }
    }
    // The report viewer is Dexerion UI too: its own × and "open in tab"
    // buttons talk back through the same bridge as every internal page.
    for (const [wid, rec] of reportOverlayState) {
      if (rec.view && !rec.view.webContents.isDestroyed() && rec.view.webContents === wc) {
        const st = windows.get(wid);
        if (st && /^dexerion:\/\/report(?:[/?#]|$)/.test(url)) return { st, shell: false, internal: true, tab: null, reportOverlay: true };
      }
    }
    // The Focus preview (site overlay) is Dexerion UI too. Without this branch
    // every IPC from it is denied, so its artifact lookup fails and the preview
    // shows "No artifact found" even though the site exists.
    for (const [wid, rec] of siteOverlayState) {
      if (rec.view && !rec.view.webContents.isDestroyed() && rec.view.webContents === wc) {
        const st = windows.get(wid);
        // A generated iframe is not chrome, even when its WebContents belongs to
        // an internal editor/preview. Only the top-level application document is.
        const internal = e.senderFrame === wc.mainFrame && /^dexerion:\/\/artifact\/?\?/.test(wc.getURL());
        if (st) return { st, shell: false, internal, tab: null, siteOverlay: true };
      }
    }
    // The inspector's own fallback panel is Dexerion UI (not Chromium's DevTools
    // surface), so it may read state like any internal page. The DevTools host
    // window is deliberately NOT registered: that document is Chromium's.
    for (const [win, winId] of inspectorWindows) {
      if (!win.isDestroyed() && win.webContents === wc) {
        const st = windows.get(winId);
        if (st && /^dexerion:\/\/inspector(?:[/?#]|$)/.test(url)) return { st, shell: false, internal: true, tab: null, panel: true };
      }
    }
    return { st: null, shell: false, internal: false, tab: null };
  }
  function needChrome(e) {
    const k = chromeSender(e);
    if (!k.st || (!k.shell && !k.internal)) throw new Error('denied');
    return k;
  }
  // Unlike generic internal-page handlers, page commands only accept the
  // top-level shell. They target its active tab, never arbitrary webContents.
  function parityShell(e) {
    const { st, shell: fromShell } = needChrome(e);
    if (!fromShell || e.senderFrame !== e.sender.mainFrame) throw new Error('denied');
    return st;
  }

  async function openReader(st, wc) {
    const source = wc.getURL();
    if (source.startsWith('dexerion://reader/') && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
      return { ok: true };
    }
    if (!parity.webUrl(source)) return { ok: false, error: 'Open a web article first.' };
    readerScript ??= fs.readFileSync(path.join(__dirname, '../../assets/vendor/readability.js'), 'utf8');
    const article = await wc.executeJavaScriptInIsolatedWorld(792, [{ code: `(() => {
      ${readerScript}
      const doc = document.cloneNode(true);
      const result = new Readability(doc, { maxElemsToParse: 45000, serializer: el => el }).parse();
      if (!result || !result.content) return null;
      const blocks = [];
      let budget = 240000;
      for (const node of result.content.querySelectorAll('p,h1,h2,h3,h4,blockquote,pre,li')) {
        if (node.querySelector('p,h2,h3,blockquote,pre,li')) continue;
        const text = node.textContent.trim().slice(0, Math.min(budget, 12000));
        if (!text) continue;
        blocks.push({ tag: node.localName, text });
        budget -= text.length;
        if (!budget || blocks.length >= 1400) break;
      }
      if (!blocks.length && result.textContent.trim()) blocks.push({ tag: 'p', text: result.textContent.trim().slice(0, 12000) });
      return { title: result.title, blocks };
    })()` }]).catch(() => null);
    if (wc.isDestroyed() || wc.getURL() !== source || st.tabs.get(st.active)?.view?.webContents !== wc) return { ok: false, error: 'The active page changed. Try again.' };
    const reader = parity.prepareReader(source, article);
    if (!reader) return { ok: false, error: 'No readable article was found on this page.' };
    const id = crypto.randomUUID();
    readerPages.set(id, { reader, source, session: wc.session, accountId: st.accountId });
    while (readerPages.size > 25) readerPages.delete(readerPages.keys().next().value);
    await wc.loadURL('dexerion://reader/' + id);
    return { ok: true };
  }

  ipcMain.handle('dex:search-open-tabs', (e) => {
    const current = parityShell(e);
    const tabs = [];
    for (const st of windows.values()) {
      if (st.accountId !== current.accountId || st.preview) continue;
      for (const id of st.order) {
        const t = st.tabs.get(id);
        if (t) tabs.push({ winId: st.id, id, title: t.title, url: restorableTabUrl(t.url, st.accountId),
          workspaceName: !t.pinned && st.workspaces.size > 1 ? st.workspaces.get(t.workspaceId)?.name : undefined });
      }
    }
    return tabs;
  });
  function focusPalettePage(st, tabId, invoker) {
    if (st.active !== tabId || st.commandPaletteOpen || st.htmlFullscreen ||
        st.optionsMenu || snipState.has(st.id)) return false;
    try {
      const view = st.tabs.get(tabId)?.view, wc = view?.webContents;
      if (!wc || wc.isDestroyed() || !st.win.isVisible() || st.win.isMinimized() ||
          !view.getVisible() || !st.win.contentView.children.includes(view)) return false;
      if (invoker && (wc !== invoker.wc || st.activeWorkspace !== invoker.workspace ||
          (tabReadDocumentEpoch.get(wc) || 0) !== invoker.epoch || !st.win.isFocused())) return false;
      wc.focus();
      return true;
    } catch { return false; }
  }
  ipcMain.handle('dex:focus-search-tab', (e, winId, id) => {
    const current = parityShell(e);
    const st = windows.get(winId);
    if (!st || st.accountId !== current.accountId || st.preview || !focusWorkspaceTab(st, id))
      throw new Error('That tab is no longer open.');
    if (focusWindow(st.id)) focusPalettePage(st, id);
    return true;
  });

  ipcMain.handle('dex:find-page', (e, text, direction = 'new') => {
    const st = parityShell(e);
    const wc = st.tabs.get(st.active)?.view?.webContents;
    if (!wc || wc.isDestroyed()) return null;
    if (typeof text !== 'string' || !text.trim()) {
      wc.stopFindInPage('clearSelection');
      return null;
    }
    if (!['new', 'next', 'previous'].includes(direction)) return null;
    return { requestId: wc.findInPage(text.slice(0, 500), {
      forward: direction !== 'previous', findNext: direction === 'new',
    }), tabId: st.active };
  });

  function saveReadingPage(st, wc) {
    if (st.private || st.preview || !getAccountMeta(st.accountId)) throw new Error('denied');
    if (wc.isLoadingMainFrame()) return {ok:false,error:'Wait for the web page to finish opening.'};
    const data = accData(st.accountId);
    if (!profile.canReadReadingList(st.accountId)) throw new Error('Could not read your reading list. It was not changed.');
    const prev = data.readingList;
    const next = parity.changeReadingList(prev, 'add', wc.getURL(), wc.getTitle());
    if (!next) return {ok:false,error:'Choose a web page without sign-in tokens or access keys, and make sure your reading list is not full.'};
    if (next !== prev) {
      if (!profile.saveReadingList(st.accountId, next)) throw new Error('Could not save the reading list.');
      data.readingList = next;
    }
    return {ok:true,message:next === prev ? 'Already in your reading list' : 'Saved to reading list'};
  }
  ipcMain.handle('dex:browser-command', async (e, action) => {
    const st = parityShell(e);
    if (action === 'minimize-window') { st.win.minimize(); return { ok: true }; }
    if (action === 'maximize-restore-window') {
      if (st.win.isMaximizable() && !st.win.isFullScreen()) {
        if (st.win.isMaximized()) st.win.unmaximize();
        else st.win.maximize();
      }
      return { ok: true };
    }
    if (action === 'close-window') { st.win.close(); return { ok: true }; }
    if (action === 'quit') { app.quit(); return { ok: true }; }
    if (action === 'bookmark-all-tabs') return bookmarkAllTabs(st);
    if (action === 'fullscreen') {
      if (st.htmlFullscreen) exitHtmlFullscreen(st.id);
      else {
        const entering = !st.win.isFullScreen();
        st.win.setFullScreen(entering);
        // A new native fullscreen must not inherit a previous video's retry.
        if (entering && process.platform === 'win32') retireHtmlFullscreenHeal(st);
      }
      return { ok: true };
    }
    const wc = st.tabs.get(st.active)?.view?.webContents;
    if (!wc || wc.isDestroyed()) return { ok: false, error: 'No active page.' };
    if (action === 'reader') return openReader(st, wc);
    if (action === 'save-reading') return saveReadingPage(st,wc);
    if (action === 'json-view') {
      const tabId = st.active;
      if (st.preview || st.private || st.htmlFullscreen) return { ok: false, error: 'JSON view is unavailable in this window.' };
      return require('./json-view').showJsonView(wc, () =>
        st.active === tabId && st.tabs.get(tabId)?.view?.webContents === wc && !st.htmlFullscreen);
    }
    if (action === 'print') { wc.print(); return { ok: true }; }
    if (['zoom-in', 'zoom-out', 'zoom-reset'].includes(action)) {
      const website = websiteZoom.manual(wc, action);
      if (website) return website;
      const delta = action === 'zoom-in' ? 0.1 : -0.1;
      const factor = action === 'zoom-reset' ? 1 : Math.min(3, Math.max(0.5, Math.round((wc.getZoomFactor() + delta) * 10) / 10));
      wc.setZoomFactor(factor);
      return { ok: true, message: 'Zoom: ' + Math.round(factor * 100) + '%' };
    }
    if (action === 'picture-in-picture') {
      if (!parity.webUrl(wc.getURL())) return { ok: false, error: 'Open a page with a video first.' };
      return wc.executeJavaScriptInIsolatedWorld(792, [{ code: `(async () => {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
          return { ok: true };
        }
        const video = [...document.querySelectorAll('video')].find(v => v.readyState >= 1 && !v.paused)
          || [...document.querySelectorAll('video')].find(v => v.readyState >= 1);
        if (!video) return { ok: false, error: 'No playable video found on this page.' };
        if (!document.pictureInPictureEnabled || video.disablePictureInPicture) return { ok: false, error: 'This page does not allow picture-in-picture.' };
        await video.requestPictureInPicture();
        return { ok: true };
      })()` }], true).catch(() => ({ ok: false, error: 'Picture-in-picture could not start on this page.' }));
    }
    if (action === 'save-page') {
      const source = wc.getURL();
      const { canceled, filePath } = await dialog.showSaveDialog(st.win, {
        title: 'Save page as', defaultPath: 'page.html',
        filters: [
          { name: 'Web page (HTML only)', extensions: ['html'] },
          { name: 'Web archive (MHTML)', extensions: ['mhtml', 'mht'] },
        ],
      });
      if (canceled) return { ok: true };
      if (wc.isDestroyed() || wc.getURL() !== source) return { ok: false, error: 'The page changed while the save dialog was open.' };
      await wc.savePage(filePath, /\.mhtml?$/i.test(filePath) ? 'MHTML' : 'HTMLOnly');
      return { ok: true, message: 'Page saved' };
    }
    return { ok: false, error: 'Unknown browser command.' };
  });

  const libraryPages=require('./library-pages').registerLibraryPages({
    ipcMain, chromeSender, getAccountMeta, profile, accData, writeJsonAtomic, workspaceTabs, newWindow, newTab,
    scheduleReopenedSession,
  });

  function parityPage(e, host, alternateHost = null) {
    const { st, tab } = needChrome(e);
    const frame = e.senderFrame;
    if (!tab || !frame || frame !== e.sender.mainFrame) throw new Error('denied');
    const u = new URL(frame.url);
    if (u.protocol !== 'dexerion:' || u.username || u.password || u.port ||
        (u.host !== host && u.host !== alternateHost)) throw new Error('denied');
    return st;
  }

  ipcMain.handle('dex:reader-appearance-save', (e, patch) => {
    const st = parityPage(e, 'reader');
    const url = new URL(e.senderFrame.url);
    const article = readerPages.get(url.pathname.slice(1));
    if (!article || article.session !== e.sender.session || article.accountId !== st.accountId) throw new Error('denied');
    const change = readerStyle.readerPatch(patch);
    if (!change) throw new Error('Invalid reading appearance.');
    const next = { ...readerAppearanceFor(st.accountId), ...change };
    if (!profile.saveAccountReaderAppearance(st.accountId, next)) throw new Error('Could not save reading appearance.');
    accountReaderAppearance.set(st.accountId, next);
    const display = readerStyle.readerSurface(next, readerSystemDark);
    // Update other open readers only on a deliberate saved change; never
    // enumerate or start views at boot, and never send account data across.
    for (const window of windows.values()) {
      if (window.accountId !== st.accountId) continue;
      for (const tab of window.tabs.values()) {
        try {
          const wc = tab.view?.webContents;
          if (!wc || wc === e.sender || wc.isDestroyed()) continue;
          const current = new URL(wc.getURL());
          if (current.protocol !== 'dexerion:' || current.hostname !== 'reader') continue;
          const rec = readerPages.get(current.pathname.slice(1));
          if (rec?.accountId === st.accountId && rec.session === wc.session) wc.send('dex:reader-appearance-changed', display);
        } catch {}
      }
    }
    return display;
  });

  function nowPlayingSender(e) {
    const k = chromeSender(e);
    if (!k.shell || e.senderFrame !== e.sender.mainFrame) throw new Error('denied');
    return k.st;
  }
  ipcMain.handle('dex:now-playing-watch', (e, visible) => {
    if (typeof visible !== 'boolean') return false;
    nowPlaying.setVisible(nowPlayingSender(e), visible);
    return true;
  });
  ipcMain.handle('dex:now-playing-action', (e, id, action, documentId) =>
    nowPlaying.action(nowPlayingSender(e), id, action, documentId));
  const sidebarStopwatches=new WeakMap();
  function sidebarStopwatch(st, action) {
    let run=sidebarStopwatches.get(st);
    if(!run) { run=require('./sidebar-stopwatch').createStopwatch(); sidebarStopwatches.set(st,run); }
    const row=run(action);
    if(action!=='status') st.win.webContents.send('dex:sidebar-stopwatch-changed',row);
    return row;
  }
  ipcMain.handle('dex:sidebar-stopwatch',(e,action)=>{
    const st=nowPlayingSender(e);
    if(!isTabReadShell(e,st) || !['status','start','pause','reset'].includes(action)) throw Error('denied');
    return sidebarStopwatch(st,action);
  });
  function noteUpdated(accountId) {
    for(const w of windows.values()) {
      if(w.accountId!==accountId || w.private || w.preview || w.win.isDestroyed()) continue;
      w.win.webContents.send('dex:quick-notes-changed');
    }
  }
  ipcMain.handle('dex:quick-notes',(e,action,text,expected)=>{
    const st=nowPlayingSender(e);
    if(!isTabReadShell(e,st) || !getAccountMeta(st.accountId)) throw Error('denied');
    const id=st.accountId,read=()=>st.private ? st.privateQuickNotes ?? null : profile.readQuickNotes(id);
    if(action==='read') return read() ?? '';
    if(typeof text!=='string' || text.length>20000) throw Error('Invalid note.');
    if(action==='import') {
      if(st.private || id!=='default') return false;
      profile.requireAccountRegistry();
      // Legacy notes were profile-wide; import only in the built-in account.
      // If Dexi has already appended something, keep both sets of notes.
      const ok=profile.importQuickNotes(id,text);
      if(ok) noteUpdated(id);
      return ok;
    }
    if(action!=='save' || typeof expected!=='string' || expected!==(read() ?? '')) throw Error('Quick notes changed before saving.');
    if(st.private) st.privateQuickNotes=text;
    else { profile.requireAccountRegistry(); profile.writeQuickNotes(id,text);noteUpdated(id); }
    return text;
  });
  ipcMain.handle('dex:sidebar-settings', async (e, patch = null) => {
    const st = parityPage(e, 'settings');
    const { defaults } = require('../renderer/tab-rail');
    const { catalog } = require('../renderer/sidebar-tools');
    const sender = st.win.webContents;
    if (patch !== null) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length !== 1)
        throw new Error('Invalid sidebar setting.');
      let toggle, updates;
      if (patch.rail && typeof patch.rail === 'object' && !Array.isArray(patch.rail)) {
        toggle = 'DexSidebarRailSettings';
        updates = Object.fromEntries(Object.entries(patch.rail).filter(([key, value]) => {
          if (!Object.hasOwn(defaults, key)) return false;
          if (key === 'railMode') return ['auto', 'expanded', 'compact'].includes(value);
          if (key === 'railAnimate') return typeof value === 'boolean';
          return typeof value === 'number' && Number.isFinite(value);
        }));
      } else if (patch.tools && typeof patch.tools === 'object' && !Array.isArray(patch.tools)) {
        toggle = 'DexSidebarToolSettings';
        updates = Object.fromEntries(catalog.flatMap(({ id }) => ['off', 'inline', 'popup'].includes(patch.tools[id]) ? [[id, patch.tools[id]]] : []));
      }
      if (!toggle || !Object.keys(updates).length) throw new Error('Invalid sidebar setting.');
      // The fixed shell bridge reuses the same device preferences as the rail
      // pin and setup tour. Only allowlisted finite/enum values cross it.
      const ok = await sender.executeJavaScript('window.' + toggle + '?.apply(' + JSON.stringify(updates) + ')');
      if (!ok) throw new Error('Could not save the sidebar setting.');
    }
    const current = await sender.executeJavaScript(
      '({ rail: window.DexSidebarRailSettings?.read(), tools: window.DexSidebarToolSettings?.read() })');
    if (!current?.rail || !current.tools) throw new Error('Sidebar settings are not ready yet.');
    return { ...current, catalog: catalog.map(({ id, title }) => ({ id, title })) };
  });

  ipcMain.handle('dex:onboarding-open', e => openOnboarding(parityPage(e, 'settings', 'welcome')));
  ipcMain.handle('dex:onboarding-state', async e => {
    const st = parityPage(e, 'onboarding');
    const tools = await st.win.webContents.executeJavaScript('window.DexSidebarToolSettings?.readEffective()').catch(() => null);
    return {
      appearance: appearancePatch(S.settings),
      preferences: onboardingPreferences(S.settings, SEARCH_ENGINES),
      tools: tourToolPatch(tools),
      toolsAvailable: Boolean(tools),
    };
  });
  ipcMain.handle('dex:onboarding-preview-theme', (e, theme) => {
    const st = parityPage(e, 'onboarding');
    const tabId = chromeSender(e).tab;
    if (st.private || st.preview || st.onboardingSaving || (theme !== 'light' && theme !== 'dark')) return false;
    if (st.tabs.get(tabId)?.view?.webContents !== e.sender) return false;
    if (onboardingThemeDrafts.get(e.sender) === theme) return true;
    onboardingThemeDrafts.set(e.sender, theme);
    if (st.active === tabId) pushState(st.id);
    return true;
  });
  ipcMain.handle('dex:onboarding-complete', async (e, action, choices) => {
    const st = parityPage(e, 'onboarding');
    const tabId = chromeSender(e).tab;
    if (st.onboardingSaving) return false;
    st.onboardingSaving = true;
    try {
      const patch = onboardingPatch(action, choices, SEARCH_ENGINES);
      const keys = Object.keys(patch.tools);
      let oldTools;
      if (keys.length) {
        oldTools = await st.win.webContents.executeJavaScript('window.DexSidebarToolSettings?.readEffective()');
        // Only fixed tool IDs and their three allowed placement strings enter
        // the shell. Keep its existing per-profile storage and live controls.
        if (!oldTools || !await st.win.webContents.executeJavaScript(
          'window.DexSidebarToolSettings?.apply(' + JSON.stringify(patch.tools) + ')')) {
          throw new Error('Could not save the sidebar tools. Try again or skip setup.');
        }
      }
      const previous = appearancePatch(S.settings);
      const previousSize = uiZoom.level(S.settings.uiZoom);
      const sizeChosen = Object.hasOwn(patch.preferences, 'uiZoom');
      if (!profile.saveSettingsPatch({ ...patch.appearance, ...patch.preferences, onboardingDecision: patch.decision }, { requireFlush: sizeChosen })) {
        if (oldTools) {
          const rollback = Object.fromEntries(keys.map(id => [id, oldTools[id] || 'off']));
          await st.win.webContents.executeJavaScript('window.DexSidebarToolSettings?.apply(' + JSON.stringify(tourToolPatch(rollback)) + ')').catch(() => {});
        }
        throw new Error('Could not save setup on this profile.');
      }
      const paintTheme = S.settings.theme !== previous.theme || S.settings.accent !== previous.accent;
      const paintSize = uiZoom.level(S.settings.uiZoom) !== previousSize;
      if (paintSize) websiteZoom.refresh();
      if (paintTheme || paintSize) {
        syncTheme();
        broadcastUiTheme();
        if (paintTheme) applySelectionAccentAll();
        for (const id of windows.keys()) {
          if (paintSize) layout(id);
          pushState(id);
        }
      }
      // Send the successful IPC response before closing its own renderer.
      setImmediate(() => {
        const tab = st.tabs.get(tabId);
        if (tab && isOnboardingUrl(tab.url)) closeTab(st.id, tabId);
      });
      return true;
    } finally {
      st.onboardingSaving = false;
    }
  });

  ipcMain.handle('dex:reading-list', (e, action = 'list', value, expected) => {
    const st = parityPage(e, 'reading');
    if (st.private || st.preview || !getAccountMeta(st.accountId)) throw new Error('denied');
    const retry = action === 'list' && !profile.canReadReadingList(st.accountId);
    const data = accData(st.accountId);
    if (!profile.canReadReadingList(st.accountId)) {
      const rows = retry ? profile.retryReadingList(st.accountId) : null;
      if (rows === null) throw new Error('Could not read your reading list. It was not changed.');
      data.readingList = rows;
    }
    const prev = data.readingList;
    if (action === 'list') return Array.isArray(prev) ? prev : [];
    if (!['toggle', 'remove'].includes(action)) throw new Error('Invalid reading-list action.');
    if (expected !== undefined && !prev.some(row => row.id === value && row.url === expected?.url && row.read === expected?.read)) {
      throw new Error('This reading-list item changed. Refresh and try again.');
    }
    const next = parity.changeReadingList(prev, action, value);
    if (!next) throw new Error('That reading-list item no longer exists.');
    if (!profile.saveReadingList(st.accountId, next)) throw new Error('Could not save the reading list.');
    data.readingList = next;
    return next;
  });

  ipcMain.handle('dex:search-keywords', (e, patch = null) => {
    const st = parityPage(e, 'settings');
    if (st.preview || st.private || !getAccountMeta(st.accountId)) throw new Error('denied');
    const current = keywordsFor(st.accountId);
    if (patch === null) return [...current.rules.values()];
    const rules = changeKeywordRules(current.rules, patch);
    const list = [...rules.values()];
    if (!profile.saveAccountKeywords(st.accountId, list)) throw new Error('Could not save the shortcuts.');
    accountKeywords.set(st.accountId, { rules, revision: current.revision + 1 });
    for (const win of windows.values()) if (win.accountId === st.accountId) closeSuggest(win.id);
    return list;
  });
  ipcMain.handle('dex:popup-site-settings', (e, patch = null) => {
    const st = parityPage(e, 'privacy');
    if (st.preview || st.private || !getAccountMeta(st.accountId)) throw new Error('denied');
    const rules = popupBlocksFor(st.accountId);
    if (patch === null) return [...rules];
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
        !['block', 'default'].includes(patch.action)) throw new Error('Invalid pop-up setting.');
    const origin = popupRuleOrigin(patch.origin);
    if (!origin) throw new Error('Enter a site origin only, such as https://example.com (no path).');
    const next = new Set(rules);
    if (patch.action === 'block') next.add(origin);
    else next.delete(origin);
    if (next.size > MAX_POPUP_RULES) throw new Error('You can block up to ' + MAX_POPUP_RULES + ' site origins.');
    if (next.size === rules.size) return [...rules];
    if (!profile.saveAccountPopupBlocks(st.accountId, [...next])) throw new Error('Could not save the pop-up setting.');
    accountPopupBlocks.set(st.accountId, next);
    return [...next];
  });

  ipcMain.handle('dex:media-site-permissions', (e, patch = null) => {
    const st = parityPage(e, 'privacy');
    if (st.preview || st.private || !getAccountMeta(st.accountId)) throw new Error('denied');
    const saved = mediaPermissionsFor(st.accountId);
    if (patch === null) return saved.list();
    if (patch?.action !== 'reset') throw new Error('Invalid media-permission action.');
    return saved.reset(patch.origin);
  });

  ipcMain.handle('dex:privacy-settings', (e, patch) => {
    parityPage(e, 'privacy');
    if (patch != null) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Invalid privacy settings.');
      const prev = S.settings;
      const media = autoplay.autoplayPatch(patch);
      const change = { ...media };
      const next = { ...prev, ...media };
      if (Object.keys(media).length) {
        const allowed = new Set(Array.isArray(next.autoplayAllowedHosts) ? next.autoplayAllowedHosts : []);
        if (Array.isArray(next.autoplayBlockedHosts) && next.autoplayBlockedHosts.some(host => allowed.has(host))) {
          throw new Error('Remove any host listed in both autoplay exception lists.');
        }
      }
      if (['off', 'standard', 'strict'].includes(patch.trackingMode)) change.trackingMode = patch.trackingMode;
      if (typeof patch.httpsOnly === 'boolean') change.httpsOnly = patch.httpsOnly;
      for (const key of ['trackingExceptions', 'httpsExceptions']) {
        if (!Array.isArray(patch[key])) continue;
        const hosts = patch[key].slice(0, 200).map(parity.normalizeHost);
        if (hosts.some(host => !host)) throw new Error('Enter host names only, one per line (for example, example.com).');
        change[key] = [...new Set(hosts)];
      }
      const changedMedia = Object.keys(media).length > 0;
      try {
        if (changedMedia) {
          S.settings = { ...prev, ...change };
          try { syncAutoplayPolicy(); }
          finally { S.settings = prev; }
        }
        if (!profile.saveSettingsPatch(change)) throw new Error('Could not save privacy settings.');
      } catch (err) {
        S.settings = prev;
        if (changedMedia) {
          try { syncAutoplayPolicy(); } catch {}
        }
        throw err;
      }
    }
    const { trackingMode, trackingExceptions, httpsOnly, httpsExceptions } = S.settings;
    return { trackingMode, trackingExceptions, httpsOnly, httpsExceptions, blockedTrackers, ...autoplay.readAutoplaySettings(S.settings) };
  });
  ipcMain.handle('dex:new-tab', (e, url, background) => {
    const { st, shell } = needChrome(e);
    return newTab(st.id, url || 'dexerion://newtab', background, { explicitAddress: shell && e.senderFrame === e.sender.mainFrame });
  });
  // Report viewer: the chat card (and the report page itself) open/close the
  // in-window overlay that sits on top of the current tab, beside the chat.
  ipcMain.handle('dex:report-overlay-open', (e, payload) => {
    const { st } = needChrome(e);
    const chatId = String((payload && payload.chatId) || '');
    const raw = Number(payload && payload.index);
    // The card's notes chip (V18) opens the viewer with a feature panel ready;
    // only the three real panel names ride through.
    const panel = ['notes', 'toc', 'search'].includes(String(payload && payload.panel || ''))
      ? String(payload.panel) : '';
    return openReportOverlay(st, chatId, Number.isInteger(raw) ? raw : -1, panel, payload?.edit === true);
  });
  ipcMain.handle('dex:report-overlay-close', (e) => {
    const { st } = needChrome(e);
    return closeReportOverlay(st);
  });
  // Focus preview for served websites (the card's "Preview" action).
  ipcMain.handle('dex:site-overlay-open', (e, payload) => {
    const { st } = needChrome(e);
    const chatId = String((payload && payload.chatId) || '');
    const raw = Number(payload && payload.index);
    return openSiteOverlay(st, chatId, Number.isInteger(raw) ? raw : -1, payload?.edit === true);
  });
  // Drafts disappear with the window or original chat message. They never
  // enter chat history, model context, generated-site storage, or the profile.
  const siteEditorDrafts = new WeakMap();
  function editorTarget(e) {
    const { st, siteOverlay } = needChrome(e);
    const rec = siteOverlayState.get(st.id);
    if (!siteOverlay || !rec?.editorOwner || rec.accountId !== st.accountId ||
        !e.senderFrame || e.senderFrame !== e.sender.mainFrame || e.senderFrame.url.replace('dexerion://artifact/?', 'dexerion://artifact?') !== rec.url) throw new Error('Editor is no longer available.');
    const store = chatStore(st, accData(st.accountId));
    const chat = store.find(rec.chatId);
    if (!chat || chat.messages[rec.index] !== rec.editorOwner || rec.editorOwner.artifact?.kind !== 'site') throw new Error('This website is no longer part of the conversation.');
    if (!siteEditorDrafts.has(st)) siteEditorDrafts.set(st, new WeakMap());
    return { st, rec, store, chat, message: rec.editorOwner, drafts: siteEditorDrafts.get(st) };
  }
  ipcMain.handle('dex:site-editor-load', (e) => {
    const { st, rec, store, message, drafts } = editorTarget(e);
    return { artifact: message.artifact, draft: drafts.get(message) || null, canSwitch: editorPresentation(st, rec).canSwitch, sessionOnly: store.sessionOnly === true };
  });
  ipcMain.handle('dex:site-editor-show-chat', (e) => {
    const { st, rec } = editorTarget(e);
    if (!editorPresentation(st, rec).canSwitch) return false;
    rec.chatSelected = true;
    layoutSiteEditor(st, rec);
    st.win.webContents.focus();
    return true;
  });
  ipcMain.handle('dex:site-editor-show-code', (e) => {
    const { st, shell } = needChrome(e);
    const rec = siteOverlayState.get(st.id);
    if (!shell || e.senderFrame !== e.sender.mainFrame || !rec?.editorOwner || rec.view.webContents.isDestroyed() ||
        rec.accountId !== st.accountId || !editorPresentation(st, rec).chatVisible) return false;
    rec.chatSelected = false;
    layoutSiteEditor(st, rec);
    rec.view.webContents.focus();
    return true;
  });
  ipcMain.handle('dex:site-editor-save', (e, payload) => {
    const target = editorTarget(e);
    return finishSiteEdit(target, require('./site-editor').save(target.message.artifact, payload));
  });
  function finishSiteEdit({ st, rec, store, chat, message, drafts }, result) {
    if (!result.ok) return result;
    const { commitArtifact } = require('./site-editor');
    if (!commitArtifact(chat, message, result.artifact, store.persistSiteEdit))
      return { ok: false, error: 'The changes could not be written to disk. Your draft is unchanged and you can try again.' };
    drafts.delete(message);
    store.notify();
    // Update just this card, not the entire conversation or a streaming reply.
    try { st.win.webContents.send('dex:site-editor-saved', { chatId: rec.chatId, index: rec.index, messageId: message.id, artifact: message.artifact }); } catch {}
    return { ...result, sessionOnly: store.sessionOnly === true };
  }
  ipcMain.handle('dex:site-editor-restore', (e, payload) => {
    const target = editorTarget(e);
    if (!Number.isFinite(payload?.at) || (Number(target.message.artifact.version) || 1) !== payload.baseVersion)
      return { ok: false, error: 'This website changed. Reload the saved files first.' };
    return finishSiteEdit(target, artifactEdit.restoreVersion(target.message.artifact, payload.at));
  });
  // If the backing chat disappeared while opening the workspace, the close
  // button must still work, without returning anything from another chat.
  ipcMain.handle('dex:site-editor-dismiss', (e) => {
    const { st, siteOverlay } = needChrome(e);
    const rec = siteOverlayState.get(st.id);
    if (!siteOverlay || !rec?.editorOwner || rec.view.webContents !== e.sender) return false;
    return closeSiteOverlay(st);
  });
  ipcMain.handle('dex:site-editor-close', (e, draft) => {
    const { st, message, drafts } = editorTarget(e);
    if (draft) {
      const error = require('./site-editor').validateFiles(draft.files, true);
      if (error || !Number.isSafeInteger(draft.baseVersion) || draft.baseVersion < 1) return { ok: false, error: error || 'Invalid draft version.' };
      drafts.set(message, { files: draft.files.map(({ path, content }) => ({ path, content })), baseVersion: draft.baseVersion, active: Number(draft.active) || 0 });
    } else drafts.delete(message);
    // Reply before destroying the invoking document.
    setImmediate(() => { if (siteOverlayState.get(st.id)?.view.webContents === e.sender) closeSiteOverlay(st); });
    return { ok: true };
  });
  ipcMain.handle('dex:site-overlay-close', (e) => {
    const { st } = needChrome(e);
    if (siteOverlayState.get(st.id)?.editorOwner) return false;
    return closeSiteOverlay(st);
  });
  // Restore a previously opened site preview overlay from saved state
  // (chatId + index), so a person can reopen the preview they had open.
  ipcMain.handle('dex:site-overlay-restore', (e) => {
    const { st } = needChrome(e);
    const rec = siteOverlayState.get(st.id);
    if (!rec) return { ok: false, error: 'No saved preview to restore.' };
    return openSiteOverlay(st, rec.chatId || '', Number.isInteger(rec.index) ? rec.index : -1, !!rec.editorOwner);
  });
  // Fullscreen for previews: the overlay covers the whole window (and the
  // window maximizes), then restores the old window bounds on the way out.
  ipcMain.handle('dex:overlay-fullscreen', (e, payload) => {
    const { st } = needChrome(e);
    const kind = String((payload && payload.kind) || '');
    const rec = kind === 'site' ? siteOverlayState.get(st.id)
      : kind === 'report' ? reportOverlayState.get(st.id) : null;
    if (!rec || rec.editorOwner || !rec.view || rec.view.webContents.isDestroyed()) {
      return { ok: false, error: 'No preview is open.' };
    }
    const next = payload && typeof payload.fullscreen === 'boolean'
      ? payload.fullscreen : !rec.fullscreen;
    if (next === rec.fullscreen) {
      // A redundant toggle still replays state (e.g. after a reload).
      broadcastOverlayFullscreen(st, rec);
      return { ok: true, fullscreen: rec.fullscreen };
    }
    if (next) {
      rec.priorBounds = st.win.getBounds();
      rec.priorMaximized = st.win.isMaximized();
      rec.fullscreen = true;
      try { st.win.maximize(); } catch {}
    } else {
      exitOverlayFullscreen(st, rec); // broadcasts false on the way out
    }
    // Maximize can settle asynchronously on Windows; layout()/the resize event
    // correct this, but set it now so the change is immediate.
    try { rec.view.setBounds(overlayViewBounds(st, rec)); } catch {}
    syncArtifactPreviewCoverage(st);
    broadcastOverlayFullscreen(st, rec);
    return { ok: true, fullscreen: rec.fullscreen };
  });
  ipcMain.handle('dex:overlay-fullscreen-state', (e, payload) => {
    const { st } = needChrome(e);
    const kind = String((payload && payload.kind) || '');
    const rec = kind === 'site' ? siteOverlayState.get(st.id)
      : kind === 'report' ? reportOverlayState.get(st.id) : null;
    return !!(rec && rec.fullscreen);
  });
  function ensureWorkspaceTab(st, preferred) {
    const id = workspaceTabs.pickTab(st, st.activeWorkspace, preferred);
    if (id) activateTab(st.id, id);
    else newTab(st.id, 'dexerion://newtab', false);
  }

  function selectWorkspace(st, workspace, preferred) {
    if (!st.workspaces.has(workspace)) return false;
    if (st.activeWorkspace === workspace && !preferred) return true;
    if (st.activeWorkspace !== workspace) clearSplit(st);
    if (st.inspector?.open && !workspaceTabs.belongs(st, st.tabs.get(st.inspector.tabId), workspace)) closeInspector(st.id);
    st.activeWorkspace = workspace;
    ensureWorkspaceTab(st, preferred);
    persistSoon();
    return true;
  }

  function focusWorkspaceTab(st, id) {
    const tab = st.tabs.get(id);
    if (!tab) return false;
    if (!workspaceTabs.belongs(st, tab)) return selectWorkspace(st, tab.workspaceId, id);
    activateTab(st.id, id);
    return true;
  }

  function moveToWorkspace(st, id, workspace) {
    const tab = st.tabs.get(id);
    if (!workspaceTabs.belongs(st, tab) || tab.pinned || !st.workspaces.has(workspace)
        || st.activeWorkspace === workspace) return false;
    const endedSplit = st.split?.includes(id) && clearSplit(st);
    const ordinary = workspaceTabs.visibleIds(st).filter(other => !st.tabs.get(other)?.pinned);
    const index = ordinary.indexOf(id);
    const adjacent = ordinary[index + 1] || ordinary[index - 1];
    if (st.inspector?.tabId === id) closeInspector(st.id);
    tab.workspaceId = workspace;
    tab.groupId = null;
    st.order.splice(st.order.indexOf(id), 1);
    st.order.push(id);
    sweepGroups(st);
    if (st.active === id) ensureWorkspaceTab(st, adjacent);
    else { if (endedSplit) layout(st.id); pushState(st.id); }
    persistSoon();
    return true;
  }

  function liveSelectionFallback(st, excluded) {
    const ids = workspaceTabs.visibleIds(st).filter(id => !st.tabs.get(id)?.pinned);
    const ready = id => {
      const tab = st.tabs.get(id), wc = tab?.view?.webContents;
      return !excluded.has(id) && !tab?.lazy && !tab?.sleeping && wc && !wc.isDestroyed();
    };
    return tabSelection.nearestLive(ids, ids.indexOf(st.active), ready) ||
      workspaceTabs.visibleIds(st).find(id => st.tabs.get(id)?.pinned && ready(id));
  }

  ipcMain.handle('dex:tabs-bulk', (e, action, workspace, input, destination) => {
    const st = parityShell(e);
    const ids = tabSelection.selectedIds(st, workspace, input);
    if (!ids || st.preview) return { ok: false, error: 'The selection changed. Select the tabs again.' };
    if (action === 'bookmark') return bookmarkTabs(st, ids, true);
    if (action !== 'move' || destination === workspace || !st.workspaces.has(destination)) {
      return { ok: false, error: 'Choose another workspace.' };
    }
    const selected = new Set(ids);
    const activeMoved = selected.has(st.active);
    const fallback = activeMoved ? liveSelectionFallback(st, selected) : null;
    const endedSplit = st.split?.some(id => selected.has(id)) && clearSplit(st);
    if (st.inspector?.open && selected.has(st.inspector.tabId)) closeInspector(st.id);
    tabSelection.moveSelection(st, ids, destination);
    sweepGroups(st);
    if (activeMoved) {
      // Moving the current tab stays in this workspace. Choose a live local
      // pane or a fresh visible new-tab page, never revive a dormant tab.
      if (fallback) activateTab(st.id, fallback);
      else newTab(st.id, 'dexerion://newtab', false);
    } else {
      if (endedSplit) layout(st.id);
      pushState(st.id);
    }
    persistSoon();
    return { ok: true, message: `Moved ${ids.length} ${ids.length === 1 ? 'tab' : 'tabs'} to “${st.workspaces.get(destination).name}”.` };
  });

  ipcMain.handle('dex:workspace-create', (e, rawName) => {
    const st = parityShell(e);
    const result = workspaceTabs.workspaceName(st.workspaces, rawName);
    if (result.error) return result;
    if (st.workspaces.size >= workspaceTabs.MAX_WORKSPACES) return { error: 'This window has reached its workspace limit.' };
    const id = crypto.randomUUID();
    st.workspaces.set(id, { id, name: result.name, lastTab: null });
    selectWorkspace(st, id);
    return { id };
  });
  ipcMain.handle('dex:workspace-switch', (e, id) => selectWorkspace(parityShell(e), id));
  ipcMain.handle('dex:workspace-rename', (e, id, name) => {
    const st = parityShell(e);
    const result = workspaceTabs.renameWorkspace(st, id, name);
    if (!result.error) {
      pushState(st.id);
      persistSoon();
    }
    return result;
  });
  ipcMain.handle('dex:workspace-remove', (e, id) => {
    const st = parityShell(e);
    if (!workspaceTabs.rehomeWorkspace(st, id)) return { error: 'That workspace cannot be removed.' };
    if (st.activeWorkspace === id) {
      const endedSplit = clearSplit(st);
      // The selected tab joined Main. Keep its live native view in place;
      // there is no reason to touch a cold tab just to update the label.
      st.activeWorkspace = workspaceTabs.DEFAULT_ID;
      if (workspaceTabs.belongs(st, st.tabs.get(st.active))) {
        st.workspaces.get(workspaceTabs.DEFAULT_ID).lastTab = st.active;
        if (endedSplit) layout(st.id);
        pushState(st.id);
      } else ensureWorkspaceTab(st);
    } else pushState(st.id);
    persistSoon();
    return { ok: true };
  });

  ipcMain.handle('dex:split-exit', e => {
    const st = parityShell(e);
    if (!clearSplit(st)) return false;
    closeSuggest(st.id);
    closeOptionsMenu(st);
    layout(st.id);
    pushState(st.id);
    focusSplitPage(st);
    return true;
  });
  ipcMain.handle('dex:close-tab', (e, tabId) => {
    const { st } = needChrome(e);
    const id = tabId || st.active;
    if (workspaceTabs.belongs(st, st.tabs.get(id))) closeTab(st.id, id);
  });
  ipcMain.handle('dex:activate-tab', (e, tabId) => {
    const { st } = needChrome(e);
    if (!workspaceTabs.belongs(st, st.tabs.get(tabId))) return;
    activateTab(st.id, tabId);
  });
  ipcMain.handle('dex:reorder-tab', (e, tabId, toIndex) => {
    const { st } = needChrome(e);
    if (!st.tabs.has(tabId) || !Number.isInteger(toIndex)) return false;
    const others = workspaceTabs.visibleIds(st).filter(id => id !== tabId);
    const target = others[Math.max(0, toIndex)] || null;
    return moveTab(st, tabId, target, 'before');
  });
  function setTabPinned(st, id, pinned) {
    const tab = st.tabs.get(id);
    if (st.preview || st.private || !getAccountMeta(st.accountId) || !workspaceTabs.belongs(st, tab) ||
        !st.order.includes(id) || typeof pinned !== 'boolean' || Boolean(tab.pinned) === pinned) return false;
    const url = tab.pendingUrl || tab.url;
    const savedUrl = pinned ? url : tab.sidebarBookmarkUrl || url;
    let saved = false;
    if (parity.webUrl(savedUrl)) {
      const data = accData(st.accountId);
      try {
        if (pinned && !findPageBookmark(data.bookmarks, savedUrl)) {
          // Pinning never moves or duplicates a bookmark already in a folder.
          addPageBookmark(st, data, { url:savedUrl, title:tab.title, favicon:tab.favicon },
            S.settings.showBookmarksBar ? 'bar' : 'other', false);
          saved = true;
        } else {
          const next = pinnedTabs.setBookmarkShortcutHidden(data.bookmarks, savedUrl, !pinned);
          if (next !== data.bookmarks) {
            saveBookmarkChanges(st, data, next, false);
            saved = true;
          }
        }
      } catch {
        st.win.webContents.send('dex:bookmark-error', pinned ?
          'Could not save the bookmark, so the tab was not pinned.' : 'Could not remove this tab from the pinned section.');
        return false;
      }
    }
    if (!pinnedTabs.setPinned(st, id, pinned)) return false;
    // Direct pins and stars retain the same saved-page identity after navigation.
    if (pinned && parity.webUrl(url)) tab.sidebarBookmarkUrl = url;
    if (!pinned) { tab.workspaceId = st.activeWorkspace; delete tab.sidebarBookmarkUrl; }
    sweepGroups(st);
    if (saved) publishBookmarks(st.accountId);
    else pushState(st.id);
    persistSoon();
    return true;
  }
  ipcMain.handle('dex:tab-pin', (e, id, pinned) => setTabPinned(parityShell(e), id, pinned));
  ipcMain.handle('dex:activate-sidebar-bookmark', (e, url) => {
    const st = parityShell(e);
    if (st.private || st.preview || !getAccountMeta(st.accountId) || !parity.webUrl(url)) return null;
    const bookmark = findPageBookmark(accData(st.accountId).bookmarks, url, true);
    if (!bookmark) return null;
    // Keep grouped tabs where the user put them; reuse an existing pin or an
    // ungrouped tab in this workspace before opening directly into the grid.
    const matching = st.order.map(id => st.tabs.get(id)).filter(tab =>
      workspaceTabs.belongs(st, tab) && ((tab.pendingUrl || tab.url) === url ||
        (tab.pinned && tab.sidebarBookmarkUrl === url)));
    const existingPin = matching.find(tab => tab.pinned);
    const existing = existingPin || matching.find(tab => !tab.groupId && setTabPinned(st, tab.id, true));
    if (existing) {
      if (!existingPin) existing.sidebarBookmarkUrl = url;
      activateTab(st.id, existing.id);
      return existing.id;
    }
    return newTab(st.id, url, false, { pinned:true, explicitAddress:true, sidebarBookmarkUrl:url });
  });
  ipcMain.handle('dex:tab-menu', async (e, id, anchor) => {
    const st = parityShell(e);
    const tab = st.tabs.get(id);
    if (!workspaceTabs.belongs(st, tab)) return false;
    const destinations = tab.pinned ? [] : [...st.workspaces.values()].filter(w => w.id !== st.activeWorkspace);
    const otherVisible = () => pinnedTabs.closeOtherIds(st, id).filter(other => workspaceTabs.belongs(st, st.tabs.get(other)));
    const point = Number.isFinite(anchor?.x) && Number.isFinite(anchor?.y)
      ? { x: Math.round(anchor.x), y: Math.round(anchor.y) } : screen.getCursorScreenPoint();
    const bounds = st.win.getBounds();
    const pt = {
      x: Math.max(bounds.x, Math.min(bounds.x + bounds.width - 1, point.x)),
      y: Math.max(bounds.y, Math.min(bounds.y + bounds.height - 1, point.y)),
    };
    const options = { parent: st.win, menuLabel: 'Tab actions' };
    const entries = [
      { label: tab.pinned ? 'Unpin tab' : 'Pin tab', run: () => setTabPinned(st, id, !tab.pinned) },
      ...(!st.split && id !== st.active ? [{
        label: 'Split with current tab',
        disabled: !(splitSurfaceAvailable(st) && splitCandidate(st, id) && splitView.splitRects(reportOverlayBounds(st))),
        run: () => startSplit(st, id),
      }] : []),
      ...(destinations.length ? [{ label: 'Move to workspace…', run: async () => {
        const position = await popupMenu(destinations.map(w => ({ label: w.name })), pt, {
          ...options, menuLabel: 'Move to workspace',
        });
        const destination = destinations[position];
        if (destination && !st.win.isDestroyed() && workspaceTabs.belongs(st, st.tabs.get(id))) {
          moveToWorkspace(st, id, destination.id);
        }
      } }] : []),
      { label: 'Bookmark all tabs', kbd: process.platform === 'darwin' ? '⌘ ⇧ D' : 'Ctrl Shift D', run: () => {
        if (!st.win.isDestroyed()) st.win.webContents.send('dex:menu', 'bookmark-all-tabs');
      } },
      { separator: true },
      { label: 'Close tab', run: () => closeTab(st.id, id) },
      { label: 'Close other tabs', disabled: !otherVisible().length,
        run: () => {
          for (const other of otherVisible()) closeTab(st.id, other);
        } },
    ];
    const position = await popupMenu(entries.map(({ run, ...item }) => item), pt, options);
    const choice = entries[position];
    if (!st.win.isDestroyed() && workspaceTabs.belongs(st, st.tabs.get(id)) && choice && !choice.disabled) await choice.run?.();
    return true;
  });
  ipcMain.handle('dex:duplicate-tab', (e, tabId) => { const { st } = needChrome(e); duplicateTab(st.id, tabId || st.active); });
  ipcMain.handle('dex:reopen-closed', (e) => { const { st } = needChrome(e); return reopenClosed(st.id); });
  // ---------- tab groups (drag one tab onto another, rename, recolor) ----------
  const GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
  function newGroupId(st) {
    let gid;
    do { gid = 'g' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36); }
    while (st.groups.has(gid));
    return gid;
  }
  function sweepGroups(st) {
    const used = new Set();
    for (const id of st.order) { const t = st.tabs.get(id); if (t && t.groupId) used.add(t.groupId); }
    for (const gid of [...st.groups.keys()]) if (!used.has(gid)) st.groups.delete(gid);
  }
  // A group is ONE contiguous run in the strip (one chip, never split). Every
  // move below is normalised against these runs, so dragging a tab around can
  // never leave half a group behind.
  function groupRuns(st, order) {
    const runs = [];
    for (let i = 0; i < order.length; i++) {
      const t = st.tabs.get(order[i]);
      const gid = t && t.groupId ? t.groupId : null;
      if (!gid) continue;
      const last = runs[runs.length - 1];
      if (last && last.gid === gid && last.end === i) last.end = i + 1;
      else runs.push({ gid, start: i, end: i + 1 });
    }
    return runs;
  }
  // Reorder `id` before/after `targetId`. A null target means the tab was
  // dropped on the empty strip: it parks at the end AND leaves its group — that
  // gesture is how you pull a tab out of a group.
  function moveTab(st, id, targetId, side) {
    const order = st.order;
    const from = order.indexOf(id);
    if (from < 0 || !workspaceTabs.belongs(st, st.tabs.get(id))) return false;
    if (targetId === id) return true;
    let idx = order.length;
    if (targetId) {
      const ti = order.indexOf(targetId);
      if (ti < 0 || !workspaceTabs.belongs(st, st.tabs.get(targetId))) return false;
      idx = ti + (side === 'after' ? 1 : 0);
    }
    order.splice(from, 1);
    if (idx > from) idx -= 1;
    const dragged = st.tabs.get(id);
    idx = pinnedTabs.insertionIndex(order, st.tabs, id, idx);
    if (!targetId) dragged.groupId = null;
    const runs = groupRuns(st, order);
    if (dragged.groupId) {
      const own = runs.find(r => r.gid === dragged.groupId);
      // Inside its own run = a reorder within the group. Anywhere else it leaves
      // the group (Chrome behaviour) rather than splitting it in two.
      if (!own || idx < own.start || idx > own.end) dragged.groupId = null;
    }
    if (!dragged.groupId) {
      // Landing strictly inside another group's run snaps to its nearer edge.
      const hit = runs.find(r => r.start < idx && idx < r.end);
      if (hit) idx = (idx - hit.start <= hit.end - idx) ? hit.start : hit.end;
    }
    idx = Math.max(0, Math.min(order.length, idx));
    order.splice(idx, 0, id);
    sweepGroups(st);
    pushState(st.id);
    persistSoon();
    return true;
  }
  // Park a tab at the end of its group's run so joining never splits the run.
  function settleInGroup(st, id, gid) {
    const order = st.order;
    const from = order.indexOf(id);
    if (from >= 0) order.splice(from, 1);
    const run = groupRuns(st, order).find(r => r.gid === gid);
    const at = run ? run.end : order.length;
    order.splice(Math.max(0, Math.min(order.length, at)), 0, id);
  }
  // Join `tabId` to `targetTabId`'s group (creating one if needed).
  function groupPair(st, tabId, targetTabId) {
    if (!tabId || !targetTabId || tabId === targetTabId) return false;
    const a = st.tabs.get(tabId), b = st.tabs.get(targetTabId);
    if (!workspaceTabs.belongs(st, a) || !workspaceTabs.belongs(st, b) || a.pinned || b.pinned) return false;
    if (a.groupId && a.groupId === b.groupId) return true;
    let gid = b.groupId && st.groups.has(b.groupId) ? b.groupId : null;
    if (!gid) {
      gid = newGroupId(st);
      st.groups.set(gid, { id: gid, name: '', color: GROUP_COLORS[st.groups.size % GROUP_COLORS.length] });
      b.groupId = gid;
    }
    a.groupId = gid;
    settleInGroup(st, tabId, gid);
    sweepGroups(st);
    pushState(st.id);
    persistSoon();
    return true;
  }
  ipcMain.handle('dex:tab-group', (e, tabId, targetTabId) => {
    const { st } = needChrome(e);
    return groupPair(st, tabId, targetTabId);
  });
  // Drop tabId onto a group chip.
  ipcMain.handle('dex:group-add', (e, tabId, groupId) => {
    const { st } = needChrome(e);
    const t = st.tabs.get(tabId);
    if (!workspaceTabs.belongs(st, t) || t.pinned || !groupId || !st.groups.has(groupId)
        || !workspaceTabs.visibleIds(st).some(id => st.tabs.get(id)?.groupId === groupId)) return false;
    t.groupId = groupId;
    settleInGroup(st, tabId, groupId);
    sweepGroups(st);
    pushState(st.id);
    persistSoon();
    return true;
  });
  ipcMain.handle('dex:tab-ungroup', (e, tabId) => {
    const { st } = needChrome(e);
    const t = st.tabs.get(tabId || st.active);
    if (!t || !t.groupId) return false;
    t.groupId = null;
    sweepGroups(st);
    pushState(st.id);
    persistSoon();
    return true;
  });
  // The single drag-and-drop entry point: 'center' joins the target's group,
  // 'before' / 'after' reorder (leaving a group when dragged out of its run).
  ipcMain.handle('dex:tab-drop', (e, draggedId, targetId, where) => {
    const { st } = needChrome(e);
    if (!draggedId || !st.tabs.has(draggedId)) return false;
    if (where === 'center' && targetId && targetId !== draggedId) return groupPair(st, draggedId, targetId);
    return moveTab(st, draggedId, targetId, where === 'after' ? 'after' : 'before');
  });
  ipcMain.handle('dex:group-set', (e, groupId, patch = {}) => {
    const { st } = needChrome(e);
    const g = st.groups.get(groupId);
    if (!g || !workspaceTabs.visibleIds(st).some(id => st.tabs.get(id)?.groupId === groupId)) return false;
    if (typeof patch.name === 'string') g.name = patch.name.slice(0, 40);
    if (typeof patch.color === 'string' && GROUP_COLORS.includes(patch.color)) g.color = patch.color;
    pushState(st.id);
    persistSoon();
    return true;
  });
  ipcMain.handle('dex:group-close', (e, groupId) => {
    const { st } = needChrome(e);
    if (!st.groups.has(groupId)) return false;
    for (const id of workspaceTabs.visibleIds(st)) {
      const t = st.tabs.get(id);
      if (t && !t.pinned && t.groupId === groupId) closeTab(st.id, id);
    }
    sweepGroups(st);
    pushState(st.id);
    return true;
  });
  ipcMain.handle('dex:navigate', (e, tabId, input, address = null) => {
    const k = needChrome(e);
    closeAllCtx();
    const target = tabId || senderTabId(e) || k.st.active;
    const t = k.st.tabs.get(target); if (!t) return;
    const shortcutIntent = address?.source === 'keyword';
    const fromAddress = address?.source === 'typed' || shortcutIntent;
    if (fromAddress && (!k.shell || e.senderFrame !== e.sender.mainFrame || target !== k.st.active)) {
      return { error: 'The active tab changed. Try again.' };
    }
    const shortcut = fromAddress ? addressKeyword(k.st, input) : null;
    if (shortcutIntent && (!shortcut || shortcut.revision !== address.revision)) {
      return { error: 'That shortcut changed. Check Settings → Search and try again.' };
    }
    if (shortcut?.error) return { error: shortcut.error };
    if (!t.view) wakeTab(k.st.id, target); // navigating a slept tab wakes it first
    if (!t.view) return;
    // A direct navigation supersedes both lazy and slept state.
    t.lazy = false; t.sleeping = false; delete t.pendingUrl;
    // Navigating a lazily restored tab retires the pending URL first.
    if (t.lazy) { t.lazy = false; delete t.pendingUrl; t.loading = true; }
    const destination = shortcut?.url || resolveInput(input);
    const explicitAddress = fromAddress || (address?.source === 'omnibox' && k.shell &&
      e.senderFrame === e.sender.mainFrame && target === k.st.active);
    if (explicitAddress) {
      loadExplicitTabAddress(k.st, t, destination);
    } else t.view.webContents.loadURL(destination).catch(() => {});
  });
  ipcMain.handle('dex:nav', (e, tabId, action) => {
    const { st } = needChrome(e); const t = st.tabs.get(tabId || st.active); if (!t) return;
    if (t.id === st.active) { closeOptionsMenu(st); layout(st.id); }
    const wasSleeping = !t.view;
    if (wasSleeping) wakeTab(st.id, t.id);
    if (!t.view) return;
    const wc = t.view.webContents;
    if ((action === 'reload' || action === 'hard-reload') && t.failure) {
      // Only an explicit click/shortcut retries, using a new GET request.
      // Reloading the failed history entry could replay a form submission.
      if (t.id !== st.active || !t.failure.target) return false;
      if (t.failure.kind === 'no-document') {
        if (e.sender !== st.win.webContents || e.senderFrame !== e.sender.mainFrame) return false;
        loadExplicitTabAddress(st, t, t.failure.target);
      } else wc.loadURL(t.failure.target).catch(() => {});
      return true;
    }
    if (action === 'back' && !wasSleeping && wc.navigationHistory.canGoBack()) wc.goBack();
    if (action === 'forward' && !wasSleeping && wc.navigationHistory.canGoForward()) wc.goForward();
    if (action === 'reload') (wasSleeping ? wc.loadURL(t.url).catch(() => {}) : wc.reload());
    if (action === 'hard-reload') wc.reloadIgnoringCache();
    if (action === 'stop') {
      firstNoDocument.cancel(wc);
      wc.stop();
    }
  });
  ipcMain.handle('dex:new-private-window', e => {
    parityShell(e);
    return newPrivateWindow();
  });
  ipcMain.handle('dex:new-window', (e, url) => { needChrome(e); return newWindow(url ? [resolveInput(url)] : undefined); });
  ipcMain.handle('dex:omnibox-suggest', (e, q) => { const { A } = Aof(e); return suggest(A, q); });
  async function engineCompletions(query, engineOverride, signal) {
    const eng = engineOverride || S.settings.searchEngine;
    const q = encodeURIComponent(query);
    const urls = {
      google: `https://suggestqueries.google.com/complete/search?client=chrome&q=${q}`,
      bing: `https://api.bing.com/osjson.aspx?query=${q}`,
      duckduckgo: `https://duckduckgo.com/ac/?q=${q}`,
    };
    const u = urls[eng];
    if (!u) return [];
    try {
      const deadline = AbortSignal.timeout(1500);
      signal = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const r = await fetch(u, { signal, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } });
      if (!r.ok) return [];
      const j = await r.json();
      if (Array.isArray(j) && Array.isArray(j[1])) return j[1].filter(x => typeof x === 'string');
      if (Array.isArray(j)) return j.map(x => (x && x.phrase) || x).filter(x => typeof x === 'string');
    } catch {}
    return [];
  }
  function buildSuggestLocal(e, q, maxRows) {
    const { A } = Aof(e);
    const query = String(q || '').trim();
    if (!query) return [];
    const cap = maxRows || 10;
    const out = [{ label: query, sub: 'Search', icon: '⌕', kind: 'search', phrase: query }];
    const seen = new Set([query.toLowerCase()]);
    const lq = query.toLowerCase();
    // Hang fix: this runs on the main thread per keystroke. History caps at
    // 5000 entries and the old loop lowercased every entry on a miss, so fast
    // typing blocked the event loop. Most-recent 500 still covers what users
    // expect from suggestions while bounding the work to a constant.
    // Look at the same bounded prefix without copying visits we may not read.
    const history = A.history;
    const array = Array.isArray(history);
    const recent = array ? history : (history.length > 500 ? history.slice(0, 500) : history);
    const historyCap = Math.min(5, cap);
    let remaining = array ? 500 : Infinity;
    for (const h of recent) {
      if (out.length >= historyCap) break;
      if (((h.title || '') + ' ' + h.url).toLowerCase().includes(lq) && !seen.has(h.url)) {
        seen.add(h.url);
        out.push({ label: h.title || h.url, sub: h.url, icon: '◷', kind: 'goto', url: h.url });
      }
      if (--remaining === 0) break;
    }
    if (out.length >= Math.min(6, cap)) return out.slice(0, cap);
    for (const b of Object.values(A.bookmarks.roots).flat()) {
      if (out.length >= Math.min(6, cap)) break;
      if (((b.title || '') + ' ' + b.url).toLowerCase().includes(lq) && !seen.has(b.url)) {
        seen.add(b.url);
        out.push({ label: b.title || b.url, sub: b.url, icon: '★', kind: 'goto', url: b.url });
      }
    }
    return out.slice(0, cap);
  }
  async function enrichSuggestions(request) {
    const { query, max, abort } = request;
    const local = request.items;
    if (local.length >= max) return local;
    const out = [...local];
    const seen = new Set(out.map(item => (item.url || item.label).toLowerCase()));
    const lq = query.toLowerCase();
    for (const completion of await engineCompletions(query, undefined, abort.signal)) {
      if (out.length >= max) break;
      const lower = completion.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      out.push({
        label: completion, icon: '⌕', kind: 'search', phrase: completion,
        boldFrom: lower.startsWith(lq) ? query.length : null,
      });
    }
    return out;
  }
  // New Tab renders the list in its own DOM. The address bar is a different
  // renderer from the page, so position one native child view over the page
  // instead of squeezing/reflowing it or opening another desktop window.
  let suggestSeq = 0;
  function suggestOwner(e) {
    if (e.senderFrame !== e.sender.mainFrame) return null;
    const k = chromeSender(e);
    if (k.shell) return k;
    if (k.tab && k.tab === k.st.active && k.internal && /^dexerion:\/\/newtab(?:[/?#]|$)/.test(e.sender.getURL())) return k;
    return null;
  }
  function validSuggestAnchor(a) {
    return a && Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.width) && a.width > 0;
  }
  function repositionSuggest(st) {
    const request = suggestRequests.get(st.id);
    const overlay = st.suggestView;
    if (!request?.anchor || overlay?.painted !== request.id || overlay.view.webContents.isDestroyed()) return;
    if (st.htmlFullscreen) { closeSuggest(st.id); return; }
    const { width: winW, height: winH } = st.win.getContentBounds();
    const a = request.anchor;
    const x = Math.round(Math.min(Math.max(0, a.x), winW));
    const y = Math.round(Math.min(Math.max(0, a.y), winH));
    const width = Math.round(Math.max(0, Math.min(a.width, winW - x)));
    // Width and remaining height are clamped to the containing window. The
    // panel scrolls internally if work-area constraints leave fewer rows.
    const height = uiZoom.suggestionHeight(S.settings.uiZoom, request.items.length, winH - y, width);
    if (!height) {
      hideSuggestView(st, overlay);
      return;
    }
    const content = st.win.contentView;
    // Re-adding an already topmost view can kick native focus back to the page
    // during a Windows resize or when Chromium emits a late layout callback.
    if (content.children.at(-1) !== overlay.view) content.addChildView(overlay.view);
    const bounds = overlay.view.getBounds();
    if (bounds.x !== x || bounds.y !== y || bounds.width !== width || bounds.height !== height) {
      overlay.view.setBounds({ x, y, width, height });
    }
    if (!overlay.attached) {
      overlay.view.setVisible(true);
      overlay.published = 0;
    }
    overlay.attached = true;
    if (overlay.published !== overlay.paintedRevision) {
      overlay.published = overlay.paintedRevision;
      // Keep screen-reader state in sync with the matching visible list.
      try { request.owner.send('dex:suggest-data', suggestPacket(request)); } catch {}
    }
  }
  function hideSuggestView(st, overlay) {
    if (!overlay.attached) return;
    overlay.attached = false;
    try { overlay.view.setVisible(false); } catch {}
    try { st.win.contentView.removeChildView(overlay.view); } catch {}
  }
  function disposeSuggestView(st) {
    const overlay = st.suggestView;
    if (!overlay) return;
    st.suggestView = null;
    clearTimeout(overlay.idle);
    clearTimeout(overlay.startup);
    hideSuggestView(st, overlay);
    try { overlay.view.webContents.close(); } catch {}
  }
  function closeSuggest(winId) {
    const request = suggestRequests.get(winId);
    if (!request) return;
    suggestRequests.delete(winId);
    request.abort.abort();
    try { request.owner.send('dex:suggest-closed', request.token); } catch {}
    const st = windows.get(winId);
    const overlay = st?.suggestView;
    if (!overlay) return;
    hideSuggestView(st, overlay);
    // Reuse across fast edits; don't hold on to a dormant renderer.
    clearTimeout(overlay.idle);
    overlay.idle = setTimeout(() => {
      if (!suggestRequests.get(winId)?.anchor) disposeSuggestView(st);
    }, 2400);
  }
  function suggestPacket(request) {
    return {
      id: request.id, token: request.token, items: request.items, index: request.index,
      theme: S.settings.theme || 'dark', accent: S.settings.accent || DEFAULT_ACCENT, uiZoom: uiZoom.level(S.settings.uiZoom),
    };
  }
  function paintSuggest(st, request) {
    const packet = suggestPacket(request);
    if (!request.anchor) {
      try { request.owner.send('dex:suggest-data', packet); } catch {}
      return;
    }
    const overlay = st.suggestView;
    if (!overlay?.ready) return;
    try {
      overlay.view.webContents.send('dex:suggest-data', { ...packet, revision: ++overlay.revision });
    } catch {}
  }
  function ensureSuggestView(st) {
    if (st.suggestView && !st.suggestView.view.webContents.isDestroyed()) {
      clearTimeout(st.suggestView.idle);
      return;
    }
    const view = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, '../../preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
      },
    });
    const overlay = st.suggestView = { view, ready: false, attached: false, painted: 0, revision: 0, paintedRevision: 0, published: 0, idle: null, startup: null };
    const wc = view.webContents;
    localUiPages.set(wc, suggestUrl);
    view.setBackgroundColor((S.settings.theme || 'dark') === 'light' ? '#ffffff' : '#202020');
    view.setVisible(false);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (event) => event.preventDefault());
    const fail = () => {
      if (st.suggestView !== overlay) return;
      const request = suggestRequests.get(st.id);
      disposeSuggestView(st);
      if (!request?.anchor) return;
      // A cold renderer can disappear or load without its resource script.
      // Recreate once while the same request is live, then dismiss cleanly.
      if (!request.restarted) { request.restarted = true; ensureSuggestView(st); }
      else closeSuggest(st.id);
    };
    wc.on('render-process-gone', fail);
    overlay.startup = setTimeout(fail, 3000);
    wc.loadFile(path.join(__dirname, '../renderer/suggest.html')).catch(fail);
  }
  function suggestOverlaySender(e) {
    if (!e.senderFrame || e.senderFrame !== e.sender.mainFrame || e.senderFrame.url !== suggestUrl) return null;
    for (const st of windows.values()) {
      if (st.suggestView?.view.webContents === e.sender) return st;
    }
    return null;
  }
  ipcMain.handle('dex:suggest-overlay-ready', e => {
    const st = suggestOverlaySender(e);
    if (!st) return false;
    const overlay = st.suggestView;
    if (overlay.ready) return true;
    overlay.ready = true;
    const request = suggestRequests.get(st.id);
    if (request?.anchor) paintSuggest(st, request);
    return true;
  });
  ipcMain.handle('dex:suggest-overlay-painted', (e, id, revision) => {
    const st = suggestOverlaySender(e);
    const request = st && suggestRequests.get(st.id);
    if (!request?.anchor || request.id !== id || revision !== st.suggestView.revision) return false;
    const overlay = st.suggestView;
    overlay.painted = id;
    overlay.paintedRevision = revision;
    clearTimeout(overlay.startup);
    repositionSuggest(st);
    return overlay.attached;
  });
  ipcMain.handle('dex:suggest-show', (e, rawQuery, opts = {}) => {
    const k = suggestOwner(e);
    if (!k || (k.shell && !validSuggestAnchor(opts?.anchor))) return false;
    const query = String(rawQuery || '').trim().slice(0, 2048);
    if (!query || !Number.isSafeInteger(opts?.token)) return false;
    const { st } = k;
    if (st.win.isMinimized() || st.htmlFullscreen || st.optionsMenu) return false;
    const max = Math.max(1, Math.min(10, Math.round(Number(opts.max)) || 10));
    const keywordDraft = k.shell && isKeywordDraft(rawQuery);
    const shortcut = keywordDraft ? addressKeyword(st, rawQuery) : null;
    closeSuggest(st.id);
    if (shortcut?.error) return false; // never send a recognized shortcut to the default suggestion provider
    const items = shortcut ? [{
      label: (shortcut.kind === 'search' ? 'Search ' : 'Open ') + shortcut.host,
      sub: 'Shortcut · !' + shortcut.keyword, kind: 'keyword', phrase: shortcut.phrase,
      revision: shortcut.revision, icon: shortcut.kind === 'search' ? '⌕' : '★',
    }] : buildSuggestLocal(e, query, max);
    const request = {
      id: ++suggestSeq, token: opts.token, owner: e.sender, tab: k.tab,
      query, max, items, index: 0, anchor: k.shell ? opts.anchor : null,
      abort: new AbortController(),
    };
    suggestRequests.set(st.id, request);
    if (request.anchor) ensureSuggestView(st);
    paintSuggest(st, request);
    if (!keywordDraft) enrichSuggestions(request).then(full => {
      if (suggestRequests.get(st.id) !== request || full.length === items.length) return;
      request.items = full;
      paintSuggest(st, request);
    }).catch(() => {});
    return true;
  });
  function currentSuggest(e, token) {
    const k = suggestOwner(e);
    const request = k && suggestRequests.get(k.st.id);
    return request && request.owner === e.sender && request.token === token ? { st: k.st, request } : null;
  }
  function selectSuggest(st, request, index) {
    if (!Number.isInteger(index) || !request.items[index]) return false;
    request.index = index;
    const packet = { id: request.id, token: request.token, index };
    if (request.anchor && st.suggestView?.ready) st.suggestView.view.webContents.send('dex:suggest-selection', packet);
    return true;
  }
  ipcMain.handle('dex:suggest-select', (e, token, index) => {
    const current = currentSuggest(e, token);
    return current ? selectSuggest(current.st, current.request, index) : false;
  });
  ipcMain.handle('dex:suggest-anchor', (e, token, anchor) => {
    const current = currentSuggest(e, token);
    if (!current?.request.anchor || !validSuggestAnchor(anchor)) return false;
    current.request.anchor = anchor;
    repositionSuggest(current.st);
    return true;
  });
  ipcMain.handle('dex:suggest-close', (e, token) => {
    const current = currentSuggest(e, token);
    if (current) closeSuggest(current.st.id);
  });
  ipcMain.handle('dex:suggest-overlay-command', (e, id, command, index) => {
    if (!suggestOverlaySender(e)) return;
    for (const [winId, request] of suggestRequests) {
      const st = windows.get(winId);
      if (!request.anchor || request.id !== id || st?.suggestView?.view.webContents !== e.sender) continue;
      if (command === 'pick') {
        const item = request.items[index ?? request.index];
        if (item) request.owner.send('dex:suggest-activate', { token: request.token, item });
      } else if (command === 'close') {
        closeSuggest(winId);
        request.owner.focus();
      } else if (command === 'up' || command === 'down') {
        const count = request.items.length;
        const i = (request.index + (command === 'up' ? count - 1 : 1)) % count;
        if (selectSuggest(st, request, i)) request.owner.send('dex:suggest-selection', { token: request.token, index: i });
      }
      return;
    }
  });
  ipcMain.handle('dex:get-state', (e) => { const { st } = needChrome(e); return serial(st.id); });
  // Shell reports its measured chrome height so tab content never slides
  // under the toolbar/bookmark bar (works at any window size or zoom).
  ipcMain.handle('dex:chrome-h', (e, h) => {
    const { st } = needChrome(e);
    h = Math.round(Number(h));
    if (h >= 40 && h <= 600 && st.chromeH !== h) {
      st.chromeH = h;
      layoutSoon(st.id);
    }
    return true;
  });
  // ...and its rail width, for the same reason: the shell is the only thing that
  // knows how wide the vertical rail actually is.
  ipcMain.handle('dex:rail-w', (e, w) => {
    const { st } = needChrome(e);
    w = Math.round(Number(w));
    if (w >= 40 && w <= 640 && st.railW !== w) {
      st.railW = w;
      layoutSoon(st.id);
    }
    return true;
  });

  // bookmarks (per account)
  function Aof(e) {
    const { st } = needChrome(e);
    const A = accData(st.accountId);
    if (!Array.isArray(A.chats)) A.chats = [];
    if (!Array.isArray(A.memory)) A.memory = [];
    if (!Array.isArray(A.recipes)) A.recipes = [];
    if (!Array.isArray(A.tasks)) A.tasks = [];
    if (!Array.isArray(A.missions)) A.missions = [];
    if (!Array.isArray(A.projects)) A.projects = [];
    return { st, A };
  }

  // The difficulty preference is per account (rework 3.11): the chips write
  // it, the search pipeline and any tier-aware stream read it. The scout owns
  // which model a tier maps to; this is only the tier name.
  const AI_DIFFICULTIES = ['low', 'medium', 'high', 'max'];
  function difficultyOf(A) {
    const value = String((A && A.aiDifficulty) || '');
    return AI_DIFFICULTIES.includes(value) ? value : 'medium';
  }

  // Page-reading prefs: only the numeric context limit is durable. The
  // reading/selection permissions remain in memory as before.
  function pagePrefs(A) {
    const p = (A && A.aiPage && typeof A.aiPage === 'object') ? A.aiPage : {};
    return {
      usePage: p.usePage === true,
      fullPage: p.fullPage === true, // scAI default: article text, not the whole document
      contextChars: isAiContextChars(p.contextChars) ? p.contextChars : DEFAULT_AI_CONTEXT_CHARS,
      useSelection: p.useSelection !== false,
    };
  }
  // ---------- per-site AI off ----------
  // Hostnames where the person turned the assistant off. Reading, acting and
  // page context all refuse there; the list is stored per account.
  function siteHost(url) {
    try { return new URL(String(url || '')).hostname.toLowerCase(); } catch { return ''; }
  }
  function siteAiPaused(A, host) {
    return Boolean(host && (A.aiOffSites === null || A.aiOffSites?.includes(host)));
  }
  function siteAiOff(A, url) {
    return siteAiPaused(A, siteHost(url));
  }
  // The active tab's live URL, for the site switch. Falls back to the stored
  // tab URL when the view is gone or the getter throws mid-navigation.
  function activeTabUrl(st) {
    try {
      const tab = st.tabs.get(st.active);
      const wc = tab && tab.view && tab.view.webContents;
      return (wc && !wc.isDestroyed() ? wc.getURL() : '') || (tab && tab.url) || '';
    } catch { return ''; }
  }
  // Context blocks (page) ride on a COPY of the last user message
  // for the model only — never into the stored chat or the memory learner.
  function injectContexts(safeMessages, pageContext) {
    if (typeof pageContext !== 'string' || !pageContext) return safeMessages;
    const joined = pageContext.slice(0, 60000);
    let lastUser = -1;
    for (let i = safeMessages.length - 1; i >= 0; i--) {
      if (safeMessages[i] && safeMessages[i].role === 'user') { lastUser = i; break; }
    }
    if (lastUser < 0) return safeMessages;
    return safeMessages.map((m, i) => i === lastUser
      ? { ...m, text: String(m.text || '') + '\n\n' + joined }
      : m);
  }

  function chatSummary(chat) {
    const messages = Array.isArray(chat.messages) ? chat.messages : [];
    return { id: chat.id, title: chat.title || 'New chat', createdAt: chat.createdAt, updatedAt: chat.updatedAt, messageCount: messages.length };
  }

  function chatFor(A, id) {
    const chat = Array.isArray(A.chats) ? A.chats.find(item => item.id === id) : null;
    if (chat && !Array.isArray(chat.messages)) chat.messages = [];
    return chat || null;
  }
  // Chat storage for one window: the account's saved list normally, or a
  // per-window in-memory list when "Save conversations on this device" is off.
  // Handlers call persist()/notify() so the switch cannot be bypassed by one
  // forgotten saveAcc.
  function chatStore(st, A) {
    if (aiUiPrefs(A).saveChats !== false) {
      if (!Array.isArray(A.chats)) A.chats = [];
      return {
        list: A.chats,
        find: (id) => chatFor(A, String(id || '')),
        persist: () => saveAcc(st.accountId),
        persistSiteEdit: () => profile.saveAccountChats(st.accountId, A.chats),
        notify: () => broadcastChats(st.accountId),
      };
    }
    if (!Array.isArray(st.aiSessionChats)) st.aiSessionChats = [];
    const list = st.aiSessionChats;
    return {
      list,
      find: (id) => {
        const key = String(id || '');
        let chat = list.find((item) => item.id === key) || null;
        if (!chat) {
          // Continuing a previously saved chat after the switch went off:
          // adopt a copy into the session list so the open conversation keeps
          // working, and nothing new reaches the profile.
          const saved = Array.isArray(A.chats) ? A.chats.find((item) => item.id === key) : null;
          if (saved) {
            chat = JSON.parse(JSON.stringify(saved));
            list.unshift(chat);
          }
        }
        if (chat && !Array.isArray(chat.messages)) chat.messages = [];
        return chat;
      },
      persist: () => {},
      persistSiteEdit: () => true,
      sessionOnly: true,
      notify: () => broadcastChats(st.accountId),
    };
  }

  function newChat(title) {
    const now = Date.now();
    return { id: 'c' + now.toString(36) + Math.random().toString(36).slice(2, 7), title: String(title || 'New chat').slice(0, 80), createdAt: now, updatedAt: now, messages: [] };
  }

  function cleanChatMessage(message) {
    const role = message && message.role === 'model' ? 'model' : 'user';
    const text = String((message && message.text) || '').slice(0, 20000);
    const images = Array.isArray(message && message.images) ? message.images.slice(0, 4).map(image => ({
      name: String((image && image.name) || 'image').slice(0, 160),
      url: String((image && image.url) || '').slice(0, 5000000),
    })).filter(image => /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image.url)) : [];
    // Structured artifacts are validated at the persistence boundary. The
    // renderer never trusts saved chat data; it re-checks the shape too. A
    // rejected artifact is dropped, but the reply text still saves.
    let artifact = null;
    if (message && message.artifact && typeof message.artifact === 'object') {
      const checked = aiArtifacts.normalizeArtifact(message.artifact);
      if (checked.ok) artifact = checked.artifact;
    }
    if (!text && !images.length && !artifact) throw new Error('A chat message cannot be empty.');
    // Page context attached by the read-page toggle (Phase 1). Capped like
    // text so one long page cannot bloat the stored chat; the chip in the
    // sidebar renders label and reveals text on click.
    let context = null;
    if (message && message.context && typeof message.context.text === 'string' && message.context.text) {
      context = {
        kind: message.context.kind === 'selection' ? 'selection' : 'page',
        label: String(message.context.label || 'Page').slice(0, 200),
        text: String(message.context.text).slice(0, 60000),
      };
    }
    const clean = { id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), role, text, images, createdAt: Date.now() };
    if (message && typeof message.model === 'string' && message.model.trim()) {
      clean.model = message.model.trim().slice(0, 160);
    }
    if (artifact) clean.artifact = artifact;
    if (context) clean.context = context;
    // Search runs keep their provenance on the message: the adapted queries and
    // the pages actually read. Validated here so a stored chat can never inject
    // a javascript: URL or an unbounded list into a renderer.
    if (message && message.search && typeof message.search === 'object') {
      const adaptations = Array.isArray(message.search.adaptations)
        ? message.search.adaptations.filter(q => typeof q === 'string' && q.trim()).slice(0, 6).map(q => q.slice(0, 160))
        : [];
      const sources = Array.isArray(message.search.sources)
        ? message.search.sources.filter(s => s && /^https?:\/\//i.test(String(s.url || ''))).slice(0, 16).map(s => ({
            title: String(s.title || '').slice(0, 200),
            url: String(s.url || '').slice(0, 2048),
          }))
        : [];
      const stats = message.search.stats && typeof message.search.stats === 'object'
        ? {
            sources: Number(message.search.stats.sources) || sources.length,
            adaptations: Number(message.search.stats.adaptations) || adaptations.length,
            ms: Number(message.search.stats.ms) || 0,
            blocked: Boolean(message.search.stats.blocked),
          }
        : null;
      if (adaptations.length || sources.length) clean.search = { adaptations, sources, stats };
    }
    // Token usage for the reply meta line (best effort: endpoints that send
    // no usage simply show nothing).
    if (message && message.usage && typeof message.usage === 'object') {
      const inp = parseInt(message.usage.input_tokens, 10), out = parseInt(message.usage.output_tokens, 10);
      if (Number.isFinite(inp) || Number.isFinite(out)) {
        clean.usage = {};
        if (Number.isFinite(inp)) clean.usage.input_tokens = inp;
        if (Number.isFinite(out)) clean.usage.output_tokens = out;
      }
    }
    // Interactive progress kept with the artifact (quiz answers, known cards).
    if (message && message.artifact && message.artifactState) {
      const state = aiArtifacts.normalizeArtifactState(message.artifactState);
      if (state) clean.artifactState = state;
    }
    // Stream metrics for the reply footer ("1.2s to first token, 42 c/s").
    // Numbers only, bounded, and never a prompt or reply body.
    if (message && message.metrics && typeof message.metrics === 'object') {
      const m = message.metrics;
      const num = (v, hi) => {
        const n = Math.round(Number(v));
        return Number.isFinite(n) && n >= 0 ? Math.min(n, hi) : null;
      };
      const metrics = {
        ms: num(m.ms, 3600000),
        firstTokenMs: num(m.firstTokenMs, 3600000),
        deltas: num(m.deltas, 1000000),
        chars: num(m.chars, 10000000),
        thinkingChars: num(m.thinkingChars, 10000000),
        charsPerSec: num(m.charsPerSec, 1000000),
      };
      if (Object.values(metrics).some((v) => v !== null)) {
        clean.metrics = metrics;
      }
    }
    // The model's reasoning channel (collapsible "Thinking" in the thread).
    // Hidden by default; capped so a stored chat can never bloat on it.
    if (message && typeof message.thinking === 'string' && message.thinking.trim()) {
      clean.thinking = message.thinking.trim().slice(0, 4000);
    }
    // A run that stopped short says so, so reopening the chat still offers the
    // way to carry on.
    if (message && message.partial === true) {
      clean.partial = true;
      if (Array.isArray(message.remaining) && message.remaining.length) {
        clean.remaining = message.remaining.slice(0, 5).map(s => String(s || '').slice(0, 200)).filter(Boolean);
      }
    }
    // Agent step trace (Phase 2/3). Deliberately without `args`: typed text
    // can be a password, and the trace is for reading, not replaying.
    if (message && Array.isArray(message.steps) && message.steps.length) {
      clean.steps = message.steps.slice(0, 200).map(s => ({
        n: Math.max(0, parseInt(s && s.n, 10) || 0),
        name: String((s && s.name) || '').slice(0, 40),
        what: String((s && s.what) || '').slice(0, 200),
        status: ['ok', 'bad', 'asked', 'live'].includes(s && s.status) ? s.status : 'ok',
        detail: String((s && s.detail) || '').slice(0, 4000),
      }));
    }
    // Plan checklist recorded with the run (update_plan), kept for reload.
    if (message && message.plan && Array.isArray(message.plan.steps) && message.plan.steps.length) {
      const plan = missionPlan(message.plan);
      if (plan) clean.plan = plan;
    }
    return clean;
  }

  function broadcastChats(accountId) {
    for (const st of windows.values()) {
      if (st.accountId !== accountId || st.win.isDestroyed()) continue;
      try { st.win.webContents.send('dex:ai-chats-updated', accountId); } catch {}
    }
  }

  ipcMain.handle('dex:ai-sidebar', (e, open) => {
    const { st } = needChrome(e);
    st.aiOpen = open === undefined ? !st.aiOpen : Boolean(open);
    layout(st.id);
    return st.aiOpen;
  });
  ipcMain.handle('dex:ai-open', (e) => {
    const { st } = needChrome(e);
    st.aiOpen = true;
    layout(st.id);
    st.win.webContents.send('dex:ai-open');
    return true;
  });
  // One command for the toolbar button, the Ctrl+Shift+A accelerator and the
  // menu: opens or closes and tells the panel which way it went.
  ipcMain.handle('dex:ai-toggle', (e) => {
    const { st } = needChrome(e);
    st.aiOpen = !st.aiOpen;
    layout(st.id);
    try { st.win.webContents.send(st.aiOpen ? 'dex:ai-open' : 'dex:ai-close'); } catch {}
    return st.aiOpen;
  });
  ipcMain.handle('dex:ai-chats-list', (e) => {
    const { st, A } = Aof(e);
    return chatStore(st, A).list.slice().sort((a, b) => b.updatedAt - a.updatedAt).map(chatSummary);
  });
  ipcMain.handle('dex:ai-chat-open', (e, id) => {
    const { st, A } = Aof(e);
    const chat = chatStore(st, A).find(id);
    if (!chat) throw new Error('Chat not found.');
    return chat;
  });
  ipcMain.handle('dex:ai-chat-create', (e, { title } = {}) => {
    const { st, A } = Aof(e);
    const store = chatStore(st, A);
    const chat = newChat(title);
    store.list.unshift(chat);
    store.persist();
    store.notify();
    return chat;
  });
  ipcMain.handle('dex:ai-chat-rename', (e, { id, title } = {}) => {
    const { st, A } = Aof(e);
    const store = chatStore(st, A);
    const chat = store.find(id);
    if (!chat) throw new Error('Chat not found.');
    const name = String(title || '').trim().slice(0, 80);
    if (!name) throw new Error('Give the chat a name.');
    chat.title = name;
    chat.updatedAt = Date.now();
    store.persist();
    store.notify();
    return chatSummary(chat);
  });
  ipcMain.handle('dex:ai-chat-clear', (e, id) => {
    const { st, A } = Aof(e);
    const cid = String(id || '');
    const store = chatStore(st, A);
    const chat = store.find(cid);
    if (!chat) throw new Error('Chat not found.');
    for (const winState of windows.values()) {
      if (winState.aiRequestChatId === cid) {
        ai.cancel(winState.aiRequestId);
        winState.aiRequestId = null;
        winState.aiRequestChatId = null;
      }
    }
    chat.messages = [];
    chat.updatedAt = Date.now();
    store.persist();
    store.notify();
    return chat;
  });
  ipcMain.handle('dex:ai-chat-delete', (e, id) => {
    const { st, A } = Aof(e);
    const cid = String(id || '');
    const store = chatStore(st, A);
    const index = store.list.findIndex(chat => chat.id === cid);
    if (index < 0) return false;
    for (const winState of windows.values()) {
      if (winState.aiRequestChatId === cid) {
        ai.cancel(winState.aiRequestId);
        winState.aiRequestId = null;
        winState.aiRequestChatId = null;
      }
    }
    store.list.splice(index, 1);
    store.persist();
    store.notify();
    return true;
  });
  ipcMain.handle('dex:ai-chats-clear', (e) => {
    const { st, A } = Aof(e);
    for (const winState of windows.values()) {
      if (winState.accountId === st.accountId && winState.aiRequestChatId) {
        ai.cancel(winState.aiRequestId);
        winState.aiRequestId = null;
        winState.aiRequestChatId = null;
      }
    }
    if (st.agentRunId) agentRef().stopRun(st.agentRunId, 'stopped');
    const store = chatStore(st, A);
    store.list.length = 0;
    store.persist();
    store.notify();
    return true;
  });
  ipcMain.handle('dex:ai-chat-append', (e, { id, message } = {}) => {
    const { st, A } = Aof(e);
    const store = chatStore(st, A);
    const chat = store.find(id);
    if (!chat) throw new Error('Chat not found.');
    const next = cleanChatMessage(message);
    if (next.role === 'user' && chat.messages.length === 0 && !chat.titleEdited) {
      chat.title = next.text.replace(/\s+/g, ' ').trim().slice(0, 48) || 'Image chat';
    }
    chat.messages.push(next);
    chat.updatedAt = Date.now();
    // Memory hygiene: image bytes (base64, MBs each) accumulate across long
    // chats. Keep them only on the most recent messages — older ones keep
    // their text, which is all the model needs for context.
    if (chat.messages.length > 6) {
      for (const m of chat.messages.slice(0, -6)) {
        if (m && Array.isArray(m.images) && m.images.length) m.images = [];
      }
    }
    store.persist();
    store.notify();
    return chat;
  });
  // Dedicated report generation for the versioned report programme. Reports are a separate
  // product from websites: a compact report-only system prompt carries the
  // four-per-version quality rules, and the result is stored as a normal chat
  // message so the existing report viewer/preview works unchanged.
  // Reports are self-contained offline documents: the internal-page CSP allows
  // data:/blob: imagery but never http(s). Images therefore have to be embedded
  // at generation time — the renderer must never fetch a runtime URL.
  async function prepareReportImageEvidence(brief, context) {
    try {
      let sources = [];
      let researchText = '';
      try {
        const parsed = JSON.parse(String(context || ''));
        if (parsed && typeof parsed === 'object') {
          sources = Array.isArray(parsed.sources) ? parsed.sources : [];
          researchText = String(parsed.answer || parsed.text || '').slice(0, 6000);
          for (const s of (Array.isArray(parsed.searches) ? parsed.searches : [])) {
            if (s && Array.isArray(s.sources)) sources = sources.concat(s.sources);
          }
        }
      } catch { /* context is usually plain prose, not JSON */ }
      const candidates = siteResearchAssets.collectResearchCandidates({ userText: brief, researchText, sources })
        .slice(0, siteResearchAssets.MAX_ASSETS);
      if (!candidates.length) return { evidence: '', assets: [] };
      const fetched = await siteResearchAssets.fetchSiteAssets(candidates, {
        fetchBinary: fetchSiteAssetBinary,
        timeoutMs: 4000,
      });
      if (!fetched.assets.length) return { evidence: '', assets: [] };
      return {
        evidence: '\n\n' + siteResearchAssets.reportResearchEvidenceBlock(fetched.assets, { text: researchText }),
        assets: fetched.assets,
      };
    } catch (e) {
      return { evidence: '', assets: [] };
    }
  }

  async function inlineReportImages(artifact, assets) {
    const blocks = artifact && Array.isArray(artifact.blocks) ? artifact.blocks : [];
    if (!blocks.length) return { warnings: [] };
    const byId = new Map((Array.isArray(assets) ? assets : []).map((a) => [String(a.id || '').toLowerCase(), a]));
    const warnings = [];
    for (const b of blocks) {
      if (!b || b.type !== 'image') continue;
      const src = String(b.src || '');
      let asset = /^dexref[1-4]$/i.test(src) ? byId.get(src.toLowerCase()) : null;
      if (!asset && /^https?:\/\//i.test(src)) {
        try {
          const fetched = await siteResearchAssets.fetchSiteAssets([{ url: src }], {
            fetchBinary: fetchSiteAssetBinary,
            timeoutMs: 4000,
          });
          asset = fetched.assets[0] || null;
        } catch { /* handled by the neutral placeholder below */ }
      }
      if (asset && asset.dataUrl) {
        b.src = asset.dataUrl;
        const credit = String(asset.credit || '').trim();
        if (credit && !String(b.caption || '').includes(credit)) {
          b.caption = String(b.caption || '').trim() + (b.caption ? ' · ' : '') + credit;
        }
      } else if (!/^data:image\//i.test(src)) {
        b.src = siteResearchAssets.SAFE_SVG_DATA_URL;
        warnings.push('An image could not be embedded offline; showing a neutral placeholder.');
      }
    }
    return { warnings: warnings.slice(0, 4) };
  }

  ipcMain.handle('dex:ai-report-generate', async (e, { reqId, prompt, version, context } = {}) => {
    const { st, A } = Aof(e);
    const id = String(reqId || ('rpt' + Date.now().toString(36)));
    const brief = String(prompt || '').trim().slice(0, 12000);
    if (!brief) return { ok: false, error: 'Give the report a brief first.' };
    if (!ai.status().hasKey) return { ok: false, error: 'Connect Dexerion AI first.' };
    const requested = Number(version);
    const v = Number.isInteger(requested) && requested >= 1
      ? Math.min(reportVersions.REPORT_GENERATOR_VERSION, requested)
      : reportVersions.activeVersion();
    const imagePrep = await prepareReportImageEvidence(brief, context);
    const sys = reportSystemPrompt(v, context) + imagePrep.evidence;
    try {
      const out = await ai.streamReport(id, brief, () => {}, {
        memory: A.memory,
        difficulty: difficultyOf(A),
        systemOverride: sys,
      });
      if (out.cancelled) return { ok: false, reqId: id, error: 'Report generation was stopped.' };
      if (!out.artifact || out.artifact.kind !== 'report') {
        return { ok: false, reqId: id, error: out.artifactError || out.error || 'No usable report was returned. Try again.' };
      }
      const imageInfo = await inlineReportImages(out.artifact, imagePrep.assets);
      // Persist as a fresh chat: the user's brief, then the model's report.
      const store = chatStore(st, A);
      const chat = newChat(brief.replace(/\s+/g, ' ').trim().slice(0, 48) || 'Report');
      store.list.unshift(chat);
      chat.messages.push(cleanChatMessage({ role: 'user', text: brief }));
      chat.messages.push(cleanChatMessage({
        role: 'model', text: out.text || '', artifact: out.artifact, model: out.model,
      }));
      chat.updatedAt = Date.now();
      store.persist();
      store.notify();
      return {
        ok: true, reqId: id, artifact: out.artifact, chatId: chat.id,
        index: chat.messages.length - 1, version: v,
        usage: out.usage || null,
        warnings: (out.artifactWarnings || []).concat(imageInfo.warnings || []),
        repaired: Boolean(out.reportRepaired),
      };
    } catch (err) {
      return { ok: false, reqId: id, error: String(err && err.message || err) };
    }
  });
  // Report generator version for the E2E harness and diagnostics. The harness
  // pins a version via %TEMP%\dex-report-version; normal users get the newest.
  ipcMain.handle('dex:report-version', (e) => {
    needChrome(e);
    return {
      version: reportVersions.activeVersion(),
      latest: reportVersions.REPORT_GENERATOR_VERSION,
    };
  });
  // The report preset gallery (name, one-line description, shape text). The
  // renderer shows these in the composer; the model never sees the whole list.
  ipcMain.handle('dex:ai-presets', (e) => {
    needChrome(e);
    return reportPresets.REPORT_PRESETS;
  });
  // Report look controls: theme/paper/pattern/font are closed sets, re-checked
  // here so a corrupted renderer cannot store arbitrary CSS names. The report
  // body itself is untouched.
  ipcMain.handle('dex:ai-artifact-look', (e, { chatId, index, look } = {}) => {
    const { st, A } = Aof(e);
    const store = chatStore(st, A);
    const chat = store.find(String(chatId || ''));
    if (!chat) throw new Error('Chat not found.');
    const at = Number(index);
    const message = Number.isInteger(at) ? chat.messages[at] : null;
    if (!message || !message.artifact || message.artifact.kind !== 'report') {
      throw new Error('Report not found.');
    }
    const p = (look && typeof look === 'object') ? look : {};
    const pick = (value, list, fallback) => (list.includes(String(value || '')) ? String(value) : fallback);
    const art = JSON.parse(JSON.stringify(message.artifact));
    if (p.theme !== undefined) art.theme = pick(p.theme, aiArtifacts.REPORT_THEMES, art.theme);
    if (p.paper !== undefined) art.paper = pick(p.paper, aiArtifacts.REPORT_PAPERS, art.paper);
    if (p.pattern !== undefined) art.pattern = pick(p.pattern, aiArtifacts.REPORT_PATTERNS, art.pattern);
    if (p.font !== undefined) art.font = pick(p.font, aiArtifacts.REPORT_FONTS, art.font);
    message.artifact = art;
    chat.updatedAt = Date.now();
    store.persist();
    store.notify();
    return { ok: true, artifact: art };
  });
  // Persist report-level meta (annotations, versions, conditions, dependencies,
  // dynamicData, toc, searchable) merged into the stored artifact. Used by the
  // report page so notes, version records and data sources survive reopen.
  ipcMain.handle('dex:ai-artifact-patch', (e, { chatId, index, patch } = {}) => {
    const { st, A } = Aof(e);
    const store = chatStore(st, A);
    const chat = store.find(String(chatId || ''));
    if (!chat) throw new Error('Chat not found.');
    const at = Number(index);
    const message = Number.isInteger(at) ? chat.messages[at] : null;
    if (!message || !message.artifact || message.artifact.kind !== 'report') {
      throw new Error('Report not found.');
    }
    const allowed = ['annotations', 'versions', 'conditions', 'dependencies', 'dynamicData', 'toc', 'searchable'];
    // Meta from the viewer is user data: run it through the same normalizers
    // as a fresh artifact, or an oversized/hand-edited patch persists past
    // every bound the model paths honour (V20 polish pass).
    const normalizers = {
      annotations: (v) => (Array.isArray(v) ? v : []).slice(0, aiArtifacts.LIMITS.annotations).map(aiArtifacts.normalizeAnnotation).filter(Boolean),
      versions: (v) => (Array.isArray(v) ? v : []).slice(0, aiArtifacts.LIMITS.versions).map(aiArtifacts.normalizeVersion).filter(Boolean),
      conditions: (v) => (Array.isArray(v) ? v : []).slice(0, aiArtifacts.LIMITS.conditions).map(aiArtifacts.normalizeCondition).filter(Boolean),
      dependencies: (v) => (Array.isArray(v) ? v : []).slice(0, aiArtifacts.LIMITS.dependencies).map(aiArtifacts.normalizeDependency).filter(Boolean),
      dynamicData: (v) => (Array.isArray(v) ? v : []).slice(0, aiArtifacts.LIMITS.dynamicData).map(aiArtifacts.normalizeDynamicData).filter(Boolean),
    };
    const art = message.artifact;
    for (const key of allowed) {
      if (patch && typeof patch === 'object' && key in patch) art[key] = normalizers[key] ? normalizers[key](patch[key]) : patch[key];
    }
    art.updatedAt = Date.now();
    chat.updatedAt = Date.now();
    store.persist();
    store.notify();
    return { ok: true, artifact: art };
  });
  // Live source edit: rewrite a site artifact's files (or its single html) from
  // the Code panel and keep the previous version so the edit can be undone.
  // The new source goes through the same validator as a fresh artifact, so bad
  // paths and oversized files are rejected here rather than in the preview.
  ipcMain.handle('dex:ai-artifact-source-save', (e, payload) => {
    const { st, A } = Aof(e);
    const store = chatStore(st, A);
    const p = (payload && typeof payload === 'object') ? payload : {};
    const chat = store.find(String(p.chatId || ''));
    if (!chat) throw new Error('Chat not found.');
    const at = Number(p.index);
    const message = Number.isInteger(at) ? chat.messages[at] : null;
    if (!message || !message.artifact) throw new Error('Artifact not found.');
    const edit = artifactEdit.applySourceEdit(message.artifact, p);
    if (!edit.ok) return edit;
    message.artifact = edit.artifact;
    message.editedAt = Date.now();
    chat.updatedAt = Date.now();
    store.persist();
    store.notify();
    return { ok: true, artifact: edit.artifact, version: edit.artifact.version, warnings: edit.warnings };
  });

  // The report preview submits a structured draft. The older inline
  // reader still submits one block at a time.
  ipcMain.handle('dex:ai-report-edit', (e, payload) => {
    const { st, A } = Aof(e);
    const store = chatStore(st, A);
    const p = (payload && typeof payload === 'object') ? payload : {};
    const chat = store.find(String(p.chatId || ''));
    if (!chat) throw new Error('Chat not found.');
    const at = Number(p.index);
    const message = Number.isInteger(at) ? chat.messages[at] : null;
    if (!message || !message.artifact) throw new Error('Artifact not found.');
    const edit = artifactEdit.applyReportEdit(message.artifact, p);
    if (!edit.ok) return edit;
    if (Array.isArray(p.changes)) {
      const { commitArtifact } = require('./site-editor');
      if (!commitArtifact(chat, message, edit.artifact, store.persistSiteEdit)) {
        return { ok: false, error: 'Could not save the report. Please try again.' };
      }
    } else {
      message.artifact = edit.artifact;
      message.editedAt = Date.now();
      chat.updatedAt = Date.now();
      store.persist();
    }
    store.notify();
    return { ok: true, artifact: edit.artifact, version: edit.artifact.version, warnings: edit.warnings };
  });

  // Undo: swap the artifact back to a snapshot from its history.
  ipcMain.handle('dex:ai-artifact-restore', (e, payload) => {
    const { st, A } = Aof(e);
    const store = chatStore(st, A);
    const p = (payload && typeof payload === 'object') ? payload : {};
    const chat = store.find(String(p.chatId || ''));
    if (!chat) throw new Error('Chat not found.');
    const at = Number(p.index);
    const message = Number.isInteger(at) ? chat.messages[at] : null;
    if (!message || !message.artifact) throw new Error('Artifact not found.');
    const undo = artifactEdit.restoreVersion(message.artifact, p.at, p.intent);
    if (!undo.ok) return undo;
    message.artifact = undo.artifact;
    chat.updatedAt = Date.now();
    store.persist();
    store.notify();
    return { ok: true, artifact: undo.artifact, versions: undo.artifact.history.length };
  });

  // Quiz/flashcard progress: the person's answers, stored beside the artifact
  // so reopening a chat lands where they left off. Bounded by the validator.
  ipcMain.handle('dex:ai-artifact-state-set', (e, payload) => {
    const { st, A } = Aof(e);
    const store = chatStore(st, A);
    const p = (payload && typeof payload === 'object') ? payload : {};
    const chat = store.find(String(p.chatId || ''));
    if (!chat) return { ok: false, error: 'Chat not found.' };
    const at = Number(p.index);
    const message = Number.isInteger(at) ? chat.messages[at] : null;
    if (!message || !message.artifact) return { ok: false, error: 'Artifact not found.' };
    const state = aiArtifacts.normalizeArtifactState(p.state);
    if (!state) {
      delete message.artifactState;
    } else {
      message.artifactState = state;
    }
    store.persist();
    return { ok: true };
  });

  // Standalone HTML for any artifact kind. The renderer uses this for the
  // Download action and for "open this outside Dexerion": the bytes are a
  // complete document (report, site, quiz, deck, chart or timeline) that runs
  // offline with no app runtime.
  ipcMain.handle('dex:ai-artifact-html', (e, payload) => {
    Aof(e);
    const p = (payload && typeof payload === 'object') ? payload : {};
    const checked = aiArtifacts.normalizeArtifact(p.artifact);
    if (!checked.ok) return { ok: false, error: checked.error || 'The artifact could not be read.' };
    try {
      let artifact = checked.artifact;
      const warnings = [];
      if (artifact.kind === 'site' && p.page && Array.isArray(artifact.files) && artifact.files.length) {
        // "Download HTML" on a served site exports the page on screen: build
        // that page's single-file form from the file set (styles/scripts
        // inlined, exactly like the entry export).
        const built = aiArtifacts.assembleSiteDocument(artifact.files, warnings, String(p.page));
        if (built.error) return { ok: false, error: built.error };
        artifact = Object.assign({}, artifact, { html: built.html });
      }
      return {
        ok: true,
        kind: artifact.kind,
        title: artifact.title,
        page: artifact.kind === 'site' ? String(p.page || '') : '',
        html: artifactHtml.artifactHtml(artifact),
        warnings,
      };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  });

  // "Save PDF" for one served page: the artifact viewer's Print button and
  // the card's Download PDF both land here.
  ipcMain.handle('dex:ai-site-pdf', async (e, payload) => {
    const { st } = Aof(e);
    const p = (payload && typeof payload === 'object') ? payload : {};
    const checked = aiArtifacts.normalizeArtifact(p.artifact);
    if (!checked.ok || checked.artifact.kind !== 'site') {
      return { ok: false, error: 'Only websites can be printed this way.' };
    }
    const page = String(p.page || '')
      || (Array.isArray(checked.artifact.pages) && checked.artifact.pages[0])
      || 'index.html';
    const printed = await printSitePages(checked.artifact, [page]);
    if (!printed.length) return { ok: false, error: 'The page could not be printed.' };
    let target = (process.env.DEX_AI_TEST === '1' && typeof p.path === 'string') ? p.path : '';
    if (!target) {
      const result = await dialog.showSaveDialog(st.win, {
        title: 'Save PDF',
        defaultPath: pdfNameFor(page),
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (result.canceled || !result.filePath) return { ok: false, canceled: true };
      target = result.filePath;
    }
    try {
      await fs.promises.writeFile(target, printed[0].buffer);
      return { ok: true, path: target, bytes: printed[0].buffer.length, page };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  });

  // Serves a website preview from the in-memory dexsite:// registry. The
  // renderer gets back a real origin to point the frame at (multi-page
  // navigation, storage, modules, fetch of the site's own files) instead of a
  // flattened srcdoc document. Registration is content-addressed, so the same
  // files keep the same host (and its localStorage) across re-renders.
  ipcMain.handle('dex:ai-site-serve', (e, payload) => {
    const { st } = Aof(e);
    const p = (payload && typeof payload === 'object') ? payload : {};
    const checked = aiArtifacts.normalizeArtifact(p.artifact);
    if (!checked.ok) return { ok: false, error: checked.error || 'The artifact could not be read.' };
    if (checked.artifact.kind !== 'site') return { ok: false, error: 'Only websites are served from the virtual host.' };
    const info = aiSiteHost.registerSiteArtifact(siteRegistry, checked.artifact);
    if (!info) return { ok: false, error: 'This website has no files to serve — it renders as a single page instead.' };
    // The newest host is the one a frame is about to load: pin it and release
    // this window's previous pin so the byte-budget LRU never evicts a live
    // preview while still bounding total memory.
    const prevId = siteActiveHostByWin.get(st.id);
    if (prevId && prevId !== info.id) aiSiteHost.setSiteRegistryPin(siteRegistry, prevId, false);
    aiSiteHost.setSiteRegistryPin(siteRegistry, info.id, true);
    siteActiveHostByWin.set(st.id, info.id);
    const overlay = siteOverlayState.get(st.id);
    if (overlay?.editorOwner && e.sender === overlay.view.webContents) overlay.editorPreviewHost = info.id;
    return { ok: true, ...info, warnings: checked.warnings || [] };
  });

  // Preview diagnostics: the honest checklist behind the preview panel. Read
  // only — nothing is persisted, so the renderer can ask on every render.
  // Site diagnoses are expensive (full normalize + ~20 validator passes over
  // every file) and run on every card build and every edit save: cache by the
  // site's content hash (V20 polish pass). Debloat V131-V180 halves this bound
  // from 8 to 4; a changed site is still a new key by construction.
  const diagnoseCache = new Map();
  ipcMain.handle('dex:ai-artifact-diagnose', (e, payload) => {
    Aof(e);
    const p = (payload && typeof payload === 'object') ? payload : {};
    const rawFiles = p.artifact && p.artifact.kind === 'site' && Array.isArray(p.artifact.files)
      ? p.artifact.files.filter((f) => f && typeof f.path === 'string' && typeof f.content === 'string')
      : null;
    const cacheKey = (rawFiles && rawFiles.length)
      ? aiSiteHost.siteIdFor(rawFiles, '') : null;
    if (cacheKey) {
      const hit = diagnoseCache.get(cacheKey);
      if (hit) return hit;
    }
    const checked = aiArtifacts.normalizeArtifact(p.artifact);
    if (!checked.ok) {
      return {
        ok: false,
        level: 'error',
        issues: [{ level: 'error', code: 'invalid', message: checked.error || 'The artifact could not be read.' }],
        stats: {},
        warnings: checked.warnings || [],
      };
    }
    const result = { ...aiArtifacts.diagnoseArtifact(checked.artifact), warnings: checked.warnings || [] };
    if (cacheKey) {
      if (diagnoseCache.size >= BUDGETS.diagnoseCacheEntries) diagnoseCache.delete(diagnoseCache.keys().next().value);
      diagnoseCache.set(cacheKey, result);
    }
    return result;
  });

  // Project export: the artifact as files in a .zip (multi-file sites keep
  // their real structure; everything else gets HTML + Markdown + data).
  ipcMain.handle('dex:ai-artifact-zip', async (e, payload) => {
    const { st } = Aof(e);
    const p = (payload && typeof payload === 'object') ? payload : {};
    const checked = aiArtifacts.normalizeArtifact(p.artifact);
    if (!checked.ok) return { ok: false, error: checked.error || 'The artifact could not be read.' };
    let built;
    try {
      // Sites carry per-page PDFs (best effort: a print failure never blocks
      // the zip — the sources are the part that must always arrive).
      let pdfs = [];
      if (checked.artifact.kind === 'site') {
        try {
          const printed = await printSitePages(checked.artifact);
          pdfs = printed.map((x) => ({ name: pdfNameFor(x.page), buffer: x.buffer }));
        } catch { pdfs = []; }
        // The whole site as one PDF (V20): pages concatenated into one print
        // document — native pagination, no merge dependency, no byte splicing.
        try {
          const wholeHtml = artifactZip.wholeSitePrintHtml(checked.artifact);
          if (wholeHtml) {
            const whole = await reportExport.renderPdf(wholeHtml);
            if (whole && whole.length) pdfs.push({ name: 'site.pdf', buffer: whole });
          }
        } catch { /* per-page PDFs still ship */ }
      }
      built = artifactZip.artifactZip(checked.artifact, { name: p.name, pdfs });
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
    if (!built.ok) return built;
    let target = (process.env.DEX_AI_TEST === '1' && typeof p.path === 'string') ? p.path : '';
    if (!target) {
      const result = await dialog.showSaveDialog(st.win, {
        title: 'Save project',
        defaultPath: built.name + '.zip',
        filters: [{ name: 'Zip archive', extensions: ['zip'] }],
      });
      if (result.canceled || !result.filePath) return { ok: false, canceled: true };
      target = result.filePath;
    }
    try {
      await fs.promises.writeFile(target, built.buffer);
      return { ok: true, path: target, bytes: built.bytes, files: built.files };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  });

  // Search every artifact in every chat (title + body + source files).
  ipcMain.handle('dex:ai-artifacts-search', (e, payload) => {
    const { st, A } = Aof(e);
    const p = (payload && typeof payload === 'object') ? payload : {};
    const chats = chatStore(st, A).list;
    return aiArtifacts.searchArtifacts(chats, p.q, { limit: p.limit });
  });

  // Report export. The artifact is re-validated here; the renderer supplies
  // the standalone HTML and the Markdown body. DEX_AI_TEST can name a target
  // path so the e2e suite never opens a native save dialog.
  ipcMain.handle('dex:ai-report-export', async (e, payload) => {
    const { st } = Aof(e);
    const p = (payload && typeof payload === 'object') ? payload : {};
    const format = ['pdf', 'html', 'md', 'docx'].includes(p.format) ? p.format : 'html';
    const checked = aiArtifacts.normalizeArtifact(p.artifact);
    if (!checked.ok) {
      return { ok: false, error: 'The report could not be read.' };
    }
    const kind = checked.artifact.kind;
    // Charts, decks, quizzes, timelines and sites export as standalone HTML —
    // DOCX only knows how to lay out a report.
    if (kind !== 'report' && !['html', 'pdf'].includes(format)) {
      return { ok: false, error: 'This artifact can be exported as HTML or PDF.' };
    }
    const html = String(p.html || '').slice(0, 2000000)
      || artifactHtml.artifactHtml(checked.artifact);
    const markdown = String(p.markdown || '').slice(0, 1000000);
    const explicit = (process.env.DEX_AI_TEST === '1' && typeof p.path === 'string') ? p.path : '';
    try {
      return await reportExport.save({
        win: st.win,
        format,
        name: p.name || checked.artifact.title,
        html,
        markdown,
        artifact: checked.artifact,
        explicitPath: explicit,
      });
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  });

  // ---------- bookmark favicons ----------
  // The starred grid on the start page shows each site's real icon, so a
  // bookmark record can carry the favicon its page reported, stored as an
  // inline data URL. Internal pages are served a CSP whose img-src allows
  // only dexerion:/data:/blob: — a remote https icon URL would never paint
  // there, so the icon is fetched here and inlined. Resolution is strictly
  // best-effort: offline, hotlink-blocked or oversized icons just leave the
  // record without a favicon and the grid keeps its letter avatar.
  const queueBookmarkIcon = require('./bookmark-icon-queue').createBookmarkIconQueue();
  const FAVICON_MAX_BYTES = 256 * 1024;
  const faviconNoIcon = new Set();   // resolved empty this session; don't refetch

  function faviconDataUrl(u) {
    const src = String(u || '');
    if (/^data:image\//i.test(src)) return Promise.resolve(src);
    if (!/^https?:\/\//i.test(src)) return Promise.resolve('');
    return net.fetch(src, { signal: AbortSignal.timeout(8000) }).then(async (res) => {
      const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const declaredLength = Number(res.headers.get('content-length'));
      if (!res.ok || !/^image\//i.test(type) || declaredLength > FAVICON_MAX_BYTES) {
        await res.body?.cancel().catch(() => {});
        return '';
      }
      if (!res.body) return '';
      const reader = res.body.getReader();
      const chunks = [];
      let length = 0;
      let finished = false;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) { finished = true; break; }
          length += value.byteLength;
          if (length > FAVICON_MAX_BYTES) return '';
          chunks.push(Buffer.from(value));
        }
        if (!length) return '';
        return 'data:' + type + ';base64,' + Buffer.concat(chunks, length).toString('base64');
      } finally {
        if (!finished) await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    }).catch(() => '');
  }

  function patchBookmarkFavicon(A, pageUrl, dataUrl) {
    if (!dataUrl) return false;
    let patched = false;
    for (const k of Object.keys(A.bookmarks.roots)) {
      for (const b of (A.bookmarks.roots[k] || [])) {
        if (b && b.url === pageUrl && !b.favicon) { b.favicon = dataUrl; patched = true; }
      }
    }
    return patched;
  }

  // Resolve a bookmark's icon out of band: the star click stays instant and
  // the icon lands on the record (and re-broadcasts) once fetched. A bookmark
  // whose page reported no icon falls back to the origin's /favicon.ico.
  function resolveBookmarkFavicon(accountId, pageUrl, hint, force) {
    const key = JSON.stringify([accountId, pageUrl]);
    if (!force && faviconNoIcon.has(key)) return;
    queueBookmarkIcon(key, async () => {
      if (!getAccountMeta(accountId)) return;
      // Backfill can wait behind other requests; a bookmark removed in the
      // meantime is no longer a reason to contact its origin.
      const stillNeedsIcon = () => Object.values(accData(accountId).bookmarks.roots)
        .some(rows => rows?.some(b => b?.url === pageUrl && !b.favicon));
      if (!stillNeedsIcon()) return;
      try {
        let dataUrl = await faviconDataUrl(hint);
        // Account/bookmark lifetimes can also change between the two fetches.
        if (!dataUrl && getAccountMeta(accountId) && stillNeedsIcon()) {
          try { dataUrl = await faviconDataUrl(new URL(pageUrl).origin + '/favicon.ico'); } catch {}
        }
        if (!dataUrl) { faviconNoIcon.add(key); return; }
        if (!getAccountMeta(accountId)) return;
        const data = accData(accountId);
        if (patchBookmarkFavicon(data, pageUrl, dataUrl)) {
          saveAcc(accountId, 'bookmarks');
          pushStateForAccount(accountId);
          notifyNewTabBookmarkIcons(accountId);
        }
      } catch {
        faviconNoIcon.add(key);
      }
    }, force);
  }

  function notifyNewTabBookmarkIcons(accountId) {
    for (const st of windows.values()) {
      if (st.accountId !== accountId || st.private || st.preview || st.win.isDestroyed()) continue;
      for (const tab of st.tabs.values()) {
        if (!/^dexerion:\/\/newtab(?:[/?#]|$)/i.test(tab.url)) continue;
        const wc = tab.view?.webContents;
        if (!wc || wc.isDestroyed() || !/^dexerion:\/\/newtab(?:[/?#]|$)/i.test(wc.getURL())) continue;
        // Invalidate the account-local read. Do not send icon data or URLs.
        try { wc.send('dex:bookmark-icons-changed'); } catch {}
      }
    }
  }

  function publishBookmarks(accountId) {
    pushStateForAccount(accountId);
    for (const st of windows.values()) {
      if (st.accountId !== accountId) continue;
      for (const tab of st.tabs.values()) {
        if (!/^dexerion:\/\/(?:bookmarks|newtab)(?:[/?#]|$)/.test(tab.url)) continue;
        const wc = tab.view?.webContents;
        if (wc && !wc.isDestroyed()) wc.send('dex:bookmarks-changed');
      }
    }
  }

  function saveBookmarkChanges(st, data, next, notify = true) {
    if (data.bookmarks === next) return;
    // A generic account save can write bookmarks successfully and then fail
    // writing an unrelated file. This edit must have one transaction boundary.
    if (!profile.saveAccountBookmarks(st.accountId, next)) throw new Error('Could not save your bookmarks.');
    data.bookmarks = next;
    if (notify) publishBookmarks(st.accountId);
  }

  function bookmarkAllTabs(st) { return bookmarkTabs(st, st.order, false); }

  function bookmarkTabs(st, ids, selectedOnly) {
    if (st.preview) return { ok: false, error: 'Preview tabs cannot be bookmarked.' };
    const data = accData(st.accountId);
    const tabs = ids.map(id => st.tabs.get(id)).filter(Boolean)
      .map(tab => ({ url: restorableTabUrl(tab.url, st.accountId), title: tab.title }));
    const result = parity.bookmarkWindowTabs(data.bookmarks, tabs);
    if (!result.added) return { ok: true, message: selectedOnly
      ? (result.already ? 'Selected web pages are already bookmarked.' : 'No selected web pages to bookmark.')
      : (result.already ? 'All open web pages in this window are already bookmarked.' : 'No web pages in this window to bookmark.') };
    try { saveBookmarkChanges(st, data, result.bookmarks); }
    catch { return { ok: false, error: 'Could not save the tabs to bookmarks.' }; }
    const skipped = result.already ? ` · ${result.already} already saved` : '';
    return { ok: true, message: `Saved ${result.added} ${result.added === 1 ? 'tab' : 'tabs'} to “${result.name}”${skipped}.` };
  }

  require('./bookmark-transfer').registerBookmarkTransfer({
    ipcMain, dialog, authorize: event => parityPage(event, 'bookmarks'),
    read: state => accData(state.accountId), commit: saveBookmarkChanges,
  });
  // Keep repeated tab/title state pushes cheap. Bookmark edits replace
  // the root object; references to existing rows also let structured clone
  // share the already-serialized favicon with the full bookmark state.
  const starredCache = new WeakMap(), sidebarStarredCache = new WeakMap();
  function starredShortcuts(bookmarks, sidebarOnly = false) {
    const cache = sidebarOnly ? sidebarStarredCache : starredCache;
    const saved = cache.get(bookmarks);
    if (saved) return saved;
    const best = new Map();
    for (const rows of Object.values(bookmarks.roots)) {
      for (const row of rows || []) {
        if (!parity.webUrl(row?.url) || (sidebarOnly && row.hideFromPinnedSection === true)) continue;
        const prior = best.get(row.url);
        const time = Number.isFinite(row.at) ? row.at : 0;
        if (!prior || prior.time < time) best.set(row.url, { row, time });
      }
    }
    const rows = [...best.values()].sort((a,b) => b.time-a.time).slice(0,60).map(entry => entry.row);
    const result = { rows, more:best.size>rows.length };
    cache.set(bookmarks,result);
    return result;
  }
  function findPageBookmark(bookmarks, url, sidebarOnly = false) {
    let filed;
    for (const root of Object.keys(bookmarks.roots)) {
      for (const row of bookmarks.roots[root] || []) {
        if (row?.url !== url || (sidebarOnly && row.hideFromPinnedSection === true)) continue;
        const result = { id:row.id, url, root, folderId:row.tabFolderId ?? null };
        if (result.folderId === null) return result;
        filed ||= result;
      }
    }
    return filed;
  }
  function addPageBookmark(st, data, bm, folder, notify = true) {
    if (!parity.webUrl(bm?.url)) throw new Error('Only web pages can be bookmarked.');
    const hint = typeof bm.favicon === 'string' ? bm.favicon : '';
    const inline = /^data:image\//i.test(hint) && hint.length <= 512 * 1024;
    const row = { id:crypto.randomUUID(), title:String(bm.title || bm.url).slice(0,500), url:bm.url, at:Date.now() };
    if (inline) row.favicon = hint;
    const roots = { ...data.bookmarks.roots, [folder]:[row,...data.bookmarks.roots[folder]] };
    saveBookmarkChanges(st,data,{...data.bookmarks,roots},notify);
    if (!inline) resolveBookmarkFavicon(st.accountId,bm.url,hint,true);
    return true;
  }
  // The toolbar star describes a URL, not an individual folder row. New Tab
  // and the Library use the separate exact-row command for their remove UI.
  function removePageBookmark(st, data, url) {
    let changed = false;
    const roots = { ...data.bookmarks.roots };
    for (const [root, rows] of Object.entries(roots)) {
      const kept = rows.filter(row => row?.url !== url);
      if (kept.length !== rows.length) { roots[root] = kept; changed = true; }
    }
    if (!changed) return;
    const next = { ...data.bookmarks, roots };
    parity.pruneBookmarkFolders(next);
    saveBookmarkChanges(st,data,next);
  }
  ipcMain.handle('dex:bookmark-add', (e, bm) => {
    const { st, A } = Aof(e);
    if (st.preview || st.private || !getAccountMeta(st.accountId)) throw new Error('denied');
    return addPageBookmark(st,A,bm,bm?.folder === 'bar' && chromeSender(e).shell ? 'bar' : 'other');
  });
  // Favicon map for the start page's starred grid, keyed by bookmark URL.
  // Records without an icon get a one-shot background fetch (origin
  // /favicon.ico) so bookmarks that predate the grid's icons upgrade on
  // their own; the result is saved onto the record exactly as above.
  ipcMain.handle('dex:bookmark-favicons', (e, fetchMissing = true) => {
    const { st, A } = Aof(e);
    const out = {};
    for (const b of Object.values(A.bookmarks.roots).flat()) {
      if (!b || !b.url) continue;
      if (b.favicon) out[b.url] = String(b.favicon);
      else if (fetchMissing === true && !b.tabFolderId && /^https?:\/\//i.test(b.url)) resolveBookmarkFavicon(st.accountId, b.url, '');
    }
    return out;
  });
  ipcMain.handle('dex:bookmark-remove', (e, url) => {
    const { st, A } = Aof(e);
    if (st.preview || st.private || !getAccountMeta(st.accountId)) throw new Error('denied');
    removePageBookmark(st,A,url);
    return true;
  });
  ipcMain.handle('dex:bookmark-entry-remove', (e, target) => {
    const st = parityPage(e, 'bookmarks', 'newtab');
    if (st.preview || st.private || !getAccountMeta(st.accountId)) throw new Error('denied');
    const data = accData(st.accountId);
    saveBookmarkChanges(st, data, parity.removeBookmarkEntry(data.bookmarks, target));
    return true;
  });
  ipcMain.handle('dex:bookmark-folder-edit', (e, change) => {
    const st = parityPage(e, 'bookmarks');
    const data = accData(st.accountId);
    const result = parity.editBookmarkFolder(data.bookmarks, change);
    saveBookmarkChanges(st, data, result.bookmarks);
    return result.folder;
  });
  ipcMain.handle('dex:bookmark-move', (e, id, destination) => {
    const st = parityPage(e, 'bookmarks');
    const data = accData(st.accountId);
    saveBookmarkChanges(st, data, parity.placeBookmark(data.bookmarks, id, destination));
    return true;
  });
  ipcMain.handle('dex:is-bookmarked', (e, url) => {
    const { A } = Aof(e);
    return Object.values(A.bookmarks.roots).flat().some(b => b.url === url);
  });

  // history (per account)
  ipcMain.handle('dex:history', (e, q, limit) => {
    const { A } = Aof(e);
    const query = String(q || '').toLowerCase();
    if (query && limit === 300 && Array.isArray(A.history) && A.history.length > limit) {
      const rows = A.history;
      const result = [];
      const matches = h => (h.title + ' ' + h.url).toLowerCase().includes(query);
      for (let i = 0; i < rows.length; i++) {
        if (!(i in rows)) continue;
        const h = rows[i];
        if (result.length < limit) {
          if (matches(h)) result.push(h);
        } else if (typeof h.title !== 'string' || typeof h.url !== 'string' ||
                   h.title.length + h.url.length > 1e6) {
          // History loads raw JSON. Preserve coercion errors after the UI cap,
          // and still evaluate oversized strings to preserve length errors.
          matches(h);
        }
      }
      return result;
    }
    const list = query ? A.history.filter(h => (h.title + ' ' + h.url).toLowerCase().includes(query)) : A.history;
    return list.slice(0, limit || 200);
  });
  ipcMain.handle('dex:history-delete', (e, url) => {
    const { st, A } = Aof(e);
    return profile.deleteHistoryUrl(st.accountId, A, url);
  });
  ipcMain.handle('dex:history-clear', async (e, ...args) => {
    if (args.length) return 'failed';
    try {
      const { st, tab } = needChrome(e);
      const wc = e.sender, frame = e.senderFrame, win = st.win;
      const owner = st.tabs.get(tab), id = st.accountId, account = getAccountMeta(id);
      const epoch = tabReadDocumentEpoch.get(wc), url = frame.url;
      // Same-URL reloads and a departure followed by Back invalidate consent.
      const live = () => windows.get(st.id) === st && st.win === win && !win.isDestroyed() &&
        !st.private && !st.preview && account && !profile.accountRegistryNeedsRecovery &&
        st.accountId === id && getAccountMeta(id) === account && owner && st.tabs.get(tab) === owner &&
        owner.view?.webContents === wc && !wc.isDestroyed() && !wc.isLoadingMainFrame() &&
        frame === wc.mainFrame && frame.url === url && wc.getURL() === url &&
        /^dexerion:\/\/settings\/?(?:[?#].*)?$/.test(url) && tabReadDocumentEpoch.get(wc) === epoch;
      if (!Number.isSafeInteger(epoch) || !live()) return 'stale';
      const pending = profile.pendingSettingsHistoryClears;
      if (pending.has(id)) return 'busy';
      pending.add(id);
      try {
        const { response } = await showBrowserDialog(win, {
          title: 'Confirm action', type: 'danger', message: 'Clear visited pages and Top Sites for this profile?',
          buttons: ['Cancel', 'Clear history'], cancelId: 0, defaultId: 0,
        }, S.settings);
        if (response !== 1) return 'cancelled';
        if (!live()) return 'stale';
        const result = profile.clearAccountHistory(id, accData(id), { strict: true });
        if (result.ok === true || (result.ok === false && result.partial === true)) {
          invalidateSettingsHistoryViews(id);
        }
        if (result.ok === true) return 'cleared';
        if (result.partial === true) return 'partial';
        return result.unreadable ? 'unreadable' : 'failed';
      } finally {
        pending.delete(id);
      }
    } catch {
      return 'failed';
    }
  });

  // The write has committed. A closing window or frame must not change its result.
  function invalidateSettingsHistoryViews(id) {
    for (const st of windows.values()) {
      try {
        if (st.accountId !== id || st.private || st.preview || st.win.isDestroyed()) continue;
        for (const [key, tab] of st.tabs) {
          try {
            if (tab.lazy || tab.sleeping || tab.loading || tab.pendingUrl || tab.failure ||
                tab.stalledNavigation || !/^dexerion:\/\/history\/?(?:[?#].*)?$/.test(tab.url)) continue;
            const wc = tab.view?.webContents;
            if (!wc || wc.isDestroyed() || wc.isCrashed() || wc.isLoadingMainFrame()) continue;
            const frame = wc.mainFrame, epoch = tabReadDocumentEpoch.get(wc);
            if (!frame || frame.detached || frame.isDestroyed() || !Number.isSafeInteger(epoch) ||
                frame.url !== tab.url || wc.getURL() !== tab.url) continue;
            if (windows.get(st.id) !== st || st.tabs.get(key) !== tab || tab.id !== key ||
                tab.view?.webContents !== wc || frame !== wc.mainFrame || tabReadDocumentEpoch.get(wc) !== epoch) continue;
            frame.send('dex:settings-history-cleared');
          } catch {}
        }
      } catch {}
    }
  }

  // downloads
  ipcMain.handle('dex:downloads', (e) => { needChrome(e); return S.downloads; });
  const openingDownloads = new Map();
  ipcMain.handle('dex:download-open', async (e, id) => {
    needChrome(e);
    const d = S.downloads.find(x => x.id === id);
    if (d?.state !== 'completed' || typeof d.path !== 'string' || !d.path) return false;
    if (openingDownloads.has(id)) return openingDownloads.get(id);
    try {
      const result = shell.openPath(d.path).then(error => error === '', () => false);
      openingDownloads.set(id, result);
      return await result;
    } catch {
      return false;
    } finally {
      openingDownloads.delete(id);
    }
  });
  ipcMain.handle('dex:download-folder', async (e) => {
    needChrome(e);
    try {
      return (await shell.openPath(S.settings.downloadDir)) === '';
    } catch {
      return false;
    }
  });
  ipcMain.handle('dex:download-cancel', (e, id) => {
    needChrome(e);
    const rec = S.downloads.find(download => download.id === id);
    const item = downloadItems.get(id);
    if (!rec || !item || !rec.active) return false;
    rec.state = 'cancelled';
    rec.active = false;
    rec.canResume = false;
    rec.bytesPerSecond = 0;
    item.cancel();
    profile.saveSoon();
    notifyDownloads();
    return true;
  });
  ipcMain.handle('dex:download-pause', (e, id) => {
    needChrome(e);
    const rec = S.downloads.find(download => download.id === id);
    const item = downloadItems.get(id);
    // canResume() describes resuming an already paused/interrupted item.
    if (!rec || !item || !rec.active || rec.state !== 'progressing' ||
        item.getState() !== 'progressing' || item.isPaused()) return false;
    item.pause();
    if (downloadItems.get(id) !== item || !item.isPaused()) return false;
    rec.state = 'paused';
    rec.canResume = item.canResume();
    rec.bytesPerSecond = 0;
    profile.saveSoon();
    notifyDownloads();
    return true;
  });
  ipcMain.handle('dex:download-resume', (e, id) => {
    needChrome(e);
    const rec = S.downloads.find(download => download.id === id);
    const item = downloadItems.get(id);
    if (!rec || !item || !rec.active || !item.canResume() || (rec.state !== 'paused' && rec.state !== 'interrupted')) return false;
    const state = item.getState();
    if (state !== 'interrupted' && !(state === 'progressing' && item.isPaused())) return false;
    item.resume();
    if (downloadItems.get(id) !== item || item.isPaused()) return false;
    const next = item.getState();
    if (next !== 'progressing' && next !== 'interrupted') return false;
    rec.canResume = item.canResume();
    // A resumable interruption may restart asynchronously. Let normal updates
    // or the done event settle that existing record.
    rec.state = next === 'interrupted' && rec.canResume ? 'interrupted' : 'progressing';
    rec.bytesPerSecond = 0;
    profile.saveSoon();
    notifyDownloads();
    return true;
  });
  ipcMain.handle('dex:download-retry', (e, id) => {
    // Terminal 'interrupted'/'cancelled' rows hold no live DownloadItem, so
    // resume is impossible — start a fresh transfer for the same URL in this
    // window's account session. The old row stays as history.
    const { st } = needChrome(e);
    const rec = S.downloads.find(download => download.id === id);
    if (!rec || !rec.url) return false;
    if (rec.active) return false;
    if (rec.state !== 'interrupted' && rec.state !== 'cancelled') return false;
    const t = st.tabs.get(st.active);
    const wc = (t && t.view && t.view.webContents) || e.sender;
    if (!wc || wc.isDestroyed()) return false;
    try { wc.downloadURL(rec.url); } catch { return false; }
    return true;
  });
  ipcMain.handle('dex:download-delete', (e, id) => {
    needChrome(e);
    const rec = S.downloads.find(download => download.id === id);
    if (!rec) return true;
    if (pendingDownloadDeletes.has(id) || downloadRemovals.has(id)) return { ok: false, reason: 'busy' };
    if (sharedDownloadPath(rec)) return refuseSharedDownload(rec);
    const item = downloadItems.get(id);
    if (item) {
      pendingDownloadDeletes.add(id);
      rec.state = 'cancelled';
      rec.active = false;
      rec.bytesPerSecond = 0;
      item.cancel();
      profile.saveSoon();
      notifyDownloads();
      return true;
    }
    return removeDownload(id, true);
  });
  ipcMain.handle('dex:start-download', (e, url) => {
    const { st } = needChrome(e); const t = st.tabs.get(st.active);
    if (t) t.view.webContents.downloadURL(url);
  });

  // settings
  ipcMain.handle('dex:download-rule', (e) => {
    const { accountId } = parityPage(e, 'settings');
    return downloadRuleFor(accountId);
  });
  ipcMain.handle('dex:download-rule-remove', (e) => {
    const { accountId } = parityPage(e, 'settings');
    if (choosingDownloadFolder.has(accountId)) throw new Error('Finish choosing a folder first.');
    if (!profile.saveAccountDownloadRule(accountId, null)) throw new Error('Could not remove the download rule.');
    accountDownloadRules.set(accountId, null);
    return null;
  });
  ipcMain.handle('dex:download-rule-choose', async (e, input) => {
    const st = parityPage(e, 'settings');
    const accountId = st.accountId;
    const extension = downloadRouting.extensionRule(input);
    if (!extension) throw new Error('Enter one file extension, such as pdf.');
    if (choosingDownloadFolder.has(accountId)) throw new Error('A folder picker is already open.');
    choosingDownloadFolder.add(accountId);
    try {
      const current = downloadRuleFor(accountId);
      const result = await dialog.showOpenDialog(st.win, {
        title: 'Choose a download folder for .' + extension,
        defaultPath: (current && downloadRouting.routedDirectory(current, 'file.' + current.extension)) || app.getPath('downloads'),
        properties: ['openDirectory'],
      });
      if (result.canceled || result.filePaths.length !== 1) return null;
      if (parityPage(e, 'settings') !== st || st.accountId !== accountId || !getAccountMeta(accountId)) throw new Error('Settings changed while the folder picker was open.');
      const folder = downloadRouting.nativeDirectory(result.filePaths[0]);
      if (!folder) throw new Error('Choose an existing, writable folder.');
      const rule = { extension, folder };
      if (!profile.saveAccountDownloadRule(accountId, rule)) throw new Error('Could not save the download rule.');
      accountDownloadRules.set(accountId, rule);
      return rule;
    } finally {
      choosingDownloadFolder.delete(accountId);
    }
  });
  ipcMain.handle('dex:settings', (e) => { needChrome(e); return { ...S.settings, engines: SEARCH_ENGINES }; });
  function announceSessionRestore(enabled) {
    for (const state of windows.values()) {
      for (const tab of state.tabs.values()) {
        if (!/^dexerion:\/\/settings(?:[/?#]|$)/.test(tab.url)) continue;
        const contents = tab.view?.webContents;
        try { if (contents && !contents.isDestroyed()) contents.send('dex:session-restore-changed', enabled); } catch {}
      }
    }
  }
  ipcMain.handle('dex:session-restore-preference', (e, enabled) => {
    const state = parityPage(e, 'settings');
    if (state.preview) throw new Error('denied');
    if (typeof enabled !== 'boolean') throw new Error('Invalid session restore preference.');
    if (!profile.saveSessionRestorePreference(enabled)) throw new Error('Could not save your session restore preference.');
    announceSessionRestore(enabled);
    return enabled;
  });
  ipcMain.handle('dex:release-info', e => {
    needChrome(e);
    const release = releaseIdentity(app.getVersion?.(), process.versions.chrome);
    return { ...release, highlights: releaseHighlights(release.version) };
  });
  // Update commands are only reachable from the top-level Settings document.
  // No IPC input may control the feed, release, executable, or command line.
  function requireUpdateSettings(e) {
    const { st, tab } = needChrome(e);
    const wc = st.tabs.get(tab)?.view?.webContents;
    if (wc !== e.sender || !e.senderFrame || e.senderFrame !== wc.mainFrame ||
        !/^dexerion:\/\/settings\/?(?:[?#].*)?$/.test(e.senderFrame.url)) throw Error('denied');
    return st;
  }
  ipcMain.handle('dex:update-status', e => {
    requireUpdateSettings(e);
    return updater?.status() || { supported: false };
  });
  ipcMain.handle('dex:update-check', e => {
    const { win } = requireUpdateSettings(e);
    return updater?.checkAndOffer(win, true) || { state: 'unsupported' };
  });
  ipcMain.handle('dex:update-preference', (e, enabled) => {
    requireUpdateSettings(e);
    if (typeof enabled !== 'boolean') throw Error('Invalid update preference');
    if (!profile.saveSettingsPatch({ autoUpdate: enabled })) throw Error('Could not save your update preference.');
    return enabled;
  });

  // inspector (Chromium DevTools in Dexerion's own frame)
  ipcMain.handle('dex:inspector-toggle', (e, tabId) => {
    const { st } = needChrome(e);
    if (st.inspector && st.inspector.open) return closeInspector(st.id);
    return openInspector(st.id, tabId || st.active);
  });
  ipcMain.handle('dex:inspector-dock', (e, dock) => {
    const { st } = needChrome(e);
    return setInspectorDock(st.id, dock);
  });
  ipcMain.handle('dex:inspector-close', (e) => {
    const { st } = needChrome(e);
    return closeInspector(st.id);
  });
  // network state pages (dexerion://connecting, dexerion://offline)
  function netTargetOf(tab, wc) {
    const net = tabNet(tab);
    if (net && net.target) return net.target;
    // After a restart the tab's memory is gone; the page's own query still knows.
    try {
      const u = new URL(wc.getURL());
      const t = u.searchParams.get('t');
      if (t) return t;
    } catch {}
    return '';
  }
  ipcMain.handle('dex:net-give-up', (e) => {
    const { st, tab } = needChrome(e);
    const t = st.tabs.get(tab);
    if (!t) return false;
    return showOffline(st.id, tab, netTargetOf(t, t.view.webContents));
  });
  ipcMain.handle('dex:net-retry', (e) => {
    const { st, tab } = needChrome(e);
    const t = st.tabs.get(tab);
    if (!t) return false;
    const target = netTargetOf(t, t.view.webContents);
    if (!target) return false;
    return startWaiting(st.id, tab, target, { manual: true });
  });
  // The fallback panel's "Try again". It is not a chrome sender (it is a plain
  // inspector window we opened), so it is recognised by registration instead.
  ipcMain.handle('dex:inspector-retry', (e) => {
    const { st, panel } = needChrome(e);
    if (!panel) throw new Error('denied');
    const winId = st.id;
    const ins = st && st.inspector;
    if (!st || !ins || !ins.open) throw new Error('denied');
    const tabId = ins.tabId;
    closeInspector(winId);
    setTimeout(() => { try { openInspector(winId, tabId); } catch {} }, 60);
    return true;
  });
  // Notify the existing browser chrome and live surfaces only after the
  // narrow theme preference was persisted by the trusted direct sidebar.
  function publishDexiTheme() {
    syncTheme();
    applySelectionAccentAll();
    broadcastUiTheme();
    for (const id of windows.keys()) { layout(id); pushState(id); }
  }
  ipcMain.handle('dex:sizing-preview', (e, gesture, level) => {
    const { st, tab } = needChrome(e);
    const sender = e.sender, frame = e.senderFrame;
    if (!tab || frame !== sender.mainFrame || !isSizingDocument(frame) ||
        !Number.isSafeInteger(gesture) || gesture < 1 || (level !== null && !uiZoom.validLevel(level))) return false;
    const old = sizingGesture.get(sender);
    if (old?.frame === frame && (gesture < old.gesture || (gesture === old.gesture && old.ended))) return false;
    if (level === null) {
      sizingGesture.set(sender, { frame, gesture, ended: true });
      if (st.sizingPreview?.sender === sender && st.sizingPreview.gesture <= gesture) clearSizingPreview(st, sender, true, false);
      return true;
    }
    if (!sizingPreviewAllowed(st, tab, sender)) return false;
    if (sizingPreviewOwner && sizingPreviewOwner !== st) clearSizingPreview(sizingPreviewOwner);
    let preview = st.sizingPreview;
    if (!preview || preview.gesture !== gesture || preview.sender !== sender || preview.frame !== frame) {
      if (preview) clearSizingPreview(st, null, false);
      // Read once before asking the shell to paint, not after it has reflowed.
      const bounds = { ...st.tabs.get(tab).view.getBounds() };
      if (bounds.width <= 0 || bounds.height <= 0) return false;
      preview = st.sizingPreview = { sender, frame, gesture, tab, bounds, level: null, painted: new Map() };
      sizingPreviewOwner = st;
      sizingGesture.set(sender, { frame, gesture, ended: false });
    }
    if (preview.level !== level) {
      preview.level = level;
      sendSizingPreview(st, preview, level);
    }
    return true;
  });
  ipcMain.handle('dex:settings-save', (e, patch, resizeGesture) => {
    needChrome(e);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Invalid settings.');
    if (Object.hasOwn(patch, 'gpuMode')) throw new Error('Change graphics mode from the three-dot menu.');
    if (patch.restoreSession !== undefined && typeof patch.restoreSession !== 'boolean') throw new Error('Invalid session restore preference.');
    if (patch.fontSize !== undefined && !textSize.validSize(patch.fontSize)) throw new Error('Unsupported font size');
    if (Object.hasOwn(patch, 'uiZoom') && (!uiZoom.validLevel(patch.uiZoom) ||
        e.senderFrame !== e.sender.mainFrame || !/^dexerion:\/\/settings(?:[/?#]|$)/i.test(e.senderFrame?.url || ''))) {
      throw new Error('Invalid Appearance zoom setting.');
    }
    if (Object.hasOwn(patch, 'uiZoom') && resizeGesture !== undefined) {
      const fence = sizingGesture.get(e.sender);
      if (!Number.isSafeInteger(resizeGesture) || resizeGesture < 1 ||
          (fence?.frame === e.senderFrame && (resizeGesture < fence.gesture ||
            (resizeGesture === fence.gesture && fence.ended)))) throw new Error('Sizing preview was cancelled.');
    }
    const previousRestoreSession = S.settings.restoreSession;
    const previousSize = textSize.normalizeSize(S.settings.fontSize);
    const previousZoom = uiZoom.level(S.settings.uiZoom);
    const oldAppearance = appearancePatch(S.settings);
    const change = appearancePatch(patch);
    const allowed = ['searchEngine', 'customSearchUrl', 'homepage', 'restoreSession', 'showBookmarksBar', 'downloadDir', 'aiModel', 'uiDensity', 'fontSize', 'uiZoom'];
    for (const key of allowed) if (patch[key] !== undefined) change[key] = patch[key];
    // Legacy font-size callers (including older first-party controls) had
    // app and web effects. Keep that behavior; the new slider sends only uiZoom.
    if (Object.hasOwn(change, 'fontSize') && !Object.hasOwn(change, 'uiZoom'))
      change.uiZoom = uiZoom.fromSettings({ fontSize: change.fontSize });
    if (patch.memorySaver !== undefined) change.memorySaver = Boolean(patch.memorySaver);
    if (patch.memoryCapMB !== undefined) change.memoryCapMB = clampCapMB(patch.memoryCapMB);
    if (patch.welcomeDaily !== undefined) change.welcomeDaily = Boolean(patch.welcomeDaily);
    if (patch.skin !== undefined && UI_SKINS.includes(String(patch.skin))) change.skin = String(patch.skin);
    // Only the explicit Settings switch owns this stronger acknowledgement.
    const bookmarkBarSave = Object.keys(patch).length === 1 && Object.hasOwn(patch, 'showBookmarksBar') &&
      typeof patch.showBookmarksBar === 'boolean' && e.senderFrame === e.sender?.mainFrame &&
      /^dexerion:\/\/settings(?:[/?#]|$)/i.test(e.senderFrame?.url || '');
    if (!profile.saveSettingsPatch(change, { requireFlush: Object.hasOwn(change, 'uiZoom') || bookmarkBarSave }))
      throw new Error('Could not save your settings.');
    if (previousSize !== S.settings.fontSize) void textSize.applyToTabs(windows, S.settings.fontSize);
    const paintTheme = S.settings.theme !== oldAppearance.theme || S.settings.accent !== oldAppearance.accent;
    const paintZoom = previousZoom !== uiZoom.level(S.settings.uiZoom);
    if (paintZoom) websiteZoom.refresh();
    if (paintTheme || paintZoom) {
      syncTheme();
      if (paintTheme) applySelectionAccentAll();
      broadcastUiTheme();
    }
    if (previousRestoreSession !== S.settings.restoreSession) announceSessionRestore(S.settings.restoreSession);
    for (const id of windows.keys()) { layout(id); pushState(id); }
    return S.settings;
  });
  // ---------- Focus Timer (Pomodoro) ----------
  ipcMain.handle('dex:pomo-state', (e) => {
    needChrome(e);
    return pomodoro.state();
  });
  ipcMain.handle('dex:pomo-start', (e, phase, opts) => {
    needChrome(e);
    return pomodoro.start(phase === 'break' ? 'break' : 'work', opts || {});
  });
  ipcMain.handle('dex:pomo-toggle', (e) => { needChrome(e); return pomodoro.toggle(); });
  ipcMain.handle('dex:pomo-pause', (e) => { needChrome(e); return pomodoro.pause(); });
  ipcMain.handle('dex:pomo-skip', (e) => { needChrome(e); return pomodoro.skip(); });
  ipcMain.handle('dex:pomo-reset', (e) => { needChrome(e); return pomodoro.reset(); });
  ipcMain.handle('dex:pomo-configure', (e, patch) => { needChrome(e); return pomodoro.configure(patch || {}); });
  ipcMain.handle('dex:pomo-block-add', (e, input) => { needChrome(e); return pomodoro.addBlock(String(input || '')); });
  ipcMain.handle('dex:pomo-block-remove', (e, input) => { needChrome(e); return pomodoro.removeBlock(String(input || '')); });
  ipcMain.handle('dex:top-sites', (e) => {
    const { A } = Aof(e);
    return Object.entries(A.topSites).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([host]) => ({ host, url: 'https://' + host }));
  });
  ipcMain.handle('dex:recent', (e, n) => { const { A } = Aof(e); return A.history.slice(0, n || 8); });

  // ---------- process memory (Task Manager-style figures) ----------
  // Whole-app total, per-process breakdown and the Memory Saver state.
  ipcMain.handle('dex:memory', (e, mode) => {
    needChrome(e);
    return mode === 'summary' ? buildMemorySummary() : buildMemoryReport();
  });

  // Adaptive GPU / power diagnostics (internal; used by the power benchmark
  // harness and tests, not surfaced in the UI).
  ipcMain.handle('dex:power-state', (e) => {
    needChrome(e);
    return powerState();
  });

  // B1 probe seam (read-only, trusted chrome only, no renderer calls it): the
  // background-visibility probes read what each open overlay page — and the
  // covered page tab while the fullscreen search surface is open — actually
  // does: whether requestAnimationFrame still fires (frame production is the
  // power lever B1 targets; document.visibilityState is reported too, but a
  // runtime detach+hide suspends rAF while the visibility state can stay
  // stale-visible — see probe-wcv-semantics).
  ipcMain.handle('dex:overlay-state', async (e) => {
    needChrome(e);
    const readView = async (view) => {
      if (!view || view.webContents.isDestroyed()) return null;
      let doc = '';
      try { doc = String(await view.webContents.executeJavaScript('String(document.visibilityState)', true)); } catch {}
      let raf = null;
      try {
        raf = Boolean(await view.webContents.executeJavaScript(
          'new Promise((res) => { requestAnimationFrame(() => res(true)); setTimeout(() => res(false), 900); })', true));
      } catch {}
      return { doc, rafProducing: raf };
    };
    const out = {};
    // A frozen renderer delays its own timers, so every read is raced against
    // a main-side deadline; a late page simply reports nulls.
    const bounded = async (p) => Promise.race([
      p,
      new Promise((res) => { const t = setTimeout(() => res(null), 5000); if (t.unref) t.unref(); }),
    ]);
    for (const st of windows.values()) {
      if (!st || st.win.isDestroyed()) continue;
      let minimized = null;
      try { minimized = st.win.isMinimized(); } catch {}
      const [snip, report, site, page] = await Promise.all([
        bounded(readView((snipState.get(st.id) || {}).view)),
        bounded(readView((reportOverlayState.get(st.id) || {}).view)),
        bounded(readView((siteOverlayState.get(st.id) || {}).view)),
        bounded(readView((st.tabs.get(st.active) || {}).view)),
      ]);
      out[st.id] = {
        minimized,
        snip, report, site, page,
      };
    }
    return out;
  });

  // Read-only GPU diagnostics: what Chromium actually decided at boot. The
  // GPU child's command line is NOT a reliable oracle — the browser process
  // consumes GPU switches and forwards them encoded (--gpu-preferences) — so
  // the tests read the truth from here instead.
  ipcMain.handle('dex:gpu-info', (e) => {
    needChrome(e);
    let features = {};
    try { features = app.getGPUFeatureStatus() || {}; } catch {}
    return {
      features,
      switches: {
        disableGpu: app.commandLine.hasSwitch('disable-gpu'),
        forceLowPowerGpu: app.commandLine.hasSwitch('force-low-power-gpu'),
        gpuRasterization: app.commandLine.hasSwitch('enable-gpu-rasterization'),
        zeroCopy: app.commandLine.hasSwitch('enable-zero-copy'),
        gpuMemBudgetMB: app.commandLine.getSwitchValue('force-gpu-mem-available-mb') || null,
      },
    };
  });

  // extensions
  ipcMain.handle('dex:ext-list', (e) => {
    needChrome(e);
    // Normalize: expose a top-level `id` (display id) — raw records use an
    // ids map per session, which left the manager UI sending undefined.
    return extensions.records().map(r => ({ ...r, id: extensions.displayId(r) }));
  });
  ipcMain.handle('dex:ext-load-unpacked', async (e) => {
    needChrome(e);
    // Accept a folder, .zip, or .crx — like Chrome's Load unpacked plus
    // packaged-extension install in one picker.
    const r = await dialog.showOpenDialog({
      filters: [{ name: 'Extension (folder, .zip or .crx)', extensions: ['zip', 'crx'] }],
      properties: ['openDirectory', 'openFile'],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const p = r.filePaths[0];
    const rec = /\.(zip|crx)$/i.test(p) ? await extensions.installFromCrxOrZip(p) : await extensions.loadUnpacked(p);
    broadcastState(); return rec;
  });
  ipcMain.handle('dex:ext-toggle', async (e, id, on) => { needChrome(e); const r = await extensions.setEnabled(id, on); broadcastState(); return r; });
  ipcMain.handle('dex:ext-reload', async (e, id) => { needChrome(e); const r = await extensions.reload(id); broadcastState(); return r; });
  ipcMain.handle('dex:ext-remove', async (e, id) => { needChrome(e); await extensions.remove(id); broadcastState(); return true; });
  ipcMain.handle('dex:ext-install-file', async (e) => {
    needChrome(e);
    const r = await dialog.showOpenDialog({ filters: [{ name: 'Extension', extensions: ['crx', 'zip'] }], properties: ['openFile'] });
    if (r.canceled) return null;
    const rec = await extensions.installFromCrxOrZip(r.filePaths[0]);
    broadcastState(); return rec;
  });
  ipcMain.handle('dex:ext-install-store', async (e, url) => {
    needChrome(e);
    const rec = await extensions.installFromWebStoreUrl(url);
    broadcastState(); return rec;
  });
  ipcMain.handle('dex:ext-popup', (e, id) => { const { st } = needChrome(e); openExtensionPopup(st, id); });
  // Real extension icons (Chrome shows action/default icons, not placeholders).
  // Manifest + PNG bytes are cached per extension+size: the manager grid fires
  // N icon IPCs in a burst and each one used to do 2 sync disk reads on the
  // main thread.
  const extIconCache = new Map();
  ipcMain.handle('dex:ext-icon', (e, id, size) => {
    needChrome(e);
    try {
      const key = String(id) + '@' + String(size || 48);
      if (extIconCache.has(key)) return extIconCache.get(key);
      const rec = extensions.findRec(id);
      if (!rec || !rec.path) return null;
      const m = JSON.parse(fs.readFileSync(path.join(rec.path, 'manifest.json'), 'utf8'));
      const pick = (obj) => {
        if (!obj) return null;
        if (typeof obj === 'string') return obj;
        const want = size || 48;
        const keys = Object.keys(obj).map(Number).filter(Boolean).sort((a, b) => a - b);
        if (!keys.length) return null;
        const fit = keys.filter(k => k >= want);
        return obj[String(fit.length ? fit[0] : keys[keys.length - 1])];
      };
      const rel = pick(m.action && m.action.default_icon) || pick(m.icons) || pick(m.browser_action && m.browser_action.default_icon);
      if (!rel) return null;
      const fp = path.join(rec.path, rel.replace(/\//g, path.sep));
      if (!fs.existsSync(fp)) return null;
      const ext = path.extname(fp).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.svg' ? 'image/svg+xml' : 'application/octet-stream';
      const out = `data:${mime};base64,` + fs.readFileSync(fp).toString('base64');
      // Cap the cache so a profile with many extensions cannot grow it forever.
      if (extIconCache.size > 120) extIconCache.clear();
      extIconCache.set(key, out);
      return out;
    } catch { return null; }
  });
  // ---------- accounts ----------
  async function createAccount(name, email, googleEmail) {
    profile.requireAccountRegistry();
    // Concurrent windows can create accounts in the same millisecond. An ID
    // is also a session partition and a profile directory, not just a label.
    const id = 'a' + crypto.randomUUID().replace(/-/g, '');
    const used = listAccounts().map(a => a.color);
    const color = AVATAR_COLORS.find(c => !used.includes(c)) || AVATAR_COLORS[listAccounts().length % AVATAR_COLORS.length];
    const g = String(googleEmail || '').trim().slice(0, 120);
    if (g && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(g)) throw new Error('Enter a valid Google email.');
    const meta = {
      id, name: String(name || 'Account').slice(0, 40) || 'Account',
      email: String(email || '').slice(0, 80), googleEmail: g, color, createdAt: Date.now(),
    };
    S.accounts.push(meta);
    profile.saveSoon();
    accData(id);
    saveAcc(id);
    sesFor(id);
    return accountPublic(id);
  }
  ipcMain.handle('dex:account-list', (e) => {
    needChrome(e);
    return { accounts: listAccounts().map(a => accountPublic(a.id)), defaultAccountId: S.defaultAccountId || 'default' };
  });
  ipcMain.handle('dex:account-create', async (e, { name, email, googleEmail } = {}) => {
    needChrome(e);
    return createAccount(name, email, googleEmail);
  });
  ipcMain.handle('dex:account-rename', (e, { id, name } = {}) => {
    needChrome(e);
    profile.requireAccountRegistry();
    const m = getAccountMeta(id);
    if (!m) throw new Error('unknown account');
    const nm = String(name || '').trim().slice(0, 40);
    if (!nm) throw new Error('Give the account a name.');
    m.name = nm;
    profile.saveSoon();
    broadcastState();
    return accountPublic(id);
  });
  // Avatar arrives already downscaled to 256px PNG by the renderer, so the
  // profile stays small; we only validate the header and write bytes.
  ipcMain.handle('dex:account-avatar', (e, { id, dataUrl } = {}) => {
    needChrome(e);
    profile.requireAccountRegistry();
    const m = getAccountMeta(id);
    if (!m) throw new Error('unknown account');
    const s = String(dataUrl || '');
    const mt = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(s);
    if (!mt) throw new Error('Use a PNG image.');
    const buf = Buffer.from(mt[1], 'base64');
    if (!buf.length) throw new Error('That image could not be read.');
    if (buf.length > 3 * 1024 * 1024) throw new Error('Image is too large.');
    fs.mkdirSync(profile.dir, { recursive: true });
    fs.writeFileSync(path.join(profile.dir, 'avatar-' + id + '.png'), buf);
    m.avatar = true;
    profile.saveSoon();
    broadcastState();
    return accountPublic(id);
  });
  ipcMain.handle('dex:account-avatar-clear', (e, { id } = {}) => {
    needChrome(e);
    profile.requireAccountRegistry();
    const m = getAccountMeta(id);
    if (!m) throw new Error('unknown account');
    try { fs.unlinkSync(path.join(profile.dir, 'avatar-' + id + '.png')); } catch {}
    delete m.avatar;
    profile.saveSoon();
    broadcastState();
    return accountPublic(id);
  });
  ipcMain.handle('dex:account-switch', (e, id) => {
    const { st: prior } = needChrome(e);
    if (!getAccountMeta(id)) throw new Error('unknown account');
    clearTabIdentifier(prior.tabs.get(prior.active)?.view?.webContents);
    clearCredentialChoice(prior);
    const wid = newWindow(undefined, id);
    const st = windows.get(wid);
    if (st) st.win.focus();
    return wid;
  });
  ipcMain.handle('dex:account-default', (e, id) => {
    const { st } = needChrome(e);
    profile.requireAccountRegistry();
    if (!getAccountMeta(id)) throw new Error('unknown account');
    if (!profile.setDefaultAccount(id)) {
      void showBrowserDialog(st.win, {
        message: 'Could not save the default account. The current default was kept.',
      }, S.settings).catch(() => {});
      return false;
    }
    broadcastState();
    return true;
  });
  ipcMain.handle('dex:account-delete', async (e, id) => {
    needChrome(e);
    profile.requireAccountRegistry();
    if (id === 'default') throw new Error('The built-in account cannot be deleted.');
    const i = listAccounts().findIndex(a => a.id === id);
    if (i < 0) throw new Error('unknown account');
    // Closing the first window can synchronously resume its startup batch.
    // Freeze it until this validated registry deletion has taken effect.
    const retiring = pendingStartup?.accountId === id ? pendingStartup : null;
    if (retiring) retiring.retiring = true;
    for (const st of [...windows.values()]) {
      if (st.accountId === id) { try { st.win.close(); } catch {} }
    }
    listAccounts().splice(i, 1);
    if (S.defaultAccountId === id) S.defaultAccountId = 'default';
    if (retiring && pendingStartup === retiring) {
      // Only an explicit removal cancels ownership. A missing lookup can
      // mean an unreadable registry and must never release queued URLs.
      pendingStartup = null;
      retiring.links.length = 0;
      retiring.cancel?.();
    }
    // Window close events save a short-lived recovery snapshot. Forget
    // deleted-account URLs immediately, including a quit within that grace.
    for (const [wid, row] of pendingRows) if (row.accountId === id) pendingRows.delete(wid);
    for (const [key, row] of deferredRestoreRows) if (row.accountId === id) deferredRestoreRows.delete(key);
    S.tabs.windows = S.tabs.windows.filter(row => row?.accountId !== id);
    const pending = accountTimers.get(id);
    if (pending) clearTimeout(pending.timer);
    accountTimers.delete(id);
    accountCache.delete(id);
    accountPopupBlocks.delete(id);
    accountMediaPermissions.get(id)?.disable();
    accountMediaPermissions.delete(id);
    accountKeywords.delete(id);
    accountReaderAppearance.delete(id);
    websiteZoom.clearAccount(id);
    accountDownloadRules.delete(id);
    for (const [key, article] of readerPages) if (article.accountId === id) readerPages.delete(key);
    try { fs.rmSync(profile.accountDir(id), { recursive: true, force: true }); } catch {}
    try { fs.unlinkSync(path.join(profile.dir, 'avatar-' + id + '.png')); } catch {}
    try {
      // A never-opened account still has a persistent partition to clear.
      // Do not initialize browsing, downloads or extensions just to remove it.
      const retiringSession = accountSessions.get(id) ||
        sessionModule.session.fromPartition('persist:dexacc-' + id);
      await retiringSession.clearStorageData();
    } catch {}
    accountSessions.delete(id);
    profile.saveSoon();
    broadcastState();
    return true;
  });

  // ---------- password manager IPC ----------
  ipcMain.handle('dex:credential-suggest', (e, input) => {
    const k = credentialSender(e);
    const username = input?.username;
    if (!k || currentIdentifier(k.wc) || typeof username !== 'string' || username.length > 512 || !credentialVault.available()) return null;
    const matches = profileLogins(k.profileId).filter(l => l?.origin === k.origin &&
      (!username || l.username === username));
    if (matches.length !== 1) return null; // no arbitrary choice among logins
    const record = matches[0];
    const password = credentialVault.open({ ...k, username: record.username }, record.secret);
    return password ? { username: record.username, password } : null;
  });
  ipcMain.on('dex:credential-choices', (e, input) => {
    const k = credentialSender(e);
    const intent = input?.intent;
    if (!k || typeof intent !== 'string' || !/^[a-f0-9-]{36}$/.test(intent)) return;
    clearCredentialChoice(k.st);
    const mode = input?.mode;
    const site = stageIdentifier(k.origin, input?.action);
    const step = currentIdentifier(k.wc);
    const records = mode === 'login' && !step ? matchingLoginChoices(profileLogins(k.profileId), k.origin)
      : mode === 'identifier' && site ? matchingLoginChoices(profileLogins(k.profileId), k.origin, true)
      : mode === 'password' && site && step?.profileId === k.profileId &&
        isIdentifierDestination(step, k.frame.url) && liveCredentialRecord(k, step.record) ? [step.record] : [];
    if (!records.length || !credentialVault.available()) {
      try { k.frame.send('dex:credential-choice-close', intent); } catch {}
      return;
    }
    const pending = { ...k, href: k.frame.url, token: crypto.randomUUID(), intent, records, selected: null,
      mode, site, step, expiry: Date.now() + credentialChoiceMs };
    if (!isCurrentChoice(k.st, pending)) {
      try { k.frame.send('dex:credential-choice-close', intent); } catch {}
      return;
    }
    pending.timer = setTimeout(() => clearCredentialChoice(k.st, k.wc), credentialChoiceMs);
    pending.timer.unref();
    credentialChoices.set(k.st.id, pending);
    try {
      if (input.keyboard === true) k.st.win.webContents.focus();
      k.st.win.webContents.send('dex:login-choice', { token: pending.token, host: new URL(k.origin).host,
        usernames: records.map(record => record.username), mode, keyboard: input.keyboard === true });
    } catch { clearCredentialChoice(k.st, k.wc); }
  });
  ipcMain.handle('dex:login-choice-pick', (e, input) => {
    const frame = frameOf(e);
    const { st, shell: fromShell } = chromeSender(e);
    if (!frame || !fromShell || !frame.url.startsWith('file:')) throw new Error('denied');
    const pending = credentialChoices.get(st.id);
    if (!pending || pending.token !== input?.token || pending.selected !== null) return false;
    if (!isCurrentChoice(st, pending) || input.index === null) {
      clearCredentialChoice(st, pending.wc);
      return false;
    }
    if (!Number.isInteger(input.index) || !pending.records[input.index]) return false;
    pending.selected = pending.records[input.index];
    try { pending.frame.send('dex:credential-choice-check', pending.intent); }
    catch { clearCredentialChoice(st, pending.wc); return false; }
    return true;
  });
  ipcMain.on('dex:credential-choice-cancel', (e, intent) => {
    const k = credentialSender(e);
    const pending = k && credentialChoices.get(k.st.id);
    if (pending && pending.intent === intent && pending.frame === k.frame) clearCredentialChoice(k.st, k.wc);
  });
  ipcMain.on('dex:credential-choice-ready', (e, intent) => {
    const k = credentialSender(e);
    const pending = k && credentialChoices.get(k.st.id);
    if (!pending?.selected || pending.intent !== intent || pending.frame !== k.frame || pending.wc !== k.wc ||
        k.profileId !== pending.profileId || !isCurrentChoice(k.st, pending)) return;
    clearCredentialChoice(k.st, k.wc, false); // single-use; preload still waits for this intent
    const record = pending.selected;
    let fill = null;
    if (liveCredentialRecord(k, record) && credentialVault.available()) {
      if (pending.mode === 'identifier') {
        clearTabIdentifier(k.wc);
        const step = { ...pending.site, profileId: k.profileId, record, frame: k.frame, href: k.frame.url,
          intent, expiry: Date.now() + credentialPromptMs };
        step.timer = setTimeout(() => clearTabIdentifier(k.wc), credentialPromptMs);
        step.timer.unref();
        credentialIdentifiers.set(k.wc, step);
        // No vault decrypt or passwords in the first document. The selected
        // identifier is written only by the still-current, isolated preload.
        fill = { username: record.username };
      } else if (pending.mode === 'password') {
        const step = currentIdentifier(k.wc);
        if (step === pending.step && step?.profileId === k.profileId && step.record === record &&
            isIdentifierDestination(step, k.frame.url)) {
          clearTabIdentifier(k.wc);
          const password = credentialVault.open({ ...k, username: record.username }, record.secret);
          if (password) fill = { password };
        }
      } else if (!currentIdentifier(k.wc)) {
        const password = credentialVault.open({ ...k, username: record.username }, record.secret);
        if (password) fill = { username: record.username, password };
      }
    }
    try {
      if (fill) k.frame.send('dex:credential-choice-fill', intent, fill);
      else k.frame.send('dex:credential-choice-close', intent);
    } catch { if (pending.mode === 'identifier') clearTabIdentifier(k.wc); }
  });
  ipcMain.on('dex:credential-identifier-submit', (e, input) => {
    const k = credentialSender(e);
    if (!k || k.st.htmlFullscreen || k.st.win.isMinimized()) return;
    const step = currentIdentifier(k.wc);
    if (!step || step.phase !== 'offered' || step.intent !== input?.intent ||
        step.profileId !== k.profileId || step.frame !== k.frame || step.href !== k.frame.url ||
        !liveCredentialRecord(k, step.record)) return;
    advanceTabIdentifier(k.wc, 'submit', input.action);
  });
  ipcMain.on('dex:credential-identifier-cancel', e => {
    const k = credentialSender(e);
    if (k && currentIdentifier(k.wc)?.phase === 'offered') clearTabIdentifier(k.wc);
  });
  ipcMain.on('dex:credential-submission', (e, input) => {
    const k = credentialSender(e);
    if (!k) return;
    clearTabCredentials(k.st, k.wc);
    const record = beginCredentialSubmission(k.origin, input);
    if (!record) return;
    record.profileId = k.profileId;
    record.expiry = Date.now() + credentialSubmissionMs;
    record.timer = setTimeout(() => clearCredentialSubmission(k.wc), credentialSubmissionMs);
    record.timer.unref();
    credentialSubmissions.set(k.wc, record);
  });
  ipcMain.on('dex:credential-document-ready', (e, state) => {
    const k = credentialSender(e);
    if (!k) return;
    const record = credentialSubmissions.get(k.wc);
    if (!record || record.phase !== 'document') return;
    clearCredentialSubmission(k.wc);
    if (record.expiry <= Date.now() || record.profileId !== k.profileId ||
        !eligibleCredentialDocument(record, k.frame.url, state)) return;
    const match = profileLogins(k.profileId).find(l => l?.origin === k.origin && l.username === record.username);
    const previous = credentialVault.open(record, match?.secret);
    if (previous === record.password) return;
    clearCredentialPrompt(k.st);
    const token = crypto.randomUUID();
    const pending = { token, wc: k.wc, frame: k.frame, profileId: k.profileId, origin: k.origin,
      username: record.username, password: record.password, expiry: Date.now() + credentialPromptMs };
    pending.timer = setTimeout(() => clearCredentialPrompt(k.st, k.wc), credentialPromptMs);
    pending.timer.unref();
    credentialPrompts.set(k.st.id, pending);
    try {
      k.st.win.webContents.send('dex:login-prompt', {
        token, host: new URL(k.origin).host, username: record.username, update: Boolean(match),
      });
    } catch { clearCredentialPrompt(k.st, k.wc, false); }
  });
  ipcMain.handle('dex:login-save', (e, input) => {
    const frame = frameOf(e);
    const { st, shell: fromShell } = chromeSender(e);
    if (!frame || !fromShell || !frame.url.startsWith('file:')) throw new Error('denied');
    const pending = credentialPrompts.get(st.id);
    if (!pending || input?.token !== pending.token) return { ok: false, reason: 'expired' };
    clearCredentialPrompt(st, pending.wc, false);
    if (input?.save !== true) return { ok: false, reason: 'dismissed' };
    if (pending.expiry <= Date.now() || pending.profileId !== st.accountId || st.preview || st.private ||
        !getAccountMeta(st.accountId) || st.tabs.get(st.active)?.view?.webContents !== pending.wc ||
        pending.wc.isDestroyed() || pending.wc.mainFrame !== pending.frame ||
        credentialOrigin(pending.frame.url) !== pending.origin) return { ok: false, reason: 'expired' };
    const secret = credentialVault.seal(pending, pending.password);
    if (!secret) return { ok: false, reason: 'vault' };
    const logins = profileLogins(st.accountId).filter(l =>
      !(l?.origin === pending.origin && l.username === pending.username));
    logins.push({ origin: pending.origin, username: pending.username, secret, updatedAt: Date.now() });
    if (!profile.saveAccountLogins(st.accountId, logins)) return { ok: false, reason: 'disk' };
    accData(st.accountId).logins = logins;
    for (const w of windows.values()) if (w.accountId === st.accountId) clearCredentialChoice(w);
    return { ok: true };
  });
  ipcMain.handle('dex:logins', e => {
    const { st } = Aof(e);
    return profileLogins(st.accountId).filter(l => l && typeof l.origin === 'string').map(l => ({
      origin: l.origin, username: l.username, updatedAt: l.updatedAt,
      legacy: l.secret?.format !== 'dex-os-credential-v1',
    }));
  });
  ipcMain.handle('dex:login-delete', (e, { origin, username } = {}) => {
    const { st, A } = Aof(e);
    const logins = profileLogins(st.accountId).filter(l => !(l?.origin === origin && l.username === username));
    if (!profile.saveAccountLogins(st.accountId, logins)) return false;
    A.logins = logins;
    for (const w of windows.values()) if (w.accountId === st.accountId) clearCredentialChoice(w);
    return true;
  });

  // ---------- Google integration ----------
  // Honest model: Dexerion cannot mint Google sessions (that would defeat
  // Google's own auth). Instead each Dexerion account links a Google email,
  // used to pre-select on a first sign-in; per-session cookies decide whether
  // to show the chooser or go straight to the service. See googleUrl above.
  // Detector: runs on real Google pages, reads the signed-in account email
  // from Google's own profile chip and reports it — "Continue with Google"
  // opens the genuine chooser, Dexerion links whatever you sign in with.
  ipcMain.handle('dex:google-detected', (e, { email } = {}) => {
    const k = chromeSender(e);
    if (!k.st || !k.tab || k.internal || profile.accountRegistryNeedsRecovery) return false;
    const source = new URL(e.senderFrame.url);
    if (!['http:', 'https:'].includes(source.protocol) || !source.hostname.endsWith('.google.com')) return false;
    const em = String(email || '').trim().slice(0, 120);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return false;
    const m = getAccountMeta(k.st.accountId);
    if (!m) return false;
    // Two separate facts: googleEmail is the DEFAULT used to pre-select on a
    // first sign-in, activeEmail is whoever Google actually has us signed in
    // as right now. Keeping them apart is what lets the user switch accounts
    // without Dexerion dragging them back.
    const autoFilled = !m.googleEmail;
    if (autoFilled) m.googleEmail = em;
    const changed = autoFilled || m.activeEmail !== em;
    m.activeEmail = em;
    if (!changed) return false;
    profile.saveSoon();
    broadcastState();
    return true;
  });
  async function googleStatus(accountId) {
    const id = (accountId && getAccountMeta(accountId)) ? accountId : 'default';
    const m = getAccountMeta(id) || {};
    try {
      const s = sesFor(id);
      const cookies = await s.cookies.get({ domain: '.google.com' });
      const names = new Set(cookies.map(c => c.name));
      const signedIn = ['SID', 'SSID'].every(n => names.has(n));
      return { signedIn, email: m.googleEmail || '', activeEmail: m.activeEmail || '' };
    } catch {
      return { signedIn: false, email: m.googleEmail || '', activeEmail: m.activeEmail || '' };
    }
  }
  ipcMain.handle('dex:account-google', (e, { id, email } = {}) => {
    needChrome(e);
    profile.requireAccountRegistry();
    const m = getAccountMeta(id);
    if (!m) throw new Error('unknown account');
    const em = String(email || '').trim().slice(0, 120);
    if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) throw new Error('Enter a valid Google email.');
    m.googleEmail = em;
    profile.saveSoon();
    broadcastState();
    return accountPublic(id);
  });
  ipcMain.handle('dex:account-google-unlink', (e, { id } = {}) => {
    needChrome(e);
    profile.requireAccountRegistry();
    const m = getAccountMeta(id);
    if (!m) throw new Error('unknown account');
    m.googleEmail = '';
    m.activeEmail = '';
    profile.saveSoon();
    broadcastState();
    return true;
  });
  ipcMain.handle('dex:google-status', async (e, { accountId } = {}) => {
    needChrome(e);
    return googleStatus(accountId);
  });
  ipcMain.handle('dex:google-open', async (e, { accountId, service } = {}) => {
    const { st } = needChrome(e);
    const id = (accountId && getAccountMeta(accountId)) ? accountId : st.accountId;
    const m = getAccountMeta(id) || {};
    // Only pre-select the linked email when there is no session yet. If one
    // exists, go straight to the service so a deliberate account switch sticks.
    const g = await googleStatus(id);
    const target_url = googleUrl(service, m.googleEmail, g.signedIn);
    // Open inside the linked account's own window so the right session is used.
    let target = [...windows.values()].find(w => w.accountId === id);
    if (!target) {
      const wid = newWindow(undefined, id);
      target = windows.get(wid);
    }
    if (target) {
      try { target.win.focus(); } catch {}
      newTab(target.id, target_url, false);
    }
    return true;
  });
  // Future-AI capability requests (deny-by-default; see permissions.js).
  ipcMain.handle('dex:ai-request', (e, perm) => {
    needChrome(e);
    return permissions.request('assist', perm);
  });
  // The page and the three-dot menu are two siblings in the same window.
  // Only the menu rectangle sits above the active page; no tab is hidden or
  // resized to paint the menu. Create the little renderer on demand and close
  // it when dismissed so it costs no idle renderer or compositing work.
  function watchOptionsMenuKeys(st, contents) {
    if (process.platform === 'darwin') return;
    let altPressed = false;
    contents.on('blur', () => { altPressed = false; });
    contents.on('before-input-event', (event, input) => {
      if (snipInputLocked(st)) { event.preventDefault(); return; }
      const plain = !input.shift && !input.control && !input.meta;
      let toggle = false;
      if (input.type === 'keyDown' && !input.isAutoRepeat) {
        altPressed = plain && input.key === 'Alt';
        toggle = plain && !input.alt && input.key === 'F10';
      } else if (input.type === 'keyUp' && input.key === 'Alt') {
        toggle = plain && altPressed;
        altPressed = false;
      }
      if (!toggle) return;
      event.preventDefault();
      if (!st.win.webContents.isDestroyed()) st.win.webContents.send('dex:menu', 'toggle-options-menu');
    });
  }
  function optionsMenuShell(e) {
    const st = needChrome(e).st;
    if (e.sender !== st.win.webContents || e.senderFrame !== e.sender.mainFrame) throw new Error('denied');
    return st;
  }
  function closeOptionsMenu(st, restoreFocus = false, restoreInvoker = false) {
    const rec = st?.optionsMenu;
    if (!rec) return;
    st.optionsMenu = null;
    for (const wc of rec.pageContents) { try { wc.off('before-mouse-event', rec.onPagePress); } catch {} }
    try { st.win.contentView.removeChildView(rec.view); } catch {}
    try { rec.view.webContents.close(); } catch {}
    try {
      if (restoreInvoker && rec.invokerContents && !rec.invokerContents.isDestroyed() &&
          (st.split || [st.active]).some(id => {
            const view = st.tabs.get(id)?.view;
            return view?.webContents === rec.invokerContents && view.getVisible();
          })) {
        rec.invokerContents.focus();
        restoreFocus = false;
      }
      if (restoreFocus) st.win.webContents.focus();
      st.win.webContents.send('dex:options-menu-state', { open: false, restoreFocus, restoreInvoker });
    } catch {}
  }
  function positionOptionsMenu(st, b = st.win.getContentBounds()) {
    const rec = st.optionsMenu;
    if (!rec?.ready || !st.win.isVisible() || st.win.isMinimized()) return;
    const zoom = uiZoom.scale(S.settings.uiZoom);
    const width = Math.max(1, Math.min(Math.round(320 * zoom), b.width - 12));
    const x = Math.max(0, Math.min(b.width - width, b.width - rec.right - width));
    const height = Math.max(1, Math.min(Math.round(636 * zoom), b.height - 12));
    // Short windows keep room under the toolbar, with a scrollable menu.
    const y = Math.max(0, Math.min(rec.top, b.height - Math.min(height, 160)));
    const content = st.win.contentView;
    if (content.children.at(-1) !== rec.view) content.addChildView(rec.view); // above tab and preview views
    rec.view.setBounds({ x, y, width, height: Math.min(height, b.height - y - (b.height > 12 ? 6 : 0)) });
  }
  ipcMain.handle('dex:options-menu-toggle', async (e, anchor = {}) => {
    const st = optionsMenuShell(e);
    if (st.optionsMenu) { closeOptionsMenu(st, true, anchor?.fromShortcut === true); return false; }
    if (st.htmlFullscreen || st.commandPaletteOpen || !Number.isFinite(anchor?.x) || !Number.isFinite(anchor?.y)) return false;
    closeSuggest(st.id);
    const b = st.win.getContentBounds();
    const view = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, 'options-menu-preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
      },
    });
    const wc = view.webContents;
    watchOptionsMenuKeys(st, wc);
    view.setBackgroundColor('#00000000');
    view.setVisible(false);
    const pageContents = (st.split || [st.active]).map(id => st.tabs.get(id)?.view?.webContents).filter(Boolean);
    const rec = {
      view, ready: false,
      pageContents,
      invokerContents: anchor.fromShortcut === true ? pageContents.find(page => page.isFocused()) : null,
      // Add listeners only to the pages actually beneath an open menu.
      onPagePress: (_event, input) => { if (input.type === 'mouseDown') closeOptionsMenu(st); },
      right: Math.max(6, b.width - Math.round(anchor.x)),
      top: Math.max(0, Math.round(anchor.y) + 5),
    };
    st.optionsMenu = rec;
    for (const pageContents of rec.pageContents) pageContents.on('before-mouse-event', rec.onPagePress);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', ev => ev.preventDefault());
    wc.on('render-process-gone', () => { if (st.optionsMenu === rec) closeOptionsMenu(st); });
    wc.on('destroyed', () => { if (st.optionsMenu === rec) closeOptionsMenu(st); });
    wc.on('blur', () => {
      // Shell clicks have their own pointerdown handling, which also lets
      // someone click the same toolbar button a second time to toggle it off.
      setImmediate(() => {
        if (st.optionsMenu === rec && !st.win.webContents.isFocused() && !wc.isFocused()) closeOptionsMenu(st);
      });
    });
    st.win.webContents.send('dex:options-menu-state', { open: true });
    try {
      const account = accountPublic(st.accountId).name + ((S.defaultAccountId || 'default') === st.accountId ? ' (default)' : '');
      await wc.loadFile(path.join(__dirname, '../renderer/options-menu.html'), { query: {
        theme: st.previewMode || S.settings.theme || 'dark', skin: st.skin || uiSkin(),
        accent: S.settings.accent || '', account, keyboard: anchor.keyboard === true ? '1' : '0',
        release: releaseIdentity(app.getVersion?.()).version || '', uiZoom: String(uiZoom.level(S.settings.uiZoom)),
        ...(st.private || st.preview ? {} : {
          graphicsMode: adaptivePower.normalizeGpuMode(S.settings.gpuMode),
          graphicsActive: bootGraphicsMode,
        }),
      } });
      if (st.optionsMenu !== rec) return false;
      if (st.win.isMinimized() || !st.win.isVisible()) { closeOptionsMenu(st); return false; }
      rec.ready = true;
      positionOptionsMenu(st);
      view.setVisible(true);
      wc.focus();
      return true;
    } catch {
      if (st.optionsMenu === rec) closeOptionsMenu(st);
      return false;
    }
  });
  ipcMain.handle('dex:options-menu-close', e => { closeOptionsMenu(optionsMenuShell(e)); });
  ipcMain.on('dex:options-menu-choice', (e, action) => {
    const st = [...windows.values()].find(w => w.optionsMenu?.view.webContents === e.sender);
    if (!st || e.senderFrame !== e.sender.mainFrame) return;
    const picked = typeof action === 'string' && /^[a-z-]{1,30}$/.test(action);
    if (action !== null && !picked) return;
    const graphicsMode = adaptivePower.graphicsMenuChoice(action);
    if (graphicsMode || action === 'graphics-restart') {
      // This is app-wide. Only the actual attached first-party menu in a
      // normal window can save it; no page, AI tool or preview can do so.
      if (st.private || st.preview) return;
      closeOptionsMenu(st, true);
      const pending = graphicsMode || adaptivePower.normalizeGpuMode(S.settings.gpuMode);
      const changing = graphicsMode && pending !== S.settings.gpuMode;
      if ((changing && !profile.saveSettingsPatch({ gpuMode: pending }, { requireFlush: true })) ||
          (pending !== bootGraphicsMode && !profile.hasSavedGraphicsMode(pending))) {
        void showBrowserDialog(st.win, {
          title: 'Graphics', type: 'error', message: 'Couldn’t save the graphics preference.',
          detail: 'Your current mode has not changed.',
        }, S.settings).catch(() => {});
        return;
      }
      if (pending !== bootGraphicsMode) {
        const restoreNote = S.settings.restoreSession === false
          ? 'Session restore is off, so open tabs won’t reopen.' : 'Private windows won’t reopen.';
        void showBrowserDialog(st.win, {
          title: 'Graphics', message: 'Restart Dexerion to apply your graphics mode?',
          detail: 'This closes Dexerion windows. ' + restoreNote,
          buttons: ['Restart now', 'Later'], defaultId: 1, cancelId: 1,
        }, S.settings).then(({ response }) => {
          if (response !== 0 || st.win.isDestroyed() || S.settings.gpuMode !== pending) return;
          let sessionRefused = false;
          if (profile.hasSavedGraphicsMode(pending) && restartGraphics(pending, () => { sessionRefused = true; })) return;
          void showBrowserDialog(st.win, {
            title: 'Graphics', message: 'Dexerion can’t restart right now.',
            detail: profile.hasSavedGraphicsMode(pending)
              ? sessionRefused
                ? 'The preference is saved, but Dexerion couldn’t save your open tabs. Your windows are still open.'
                : 'The preference is saved. Finish any update, then try again from the Graphics menu.'
              : 'Couldn’t save the graphics preference.',
          }, S.settings).catch(() => {});
        }).catch(() => {});
      }
      return;
    }
    if (typeof action === 'string' && action.startsWith('graphics-')) return;
    closeOptionsMenu(st, true, action === null);
    if (action === 'bookmark') st.win.webContents.send('dex:menu', action, 'explicit-bookmark-choice');
    else if (action === 'settings') st.win.webContents.send('dex:menu', action, 'explicit-settings-choice');
    else if (picked) st.win.webContents.send('dex:menu', action);
  });
  ipcMain.handle('dex:command-palette-visible', (e, visible, invocationOrRestore) => {
    const st = optionsMenuShell(e);
    const open = visible === true;
    if (open && st.htmlFullscreen) return false;
    if (open) closeOptionsMenu(st);
    if (st.commandPaletteOpen === open) return true;
    let restore = null;
    if (open) {
      const pending = st.commandPalettePending;
      st.commandPaletteInvoker = pending && pending.invocation === invocationOrRestore ? pending : null;
    } else {
      // Only cancellation can return input to the opener. A chosen command or
      // tab owns its own focus, including switches to another window.
      if (invocationOrRestore === true && st.win.webContents.isFocused()) restore = st.commandPaletteInvoker;
      st.commandPaletteInvoker = null;
    }
    st.commandPalettePending = null;
    st.commandPaletteOpen = open;
    layout(st.id);
    if (restore) focusPalettePage(st, restore.tabId, restore);
    return true;
  });
  // ---------- default browser (Settings UI) ----------
  // Windows blocks apps from flipping UserChoice themselves, so "make
  // default" ensures registration then opens Default apps for the user.
  ipcMain.handle('dex:default-status', async (e) => {
    needChrome(e);
    return require('./defaultbrowser').defaultStatus();
  });
  ipcMain.handle('dex:default-make', async (e) => {
    needChrome(e);
    try {
      const eapp = app;
      if (eapp.isPackaged) {
        await require('./defaultbrowser').registerBrowser(eapp.getPath('exe'));
      }
      await shell.openExternal('ms-settings:defaultapps');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  });

  // ---------- Dexerion Assistant (NVIDIA NIM + persistent memory) ----------
  // Chrome/internal pages only: an untrusted https page must never be able
  // to spend the user's API quota, read the conversation, or their key.
  // Context-menu handoff (scAI pendingPrompt): the menu stashes what was
  // asked about; the sidebar picks it up when it opens.
  function stashAiPrompt(winId, pending) {
    const st = windows.get(winId);
    if (!st) return;
    st.aiPending = { kind: pending.kind === 'page' ? 'page' : 'selection', text: String(pending.text || '').slice(0, 4000), at: Date.now() };
    st.aiOpen = true;
    layout(st.id);
    try { st.win.webContents.send('dex:ai-open'); } catch {}
  }
  ipcMain.handle('dex:ai-take-pending', (e) => {
    const { st } = needChrome(e);
    const p = st.aiPending || null;
    st.aiPending = null;
    return p && (Date.now() - (p.at || 0)) < 5 * 60 * 1000 ? p : null;
  });
  // "Open this chat in the panel", used by the Files page: stash the chat id
  // as a pending item and open the panel; the sidebar opens it on arrival.
  ipcMain.handle('dex:ai-open-chat', (e, id) => {
    const { st, A } = Aof(e);
    const chat = chatStore(st, A).find(String(id || ''));
    if (!chat) throw new Error('Chat not found.');
    st.aiPending = { kind: 'chat', chatId: chat.id, at: Date.now() };
    st.aiOpen = true;
    layout(st.id);
    try { st.win.webContents.send('dex:ai-open'); } catch {}
    return true;
  });
  // The app menu's "New AI chat" and Ctrl+Shift+O: open the panel on a fresh
  // conversation in one step (the sidebar creates it when the pending lands).
  ipcMain.handle('dex:ai-new-chat', (e) => {
    const { st } = Aof(e);
    st.aiPending = { kind: 'new-chat', at: Date.now() };
    st.aiOpen = true;
    layout(st.id);
    try { st.win.webContents.send('dex:ai-open'); } catch {}
    return true;
  });
  ipcMain.handle('dex:ai-history', (e) => {
    const { st } = Aof(e);
    st.aiOpen = true;
    layout(st.id);
    try { st.win.webContents.send('dex:ai-history-open'); } catch {}
    return true;
  });
  // The Files home: every report in this account's visible chats, newest
  // first, with just enough metadata to list and open one.
  // Every artifact in the account, newest first. The channel name predates the
  // other kinds; the rows carry `kind` so a caller can label and route them.
  ipcMain.handle('dex:ai-reports-list', (e) => {
    const { st, A } = Aof(e);
    const out = [];
    for (const chat of chatStore(st, A).list) {
      (chat.messages || []).forEach((message, index) => {
        const art = message && message.artifact;
        if (!art || !art.kind) return;
        out.push({
          chatId: chat.id,
          index,
          kind: String(art.kind),
          title: art.title || (art.kind === 'report' ? 'Report' : 'Artifact'),
          theme: art.theme || 'clean',
          version: art.version || 1,
          files: Array.isArray(art.files) ? art.files.length : 0,
          updatedAt: Number(art.updatedAt || chat.updatedAt || chat.createdAt) || 0,
        });
      });
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out.slice(0, 200);
  });
  ipcMain.handle('dex:ai-status', (e) => {
    const { A } = Aof(e);
    // The effort tier is the default chooser: status reports the model that
    // effort will actually use (a manual pin still wins over it).
    return ai.status(difficultyOf(A));
  });
  // The manual skill list for /help, the "/" picker and settings — the same
  // registry the model sees, minus the planned ones.
  ipcMain.handle('dex:ai-skills', (e) => {
    needChrome(e);
    return {
      skills: skills.readySkills().map((s) => ({ id: s.id, name: s.name, tier: s.tier, description: s.description })),
    };
  });
  // Open tabs for the "@" mention picker.
  ipcMain.handle('dex:ai-tabs-list', (e) => {
    const { st } = Aof(e);
    return st.order.map((id) => {
      const t = st.tabs.get(id);
      const group = t && t.groupId ? st.groups.get(t.groupId) : null;
      return { id, title: String((t && t.title) || 'Tab'), url: String((t && t.url) || ''), active: id === st.active, group: group ? group.name : null };
    }).filter((t) => /^https?:/i.test(t.url) || t.active);
  });
  // Store the NIM key, encrypted in the main process. Blank keeps the stored
  // one; an explicit empty string clears it.
  ipcMain.handle('dex:ai-key-set', (e, key) => {
    needChrome(e);
    const result = ai.save({ key: key === undefined ? undefined : String(key) });
    // Broadcast so open sidebars re-read their status (F-07: a key set from
    // outside the panel — via Settings or another path — must update the
    // sidebar instead of leaving it stuck on the setup card).
    try { broadcast('dex:ai-key-changed', { hasKey: Boolean(key) }); } catch {}
    return result;
  });
  ipcMain.handle('dex:ai-key-clear', (e) => {
    needChrome(e);
    const result = ai.save({ key: '' });
    try { broadcast('dex:ai-key-changed', { hasKey: false }); } catch {}
    return result;
  });
  // The live catalogue of models this key can reach, so the picker never
  // offers a model that has been retired.
  ipcMain.handle('dex:ai-models-refresh', async (e) => {
    needChrome(e);
    try { await ai.refreshModels(); return { ok: true, ...ai.status() }; }
    catch (err) { return { ok: false, error: String(err && err.message || err) }; }
  });
  // Pending picks are private to the probe. Every window continues to see
  // the last committed preference until the current owner gets a verdict.
  ipcMain.handle('dex:ai-model-set', async (e, model) => {
    const { A } = Aof(e);
    // ProfileStore schedules a separate write. Its later disk errors belong
    // to ProfileStore and cannot be observed by this handler.
    const mirror = (value) => {
      try {
        S.settings.aiModel = value;
        profile.saveSoon();
        return '';
      } catch {
        return 'The profile update could not be scheduled.';
      }
    };
    try {
      const before = ai.status(difficultyOf(A)).model || '';
      const picked = String(model || '').trim();
      if (!picked) {
        const current = ai.setModel('');
        const warning = mirror(current);
        return warning ? { ok: true, model: current, warning } : { ok: true, model: current };
      }
      const owner = ai.beginModelPick(picked);
      const verdict = await ai.verifyModel(picked, owner);
      const committed = ai.acceptVerification(owner, picked, verdict);
      if (!committed) return { ok: false, error: 'Model selection changed.' };
      if (verdict.modelMissing) {
        let reverted = before;
        try { reverted = ai.status(difficultyOf(A)).model || reverted; } catch {}
        const warning = mirror(reverted);
        const error = warning ? 'Model unavailable. Pin removed. ' + warning
          : verdict.error || 'That model is not available on your account.';
        return { ok: false, model: reverted, error };
      }
      const warning = mirror(picked);
      if (verdict.ok) {
        // The probe already warmed the connection.
        return warning ? { ok: true, model: picked, warningKind: 'profile-mirror', warning: 'Model verified and saved. ' + warning }
          : { ok: true, model: picked };
      }
      // Keep the existing one forced prewarm on a transient warning.
      ai.prewarm(true, committed).catch(() => {});
      return warning
        ? { ok: true, model: picked, warningKind: 'unverified-and-profile-mirror', warning: 'Model saved but unverified. ' + warning }
        : { ok: true, model: picked, warning: verdict.error || '' };
    } catch {
      return { ok: false, error: 'Could not update the model selection.' };
    }
  });
  // Custom base URL for the active provider (e.g. a self-hosted OpenAI-compatible
  // endpoint). Blank means the provider default.
  ipcMain.handle('dex:ai-baseurl-set', (e, baseUrl) => {
    needChrome(e);
    try {
      ai.save({ baseUrl: String(baseUrl || '') });
      return ai.status();
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  });
  // Provider switch: every provider keeps its own encrypted key and model.
  // No key is copied between providers and nothing is sent anywhere by this
  // call — only the next explicit test/send uses the selected provider.
  ipcMain.handle('dex:ai-provider-set', (e, id) => {
    needChrome(e);
    try {
      const st = ai.setProvider(String(id || ''));
      if (st.hasKey) ai.prewarm(false).catch(() => {});
      return st;
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  });
  ipcMain.handle('dex:ai-routing-set', (e, patch) => {
    needChrome(e);
    try { return ai.setRouting(patch && typeof patch === 'object' ? patch : {}); }
    catch (err) { return { ok: false, error: String(err && err.message || err) }; }
  });
  // Background warm-up: opens the TLS connection and gets the model resident
  // before the user's first real message. Safe to call repeatedly; it is a
  // single 1-token request and is skipped while already warm.
  ipcMain.handle('dex:ai-prewarm', async (e) => {
    needChrome(e);
    return await ai.prewarm(false).catch((err) => ({ ok: false, error: String(err && err.message || err) }));
  });
  // Stay-warm while the browser is in use: regaining window focus (after an
  // idle stretch) and a slow tick both ask the assistant to refresh its
  // connection — one 1-token request, skipped when freshly warmed, offline,
  // unkeyed, or after a failure. Test harnesses never fire it.
  function keepWarmNow() {
    if (process.env.DEX_AI_TEST === '1') return;
    try { ai.keepWarm().catch(() => {}); } catch {}
  }
  try { app.on('browser-window-focus', keepWarmNow); } catch {}
  // Adaptive keep-warm: one self-rearming timeout instead of a fixed 60 s
  // poll. keepWarm() itself still enforces its 3 min TTL + backoff, so the
  // AI stays warm exactly as before; on battery or a suspended window the
  // poll simply slows down and stops burning wakeups.
  let keepWarmTimer = null;
  function scheduleKeepWarm() {
    if (keepWarmTimer) clearTimeout(keepWarmTimer);
    const stretch = (power.plan && power.plan.gpuTier === 'suspended') || power.onBattery ? 3 : 1;
    keepWarmTimer = setTimeout(() => {
      keepWarmTimer = null;
      try { if (BrowserWindow.getFocusedWindow()) keepWarmNow(); } catch {}
      scheduleKeepWarm();
    }, 60000 * stretch);
    if (keepWarmTimer.unref) keepWarmTimer.unref();
  }
  scheduleKeepWarm();
  // ---------- Page reading (Phase 1: scAI exact extract process) ----------
  // The snapshot runs in the active tab via executeJavaScript — the
  // WebContentsView equivalent of scAI's scripting.executeScript injection.
  // Read-only: no DOM mutation, no navigation, key never leaves main.
  ipcMain.handle('dex:ai-page-get', (e) => {
    const { A } = Aof(e);
    return pagePrefs(A);
  });
  ipcMain.handle('dex:ai-page-set', (e, patch) => {
    const { st, A } = Aof(e);
    const cur = pagePrefs(A);
    const p = (patch && typeof patch === 'object') ? patch : {};
    if ('contextChars' in p) {
      // The native select sends only this value. Don't partially apply a
      // request that also changes capabilities, or allow other UI surfaces
      // to turn a transient page-pref write into a durable account change.
      if (!Object.hasOwn(p, 'contextChars') || Reflect.ownKeys(p).length !== 1 ||
          !isAiContextChars(p.contextChars) || st.private || st.preview ||
          !getAccountMeta(st.accountId) || !isTabReadShell(e, st) ||
          !profile.saveAccountAiContextChars(st.accountId, p.contextChars)) {
        return { ...cur, contextCharsSaveFailed: true };
      }
      if (p.contextChars === cur.contextChars) return cur;
      A.aiPage = { ...A.aiPage, contextChars: p.contextChars };
      for (const peer of windows.values()) {
        if (!peer || peer === st || peer.accountId !== st.accountId || peer.private || peer.preview ||
            !peer.win || peer.win.isDestroyed()) continue;
        try {
          const shell = peer.win.webContents;
          if (!shell.isDestroyed() && shell.getURL().split(/[?#]/, 1)[0] === nativeShellUrl) {
            // Invalidation only; no value, account, permission or page data.
            shell.send('dex:ai-page-limit-updated');
          }
        } catch { /* a peer may be closing */ }
      }
      return pagePrefs(A);
    }
    A.aiPage = {
      usePage: p.usePage === undefined ? cur.usePage : Boolean(p.usePage),
      fullPage: p.fullPage === undefined ? cur.fullPage : Boolean(p.fullPage),
      contextChars: cur.contextChars,
      useSelection: p.useSelection === undefined ? cur.useSelection : Boolean(p.useSelection),
    };
    // Page reading and the eye button are one capability. Keep both homes in
    // step whether the change came from Settings or the visible toggle.
    if (p.usePage !== undefined) setAiCap(A, 'vision', Boolean(p.usePage));
    saveAcc(st.accountId);
    if (p.usePage !== undefined) broadcastCaps(st.accountId);
    return A.aiPage;
  });
  // User-owned capability switches behind the lightning/eye buttons and the
  // website/document settings. Main is the only writer; a model can only ask.
  ipcMain.handle('dex:ai-caps-get', (e) => {
    const { A } = Aof(e);
    return aiCaps(A);
  });
  ipcMain.handle('dex:ai-caps-set', (e, patch) => {
    const { st, A } = Aof(e);
    const p = (patch && typeof patch === 'object') ? patch : {};
    for (const cap of AI_CAP_KEYS) {
      if (p[cap] !== undefined) setAiCap(A, cap, Boolean(p[cap]));
    }
    saveAcc(st.accountId);
    broadcastCaps(st.accountId);
    return aiCaps(A);
  });
  ipcMain.handle('dex:ai-cap-decide', (e, { id, allow } = {}) => {
    needChrome(e);
    const waiter = capWaiters.get(String(id || ''));
    if (!waiter) return { ok: false, error: 'That request already ended.' };
    if (allow === true) {
      const A = accData(waiter.accountId);
      setAiCap(A, waiter.cap, true);
      saveAcc(waiter.accountId);
      broadcastCaps(waiter.accountId);
    }
    settleCapAsk(id, allow === true);
    return { ok: true, capability: waiter.cap, enabled: allow === true };
  });
  // Per-site switch for the active tab: off means the assistant refuses to
  // read or act there until the person turns it back on.
  ipcMain.handle('dex:ai-site-get', (e) => {
    const { st, A } = Aof(e);
    const url = activeTabUrl(st);
    const host = siteHost(url);
    const off = siteAiPaused(A, host);
    if (siteTrace && isSiteTraceFixture(url)) recordSiteTrace('get', st, { off });
    return { host, off };
  });
  ipcMain.handle('dex:ai-site-set', (e, patch) => {
    const { st, A } = Aof(e);
    const p = (patch && typeof patch === 'object') ? patch : {};
    const host = siteHost(activeTabUrl(st));
    if (p.host !== host) {
      return { host, off: siteAiPaused(A, host), ok: false, error: 'The active site changed. No site AI settings changed.' };
    }
    return { host, ...saveSiteAiPreference(st, A, host, p.off, { skipOrigin: true }) };
  });
  // Bounded source-Electron test seam. Only the disposable loopback fixture
  // arms recording, and packaged builds cannot enable it. No IPC exposes it.
  const siteTrace = process.env.DEX_E2E_SITE_PEER_TRACE === '1' && !app.isPackaged ? [] : null;
  const siteTraceWindows = siteTrace ? new WeakMap() : null;
  let nextSiteTraceWindow = 0;
  if (siteTrace) globalThis.__dexSitePeerTrace = siteTrace;
  function isSiteTraceFixture(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname) &&
        url.pathname === '/dex-site-peer-fixture';
    } catch { return false; }
  }
  function recordSiteTrace(stage, st, fields) {
    if (!siteTrace || siteTrace.length >= 96 || !st) return;
    if (!siteTraceWindows.has(st)) siteTraceWindows.set(st, ++nextSiteTraceWindow);
    siteTrace.push({ stage, window: siteTraceWindows.get(st), ...fields });
  }
  function saveSiteAiPreference(st, A, host, off, { skipOrigin = false } = {}) {
    const trace = siteTrace && isSiteTraceFixture(activeTabUrl(st));
    const before = siteAiPaused(A, host);
    const result = profile.setAccountAiSitePaused(st.accountId, A, host, off);
    const changed = result.ok && result.off !== before;
    if (trace) recordSiteTrace('write', st, { ok: result.ok, changed, off: result.off });
    if (changed) {
      for (const peer of windows.values()) {
        const excluded = !peer ? 'missing' : (skipOrigin && peer === st) ? 'origin' :
          peer.accountId !== st.accountId ? 'account' : peer.win.isDestroyed() ? 'closed' :
          siteHost(activeTabUrl(peer)) !== host ? 'host' : null;
        if (trace) recordSiteTrace('scope', peer, { excluded });
        if (excluded) continue;
        // Invalidate only; no host, preference value or page data is sent.
        try {
          peer.win.webContents.send('dex:ai-site-updated');
          if (trace) recordSiteTrace('send', peer, { ok: true });
        } catch {
          if (trace) recordSiteTrace('send', peer, { ok: false });
        }
      }
    }
    return result;
  }
  // Reads the active tab with the full scAI process (sweep, snapshot, video
  // transcripts). Shared by the Read-page IPC and the page skill executors.
  async function readActivePage(st, A) {
    const winId = st.id;
    const tabId = st.active;
    const accountId = st.accountId;
    // A tab ID alone survives navigation, sleep and wake. Bind this read
    // to the exact WebContents and top-level document that the person picked.
    const resolve = () => {
      const curSt = windows.get(winId);
      const curT = curSt?.tabs.get(tabId);
      const curWc = curT?.view?.webContents;
      if (curSt !== st || st.accountId !== accountId || st.win.isDestroyed() ||
          !curWc || curWc.isDestroyed()) return null;
      return { curT, curWc };
    };
    const first = resolve();
    if (!first) return { ok: false, error: 'No active tab.' };
    let url = '';
    try { url = first.curWc.getURL() || first.curT.url || ''; } catch { url = first.curT.url || ''; }
    if (siteAiOff(A, url)) {
      let title = '';
      try { title = first.curWc.getTitle() || first.curT.title || ''; } catch { title = first.curT.title || ''; }
      return {
        ok: false,
        error: 'Dexerion AI is off for ' + siteHost(url) + '. Turn it back on in Assistant settings.',
        url, title,
      };
    }
    if (aiPage.isUnreadable(url)) {
      let title = '';
      try { title = first.curWc.getTitle() || first.curT.title || ''; } catch { title = first.curT.title || ''; }
      return {
        ok: false,
        error: 'Dexerion Assistant can\'t read this page (' + (url || 'unknown') + '). Browser-internal and local-file pages are off limits.',
        url, title,
      };
    }
    const epoch = tabReadDocumentEpoch.get(first.curWc) || 0;
    const changed = 'The page changed before Dexi could read it. Try again on the page you want.';
    function guard() {
      const current = resolve();
      if (!current) throw new Error('The tab was closed.');
      if (current.curT !== first.curT || current.curWc !== first.curWc ||
          (tabReadDocumentEpoch.get(current.curWc) || 0) !== epoch || current.curWc.getURL() !== url) {
        throw new Error(changed);
      }
      if (siteAiOff(A, url)) throw new Error('Dexerion AI was turned off for this site.');
      return current;
    }
    const safeExec = async (js, ms, what) => {
      const { curWc } = guard();
      let timer = null;
      const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(what || 'timed out')), ms); });
      try {
        const result = await Promise.race([curWc.executeJavaScript(js), timeout]);
        guard();
        return result;
      } catch (error) {
        guard(); // prefer an explicit close/navigation error from this read
        throw error;
      } finally { clearTimeout(timer); }
    };
    try {
      // YouTube: the caption list is the real page text and needs one click to
      // open. Try it first; a video without captions falls through to the
      // normal read (title, description and any structured data still help).
      if (aiPage.isYouTubeWatch(url)) {
        let transcript = null;
        try { transcript = await safeExec(aiPage.youtubeTranscriptScript(), 15000, 'transcript timed out'); } catch { transcript = null; }
        if (transcript && transcript.ok && Array.isArray(transcript.segments) && transcript.segments.length) {
          const text = transcript.segments.join('\n').slice(0, 200000);
          const data = {
            ok: true,
            url,
            title: transcript.title || '',
            description: '',
            outline: '',
            selection: '',
            text: '[Video transcript]\n' + text,
            fullText: text,
          };
          const context = aiPage.buildPageContext(data, pagePrefs(A));
          return { ok: true, url, title: data.title, context, selection: '' };
        }
      }
      // Whole page, not just the viewport: sweep top-to-bottom first so
      // lazy/below-fold content renders into the DOM, then extract with the
      // exact scAI process. The sweep restores the user's scroll position
      // and is best effort — it never blocks the read.
      try {
        await safeExec('(' + aiPage.pageSweep.toString() + ')()', 8000, 'sweep timed out');
      } catch {}
      const data = await safeExec(aiPage.snapshotScript(), 20000, 'timed out');
      const current = guard();
      if (!data || !data.ok) throw new Error('The page returned no readable content.');
      if (data.url !== url) throw new Error(changed);
      const context = aiPage.buildPageContext(data, pagePrefs(A));
      let title = data.title || '';
      if (!title) {
        try { title = current.curWc.getTitle() || current.curT.title || ''; } catch { title = current.curT.title || ''; }
      }
      return { ok: true, url, title, context, selection: data.selection || '' };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      if (msg === changed || /tab was closed|turned off for this site/i.test(msg)) return { ok: false, error: msg, url };
      return { ok: false, error: 'Could not read the page: ' + msg, url };
    }
  }
  ipcMain.handle('dex:ai-read-page', async (e) => {
    const { st, A } = Aof(e);
    return readActivePage(st, A);
  });
  // Read-button/typed inspection is local. Only the chat skill forwards
  // excerpts to the configured provider, after a separate disclosure card.
  ipcMain.handle('dex:ai-inspect-tabs', async (e, { reqId } = {}) => {
    const { st, A } = Aof(e);
    if (!isTabReadShell(e, st)) throw new Error('denied');
    const id = String(reqId || Date.now());
    if (st.agentRunId || st.aiRequestId || st.tabInspection) {
      return { ok: false, reqId: id, error: 'Dexerion AI is running a task in this window. Try again when it finishes.' };
    }
    st.tabInspection = id;
    try {
      const report = await inspectConsentTabs(st, A, {
        id,
        live: () => st.tabInspection === id,
        onProgress: (p) => {
          try { st.win.webContents.send('dex:ai-inspect-progress', { reqId: id, ...p }); } catch {}
        },
      });
      if (!report.ok) return { ok: false, reqId: id, error: report.error };
      const text = research.inspectionReportText(report, { perTabText: 240 });
      return { ok: true, reqId: id, report, text, counts: report.counts };
    } finally {
      if (st.tabInspection === id) st.tabInspection = null;
    }
  });
  // Confirms the key with a real 1-token completion, so a dead key or a retired
  // model is caught at connect time rather than mid-chat.
  ipcMain.handle('dex:ai-test', async (e) => {
    needChrome(e);
    try {
      const r = await ai.test();
      // A successful 1-token completion already left the model resident.
      ai.prewarm(false).catch(() => {});
      return { ok: true, ...r };
    } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
  });
  // Streamed deltas arrive per token; coalescing them into ~30ms IPC batches
  // keeps the payload shape ({ reqId, delta, full }) identical for every
  // consumer while cutting message count — and the repeated serialisation of
  // the cumulative `full` string — by an order of magnitude on long replies.
  function makeChunkBatcher(send, reqId) {
    let delta = '', full = '', timer = null;
    const flush = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (!delta) return;
      const payload = { reqId, delta, full };
      delta = '';
      try { send(payload); } catch {}
    };
    return {
      push(d, f) {
        delta += String(d || '');
        if (f != null) full = String(f);
        if (!timer) timer = setTimeout(flush, 30);
      },
      flush,
    };
  }
  // ---------- skill loop wiring (Phase 1 rework) ----------------------------
  // One consent queue per app; the loop asks through it and the conversation
  // answers via dex:ai-skill-decide. Every outcome lands in the audit ring,
  // and the executors below turn a decided skill into a real browser action.
  // Capabilities are the user-owned switches behind the lightning and eye
  // buttons. A model may ask for one; it can never switch one on by itself.
  const AI_CAP_KEYS = ['agent', 'vision', 'websites', 'documents'];
  const SKILL_CAPABILITIES = {
    // `agent` stays a normal tier-2 action so its per-run consent and audit
    // record are unchanged. `enable_agent` is the one-card request for the
    // persistent lightning switch.
    enable_agent: 'agent',
    use_vision: 'vision',
    open_website: 'websites',
    edit_document: 'documents',
  };
  const AI_CAP_LABELS = {
    agent: 'Agent mode',
    vision: 'Vision',
    websites: 'Website access',
    documents: 'Document editing',
  };
  function aiCaps(A) {
    const p = (A && A.aiCaps && typeof A.aiCaps === 'object') ? A.aiCaps : {};
    return {
      // Existing profiles enabled these through the older aiAgent/aiPage
      // switches. Treat those as already granted so an upgrade never silently
      // turns a working feature off.
      agent: p.agent === undefined
        ? Boolean(A && A.aiAgent && A.aiAgent.agent === true)
        : p.agent === true,
      vision: p.vision === undefined
        ? Boolean(A && A.aiPage && A.aiPage.usePage === true)
        : p.vision === true,
      websites: p.websites === true,
      documents: p.documents === true,
    };
  }
  function setAiCap(A, cap, on) {
    if (!AI_CAP_KEYS.includes(cap) || !A) return false;
    if (!A.aiCaps || typeof A.aiCaps !== 'object') A.aiCaps = {};
    A.aiCaps[cap] = Boolean(on);
    // The older homes stay in step: settings, page reading and agent runs all
    // still read them, so the lightning/eye buttons must never disagree.
    if (cap === 'agent') {
      if (!A.aiAgent || typeof A.aiAgent !== 'object') A.aiAgent = {};
      A.aiAgent.agent = Boolean(on);
    }
    if (cap === 'vision') {
      if (!A.aiPage || typeof A.aiPage !== 'object') A.aiPage = {};
      A.aiPage.usePage = Boolean(on);
    }
    return true;
  }
  const approvals = createApprovals({ timeoutMs: SKILL_ASK_TIMEOUT_MS });
  const capWaiters = new Map(); // ask id -> { accountId, winId, cap, resolve, timer }

  function settleCapAsk(id, ok) {
    const waiter = capWaiters.get(String(id || ''));
    if (!waiter) return false;
    capWaiters.delete(String(id || ''));
    if (waiter.timer) clearTimeout(waiter.timer);
    waiter.resolve(Boolean(ok));
    return true;
  }
  function clearCapAsks(winId) {
    for (const [id, waiter] of [...capWaiters]) {
      if (waiter.winId !== winId) continue;
      capWaiters.delete(id);
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.resolve(false);
    }
  }
  function broadcastCaps(accountId) {
    const caps = aiCaps(accData(accountId));
    for (const st of windows.values()) {
      if (!st || st.accountId !== accountId || st.win.isDestroyed()) continue;
      try { st.win.webContents.send('dex:ai-caps-updated', caps); } catch {}
    }
  }
  // A capability request is always a question, never a silent grant. The card
  // uses the same consent box as skills; "Turn on" persists the switch for this
  // account until the person turns it off again. No "always" tier exists here.
  function askCapability(st, A, cap, reqId, what, why) {
    if (!AI_CAP_KEYS.includes(cap) || !st || st.win.isDestroyed()) return Promise.resolve(false);
    if (aiCaps(A)[cap]) return Promise.resolve(true);
    const id = 'cap-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
    const label = AI_CAP_LABELS[cap] || cap;
    try {
      st.win.webContents.send('dex:ai-skill', {
        reqId: String(reqId || st.aiRequestId || ''),
        type: 'capability-ask',
        id,
        capability: cap,
        label,
        what: what || ('Turn on ' + label + '?'),
        why: why || ('Dexerion AI asked to use ' + label + '. It stays on until you turn it off.'),
      });
    } catch { return Promise.resolve(false); }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        capWaiters.delete(id);
        resolve(false);
        try {
          st.win.webContents.send('dex:ai-skill', {
            reqId: String(reqId || st.aiRequestId || ''), type: 'capability-expired', id,
          });
        } catch {}
      }, SKILL_ASK_TIMEOUT_MS);
      capWaiters.set(id, { winId: st.id, accountId: st.accountId, cap, resolve, timer });
    });
  }
  const skillWaiters = new Map(); // request id -> { resolve, timer }

  function settleSkillAsk(id, decision) {
    const waiter = skillWaiters.get(id);
    if (!waiter) return;
    skillWaiters.delete(id);
    if (waiter.timer) clearTimeout(waiter.timer);
    waiter.resolve(decision || { allow: false, scope: 'deny' });
  }

  // Denies and settles the pending cards for one window (stop or a new send),
  // so no loop ever waits on a card the person can no longer see.
  function clearSkillAsks(winId) {
    clearCapAsks(winId);
    for (const entry of approvals.list()) {
      if (entry.winId !== winId) continue;
      const decided = approvals.decide(entry.id, false, 'deny');
      if (decided) settleSkillAsk(entry.id, decided);
    }
  }

  async function askSkill(st, entry, card = {}) {
    const A = accData(st.accountId);
    const cap = SKILL_CAPABILITIES[entry.skill];
    if (cap && !aiCaps(A)[cap]) {
      // Turning the switch on IS the consent for this one call. The person
      // gets one card, not "turn it on" followed by "run it again".
      const ok = await askCapability(
        st, A, cap, st.aiRequestId,
        'Turn on ' + AI_CAP_LABELS[cap] + '?',
        'Dexerion AI asked to use ' + AI_CAP_LABELS[cap] + ' for this task. It stays on until you turn it off.'
      );
      return ok
        ? { allow: true, scope: 'once', capabilityGranted: cap }
        : { allow: false, scope: 'deny' };
    }
    const reqId = card.reqId || st.aiRequestId;
    const req = approvals.request({
      winId: st.id,
      chatId: st.aiRequestChatId || '',
      skill: entry.skill,
      args: entry.args,
      why: entry.why,
      tier: entry.tier,
      auto: !card.once,
    });
    if (req.auto) return { allow: true, scope: 'always' };
    const skill = skills.skillOf(entry.skill);
    try {
      st.win.webContents.send('dex:ai-skill', {
        reqId,
        type: 'skill-ask',
        id: req.id,
        skill: entry.skill,
        label: skill ? skill.name : entry.skill,
        desc: skill ? skill.description : '',
        args: entry.args,
        why: entry.why,
        tier: entry.tier,
        ...card.copy,
      });
    } catch {
      approvals.decide(req.id, false, 'deny');
      return { allow: false, scope: 'deny' };
    }
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        const decided = approvals.decide(req.id, false, 'timeout');
        if (!decided) return;
        settleSkillAsk(req.id, decided);
        try { st.win.webContents.send('dex:ai-skill', { reqId, type: 'skill-ask-expired', id: req.id }); } catch {}
      }, SKILL_ASK_TIMEOUT_MS);
      skillWaiters.set(req.id, { resolve, timer });
    });
  }

  // Executors: what a skill actually does. Implemented skills return
  // { ok, result, summary }; the rest answer honestly so the model can
  // continue without them instead of a silent failure.
  function pageTextOf(context) {
    if (!context || typeof context.text !== 'string' || !context.text) return '';
    return 'Source: ' + (context.label || 'the current page') + '\n\n' + context.text;
  }

  // A minimal standalone document for main-side exports (the report view's
  // own export keeps the rich renderer HTML; this covers the skill path).
  function reportHtmlFor(artifact, markdown) {
    const esc = (value) => String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return '<!doctype html><html><head><meta charset="utf-8"><title>' + esc(artifact.title)
      + '</title></head><body><pre style="white-space:pre-wrap;font:14px/1.6 system-ui,sans-serif">'
      + esc(markdown) + '</pre></body></html>';
  }



  // WebContentsView has no capture surface of its own: the debugger protocol is
  // the same path the self-test pageShot helper uses. Shared by the vision
  // skill and the agent's screenshot tool so both honour the same eye switch.
  async function captureTabImage(wc) {
    if (!wc || wc.isDestroyed()) return '';
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
      try {
        const res = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png' });
        return res && res.data ? 'data:image/png;base64,' + res.data : '';
      } finally {
        try { wc.debugger.detach(); } catch {}
      }
    } catch { return ''; }
  }

  async function runSkill(st, A, skill, args, tabRead, closePlan) {
    const params = args || {};
    switch (skill) {
      case 'read_page':
      case 'summarise_page': {
        const page = await readActivePage(st, A);
        if (!page.ok) return { ok: false, error: page.error };
        const text = pageTextOf(page.context);
        if (!text) return { ok: false, error: 'The page had no readable text.' };
        const focus = skill === 'summarise_page' && params.focus ? 'Focus: ' + params.focus + '\n\n' : '';
        return { ok: true, result: focus + text, summary: 'Read "' + (page.title || page.url || 'the page') + '"' };
      }
      case 'read_selection': {
        const page = await readActivePage(st, A);
        if (!page.ok) return { ok: false, error: page.error };
        const selection = String(page.selection || '').trim();
        if (!selection) return { ok: false, error: 'Nothing is selected on the page.' };
        return { ok: true, result: selection, summary: 'Read the selection' };
      }
      case 'search_web': {
        const query = String(params.query || '').trim();
        if (!query) return { ok: false, error: 'A search query is required.' };
        // The one search pipeline: plan -> structured retrieval -> denylist ->
        // reads. The skill gets the numbered material; the model writes the
        // answer with citations to pages that were actually read.
        const gathered = await searchRef().gather({
          reqId: 'skill:' + String(st.aiRequestId || Date.now()),
          winId: st.id,
          query,
          mode: params.mode === 'quick' ? 'quick' : 'deep',
          history: [],
        });
        if (!gathered.ok) return { ok: false, error: gathered.error || 'The search could not run.' };
        if (gathered.cancelled) return { ok: false, error: 'The search was stopped.' };
        if (!gathered.sources || !gathered.sources.length) return { ok: false, error: 'No pages could be read for that search — the evidence is thin.' };
        const unread = Array.isArray(gathered.unread) ? gathered.unread.length : 0;
        return {
          ok: true,
          result: aiSearchSynth.sourcesText(gathered.sources)
            + (unread ? '\n\n(' + unread + ' more page' + (unread === 1 ? '' : 's') + ' could not be read.)' : ''),
          summary: 'Read ' + gathered.sources.length + ' source' + (gathered.sources.length === 1 ? '' : 's'),
        };
      }
      case 'remember': {
        if (!Array.isArray(A.memory)) A.memory = [];
        const { list, added, reason } = ai.addMemory(A.memory, params.fact);
        A.memory = list;
        saveAcc(st.accountId);
        memBump(st.accountId);
        broadcastMemory(st.accountId, A.memory);
        if (!added) {
          return { ok: false, error: reason === 'duplicate' ? 'That fact is already remembered.' : 'Memory is full — forget something first.' };
        }
        return { ok: true, result: 'Saved to memory: ' + params.fact, summary: 'Remembered a fact' };
      }
      case 'forget': {
        if (!Array.isArray(A.memory)) A.memory = [];
        const { list, removed } = ai.removeMemory(A.memory, params.query);
        A.memory = list;
        saveAcc(st.accountId);
        memBump(st.accountId);
        broadcastMemory(st.accountId, A.memory);
        if (!removed.length) return { ok: false, error: 'Nothing in memory matches "' + params.query + '".' };
        return { ok: true, result: 'Forgot ' + removed.length + (removed.length === 1 ? ' memory' : ' memories') + '.', summary: 'Forgot a memory' };
      }
      case 'read_tabs': {
        if (!tabRead) return { ok: false, error: 'The tab read is no longer active.' };
        const report = await inspectConsentTabs(st, A, { ...tabRead, includeText: true });
        if (!report.ok) return report;
        const evidence = consentTabs.providerEvidence(report);
        if (!evidence.count) return { ok: false, error: evidence.skipped.trim() || 'No matching open tabs could be read.' };
        return { ok: true, result: evidence.text,
          summary: 'Read ' + evidence.count + ' of ' + report.counts.discovered + ' tab(s)' };
      }
      case 'read_video': {
        const target = String(params.url || '').trim() || activeTabUrl(st);
        if (!aiPage.isYouTubeWatch(target)) return { ok: false, error: 'That is not a YouTube video page.' };
        // The active tab goes through the shared reader, which already prefers
        // the transcript; anything else opens a quiet background tab.
        if (target === activeTabUrl(st)) {
          const page = await readActivePage(st, A);
          if (!page.ok) return { ok: false, error: page.error };
          const text = pageTextOf(page.context);
          if (!/\[Video transcript\]/.test(text)) return { ok: false, error: 'No transcript is available for this video.' };
          return { ok: true, result: text.slice(0, 24000), summary: 'Read the video transcript' };
        }
        if (siteAiOff(A, target)) return { ok: false, error: 'Dexerion AI is off for ' + siteHost(target) + '.' };
        let tabId = null;
        try {
          tabId = newTab(st.id, target, true);
          const wc = workTabContents(st.id, tabId);
          if (!wc) return { ok: false, error: 'The video tab closed.' };
          await waitForTabLoad(wc, 15000);
          const transcript = await execInTab(wc, aiPage.youtubeTranscriptScript(), 15000);
          if (!transcript || !transcript.ok || !Array.isArray(transcript.segments) || !transcript.segments.length) {
            return { ok: false, error: 'No transcript is available for this video.' };
          }
          return { ok: true, result: '[Video transcript]\n' + transcript.segments.join('\n').slice(0, 24000), summary: 'Read the video transcript' };
        } finally {
          if (tabId) { try { closeTab(st.id, tabId); } catch {} }
        }
      }
      case 'read_history': {
        const query = String(params.query || '').trim().toLowerCase();
        if (!query) return { ok: false, error: 'A search query is required.' };
        const afterMs = params.after ? (Date.parse(String(params.after)) || 0) : 0;
        const beforeMs = params.before ? (Date.parse(String(params.before)) || Infinity) : Infinity;
        const list = Array.isArray(A.history) ? A.history : [];
        const hits = [];
        for (const h of list) {
          if (!h || !h.url) continue;
          const at = Number(h.at) || 0;
          if (at && (at < afterMs || at > beforeMs)) continue;
          if (!((String(h.title || '') + ' ' + h.url).toLowerCase().includes(query))) continue;
          hits.push(h);
          if (hits.length >= 10) break;
        }
        if (!hits.length) return { ok: false, error: 'Nothing in the history matches "' + params.query + '".' };
        const lines = hits.map((h) => '- ' + (h.title || h.url) + ' — ' + h.url + (h.at ? ' (' + new Date(h.at).toISOString().slice(0, 10) + ')' : ''));
        return { ok: true, result: 'History matches:\n' + lines.join('\n'), summary: 'Found ' + hits.length + ' history match' + (hits.length === 1 ? '' : 'es') };
      }
      case 'read_pdf': {
        // PDF reading: the active tab or an attached file. PDF.js is vendored
        // (assets/pdf/pdf.min.mjs + worker). Text extraction runs in the tab
        // renderer so the main process never touches the file bytes directly.
        const target = String(params.url || '').trim() || activeTabUrl(st);
        if (!target) return { ok: false, error: 'No PDF URL or file is available.' };
        if (!/^https?:\/\//i.test(target) && !/^file:\/\//i.test(target)) return { ok: false, error: 'Only http(s) and file:// PDFs can be read.' };
        if (siteAiOff(A, target)) return { ok: false, error: 'Dexerion AI is off for ' + siteHost(target) + '.' };
        const tabId = newTab(st.id, target, true);
        const wc = workTabContents(st.id, tabId);
        if (!wc) return { ok: false, error: 'The PDF tab closed.' };
        try {
          await waitForTabLoad(wc, 20000);
          const pagesParam = params.pages && String(params.pages).trim() ? String(params.pages) : '';
          const text = await execInTab(wc, aiPage.pdfExtractScript(pagesParam), 30000);
          if (!text || !text.ok) return { ok: false, error: text && text.error ? text.error : 'The PDF had no readable text.' };
          return { ok: true, result: '[PDF]\n' + String(text.text || '').slice(0, 24000), summary: 'Read the PDF' };
        } finally {
          try { closeTab(st.id, tabId); } catch {}
        }
      }
      case 'read_chats': {
        const query = String(params.query || '').trim().toLowerCase();
        if (!query) return { ok: false, error: 'A search query is required.' };
        const afterMs = params.after ? (Date.parse(String(params.after)) || 0) : 0;
        const hits = [];
        for (const chat of chatStore(st, A).list) {
          const updated = Number(chat.updatedAt || chat.createdAt) || 0;
          if (updated && updated < afterMs) continue;
          let snippet = '';
          if (String(chat.title || '').toLowerCase().includes(query)) snippet = 'title match';
          if (!snippet) {
            for (const m of chat.messages || []) {
              if (m && String(m.text || '').toLowerCase().includes(query)) { snippet = String(m.text).slice(0, 300); break; }
            }
          }
          if (!snippet) continue;
          hits.push('- "' + String(chat.title || 'Untitled') + '"' + (updated ? ' (' + new Date(updated).toISOString().slice(0, 10) + ')' : '') + (snippet !== 'title match' ? ': ' + snippet : ''));
          if (hits.length >= 5) break;
        }
        if (!hits.length) return { ok: false, error: 'No past chat matches "' + params.query + '".' };
        return { ok: true, result: 'Past chats:\n' + hits.join('\n'), summary: 'Found ' + hits.length + ' chat' + (hits.length === 1 ? '' : 's') };
      }
      case 'read_files': {
        const query = String(params.query || '').trim().toLowerCase();
        const out = [];
        for (const chat of chatStore(st, A).list) {
          for (const message of chat.messages || []) {
            const art = message && message.artifact;
            if (!art || art.kind !== 'report') continue;
            const title = String(art.title || 'Report');
            if (query && !title.toLowerCase().includes(query)) continue;
            out.push({ title, updatedAt: Number(chat.updatedAt || chat.createdAt) || 0 });
          }
        }
        out.sort((a, b) => b.updatedAt - a.updatedAt);
        const top = out.slice(0, 10);
        if (!top.length) {
          return { ok: false, error: query ? 'No report matches "' + params.query + '".' : 'No reports have been made yet.' };
        }
        const lines = top.map((r) => '- ' + r.title + (r.updatedAt ? ' (' + new Date(r.updatedAt).toISOString().slice(0, 10) + ')' : ''));
        return { ok: true, result: 'Reports (open one from the Files page):\n' + lines.join('\n'), summary: 'Found ' + top.length + ' report' + (top.length === 1 ? '' : 's') };
      }
      case 'open_settings': {
        newTab(st.id, 'dexerion://settings', false);
        return { ok: true, result: 'Opened Assistant settings in a new tab.', summary: 'Opened settings' };
      }
      case 'open_files': {
        newTab(st.id, 'dexerion://files', false);
        return { ok: true, result: 'Opened the Files page in a new tab.', summary: 'Opened Files' };
      }
      case 'set_site_off': {
        const host = siteHost(activeTabUrl(st));
        if (!host) return { ok: false, error: 'No active site to switch.' };
        const change = saveSiteAiPreference(st, A, host, params.off);
        if (!change.ok) return { ok: false, error: change.error };
        const state = change.off ? 'off' : 'back on';
        return { ok: true, result: 'Dexerion AI is now ' + state + ' for ' + host + '.', summary: 'Turned AI ' + state + ' for ' + host };
      }
      case 'show_usage': {
        const prefs = aiUiPrefs(A);
        const next = typeof params.on === 'boolean' ? params.on : !prefs.showUsage;
        A.aiUi = Object.assign({}, A.aiUi || {}, { showUsage: next, aiLayout: prefs.aiLayout, width: prefs.width, saveChats: prefs.saveChats });
        saveAcc(st.accountId);
        return { ok: true, result: 'Token usage under replies is now ' + (next ? 'on' : 'off') + '.', summary: (next ? 'Turned usage on' : 'Turned usage off') };
      }
      case 'set_conversation_saving': {
        const prefs = aiUiPrefs(A);
        const next = Boolean(params.save);
        A.aiUi = Object.assign({}, A.aiUi || {}, { showUsage: prefs.showUsage, aiLayout: prefs.aiLayout, width: prefs.width, saveChats: next });
        saveAcc(st.accountId);
        return { ok: true, result: 'Saving conversations on this device is now ' + (next ? 'on' : 'off') + '.', summary: (next ? 'Turned saving on' : 'Turned saving off') };
      }
      case 'show_skill_log': {
        const rows = approvals.log().slice(-20);
        if (!rows.length) return { ok: true, result: 'No skills have run yet.', summary: 'The skill log is empty' };
        const lines = rows.map((r) => '- ' + new Date(r.at).toISOString().slice(0, 16).replace('T', ' ')
          + ' · ' + (r.skill || 'invalid request') + ' · ' + r.decision + ' · ' + (r.ok ? 'ok' : 'failed')
          + (r.ms ? ' · ' + r.ms + 'ms' : ''));
        return { ok: true, result: 'Recent skill runs (newest last):\n' + lines.join('\n'), summary: 'Showed ' + rows.length + ' recent skill runs' };
      }
      case 'new_chat': {
        const store = chatStore(st, A);
        const chat = newChat('New chat');
        store.list.unshift(chat);
        store.persist();
        store.notify();
        st.aiPending = { kind: 'chat', chatId: chat.id, at: Date.now() };
        st.aiOpen = true;
        layout(st.id);
        try { st.win.webContents.send('dex:ai-open'); } catch {}
        return { ok: true, result: 'Started a new conversation.', summary: 'Started a new chat' };
      }
      case 'rename_chat': {
        const title = String(params.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
        if (!title) return { ok: false, error: 'A title is required.' };
        const store = chatStore(st, A);
        const chat = store.find(st.aiRequestChatId);
        if (!chat) return { ok: false, error: 'No conversation is open.' };
        chat.title = title;
        chat.titleEdited = true;
        chat.updatedAt = Date.now();
        store.persist();
        store.notify();
        return { ok: true, result: 'Renamed this chat to "' + title + '".', summary: 'Renamed the chat' };
      }
      case 'delete_chat': {
        const store = chatStore(st, A);
        const chat = store.find(st.aiRequestChatId);
        if (!chat) return { ok: false, error: 'No conversation is open.' };
        const index = store.list.indexOf(chat);
        if (index >= 0) store.list.splice(index, 1);
        store.persist();
        store.notify();
        return { ok: true, result: 'Deleted the conversation.', summary: 'Deleted the chat' };
      }
      case 'group_tabs': {
        // Group by site: two or more open tabs from one host become one named
        // group (colour cycles through the strip palette). The instructions
        // argument names the groups when given, otherwise each group takes the
        // site's own name.
        const named = String(params.instructions || '').replace(/\s+/g, ' ').trim().slice(0, 60);
        const byHost = new Map();
        for (const id of st.order) {
          const t = st.tabs.get(id);
          if (!t) continue;
          const url = String(t.url || '');
          if (!/^https?:/i.test(url)) continue;
          const host = hostOf(url);
          if (!host) continue;
          if (!byHost.has(host)) byHost.set(host, []);
          byHost.get(host).push(id);
        }
        const hosts = [...byHost.entries()].filter(([, ids]) => ids.length >= 2);
        if (!hosts.length) return { ok: false, error: 'No two open tabs share a site, so there is nothing to group.' };
        let made = 0;
        for (const [host, ids] of hosts.slice(0, 5)) {
          const gid = newGroupId(st);
          st.groups.set(gid, { id: gid, name: named || host, color: GROUP_COLORS[st.groups.size % GROUP_COLORS.length] });
          for (const id of ids) {
            const t = st.tabs.get(id);
            if (t) { t.groupId = gid; settleInGroup(st, id, gid); }
          }
          made += 1;
        }
        sweepGroups(st);
        pushState(st.id);
        persistSoon();
        return { ok: true, result: 'Grouped ' + made + ' site' + (made === 1 ? '' : 's') + ' into tab groups.', summary: 'Grouped tabs by site' };
      }
      case 'close_tabs':
        if (!closePlan) return {ok:false,error:'No tab closure was approved.'};
        return closePlan();
      case 'rewrite': {
        // Style is fixed by the request; the material is the passed text or
        // the person's live selection. The model rewrites it in its reply.
        const style = String(params.style || '').trim().toLowerCase();
        if (!['proofread', 'shorter', 'friendlier', 'formal'].includes(style)) {
          return { ok: false, error: 'A style is required (proofread, shorter, friendlier or formal).' };
        }
        let text = String(params.text || '').trim();
        if (!text) {
          const page = await readActivePage(st, A);
          if (page.ok) {
            text = String(page.selection || '').trim();
            if (!text && page.context && page.context.kind === 'selection') text = String(page.context.text || '').trim();
          }
        }
        if (!text) return { ok: false, error: 'Nothing to rewrite — select some text on the page or pass it along.' };
        return {
          ok: true,
          result: 'Rewrite the following text (' + style + '). Output only the rewritten text, ready to paste:\n\n' + text.slice(0, 8000),
          summary: 'Prepared a ' + style + ' rewrite',
        };
      }
      case 'make_report': {
        // The executor does not fabricate content: it arms the request. The
        // model then writes the report in its next reply as one dex-artifact
        // block (the block format rides in its instructions every turn), and
        // the existing artifact pipeline validates, renders and stores it.
        // Unknown or missing preset resolves to the standard preset — the
        // request must never fail over a loosely named style.
        const preset = reportPresets.findPreset(params.preset);
        const shape = String(params.shape || '').trim() || (preset ? preset.shape : '');
        const theme = String(params.theme || '').trim().toLowerCase() || (preset ? preset.theme : 'clean');
        const lines = [
          'Write the report now as a single dex-artifact block (the block JSON format is in your instructions).',
          'Do not ask the person to choose a kind, format or style and do not ask for confirmation — produce the report immediately from this conversation and the skill results above. They can restyle or revise it afterwards in the report view.',
          'Do not propose make_report again for this request. Writing the dex-artifact block now is the single report build; finish it in this one run.',
          'Theme: ' + theme + '.',
          'Content comes from this conversation and any skill results only; references must be pages that were actually read.',
          'Quality rules: open with a one-paragraph summary or callout that states the key answer; then use at least two numbered sections with one idea each; include a table, stat or timeline where data supports it; finish with references only from pages you actually read. Use a mix of block types (headings, paragraphs, stats, callouts, tables, charts, quotes) so the report is visually rich — never just paragraphs of text.',
        ];
        if (shape) lines.push('Document shape: ' + shape);
        // The dedicated dex:ai-report-generate path already carries the
        // versioned rules in its system prompt. The normal chat skill path
        // used to arm a report without them, so its reports silently missed
        // the current quality tiers. Mirror make_site's pattern here; the
        // cap only guards the prompt budget (the current spec is ~11k chars).
        const reportVersion = reportVersions.activeVersion();
        const versionRules = reportVersions.promptRulesThrough(reportVersion).join('\n').slice(0, 16000);
        if (versionRules) {
          lines.push('VERSIONED REPORT QUALITY RULES (V' + reportVersion + ', including all earlier tiers):');
          lines.push(versionRules);
        }
        lines.push('Keep the requested scope, length and item count. If the brief limits the report to the prompt, use only that prompt as source material. Omit unsupported counts, metrics and evidence blocks, even when a template suggests them. For source-free or fictional briefs, omit references and numbered citation markers. Use the requested checklist or summary without adding sections to fill a template.');
        lines.push('If the brief asks for checks to perform, use unchecked checklist items. Do not imply anything was tested, passed, verified, or guaranteed without evidence of that result. When no observations were supplied, omit the results column and completion claims.');
        return { ok: true, result: lines.join('\n'), summary: 'Armed the report request' + (preset ? ' (' + preset.name + ')' : '') };
      }
      case 'make_site': {
        // Build a website from this conversation. The model writes the site as
        // a single dex-artifact block with kind 'site': ONE self-contained
        // index.html (all CSS/JS inline, no external requests) in the files
        // array, and the existing artifact pipeline validates, registers and
        // serves it over dexsite:// so it opens in a preview panel.
        const lines = [
          'Build the website now as a single dex-artifact block (the block JSON format is in your instructions).',
          'kind must be "site".',
          'The artifact needs a "files" array with exactly ONE entry: { path: "index.html", content: "..." } - the whole website lives in that one file.',
          'index.html must be a complete document: a real <!DOCTYPE html>, <html lang="en">, <head> with <meta charset="utf-8">, <meta name="viewport" content="width=device-width, initial-scale=1">, <title> and <meta name="description">, then <body>.',
          'SELF-CONTAINED means: every style rule lives in one <style> block in the head; every behaviour is inline JavaScript in <script> tags (no src, no imports, no modules); icons and images are inline SVG or CSS shapes/gradients; NO external requests of any kind - no CDN links, no linked fonts (use a system font stack), no remote images, no network fetch. The file must work offline, opened straight from disk.',
          'Only add a second file to the files array when the person explicitly asks for separate pages; index.html always stays the entry, internal links use relative hrefs, and every extra page follows the same self-contained rule.',
          'Do not ask the person to pick a kind, format or style - produce the site immediately from this conversation and any skill results above. They can restyle, edit the source, or change device width afterwards in the preview panel.',
          'DESIGN QUALITY - aim as high as a top-tier agency one-pager; the result is judged at first paint:',
          '- Design a real system, not defaults: CSS custom properties for colour, a type scale, a consistent 4/8px spacing rhythm, radius and shadows; one restrained accent colour over a deliberate neutral palette.',
          '- Use modern CSS confidently: flexbox and grid for layout, clamp() for fluid type, media queries so it genuinely works from a 390px phone to a wide desktop, prefers-color-scheme support when it suits the brief, purposeful transitions and subtle animation (hover, focus, entrance), layered shadows and gradients with restraint.',
          '- Typography carries the design: strong hierarchy, generous line-height, tuned letter-spacing on headings, real pull-quotes or stat treatments where they help.',
          '- Write real, complete content drawn from this conversation - never lorem ipsum, never TODO stubs, never empty sections; a real hero, real headings, real examples, a working nav and a considered footer.',
          '- Wire the JavaScript to real behaviour: working navigation, forms with validation and inline feedback, tabs/accordions/counters/toggles that actually change state on screen - interactive, not decorative.',
          '- Accessibility is part of quality: semantic landmarks, alt text, labelled controls, visible focus states and contrast of at least 4.5:1.',
          'FULL INTERACTIVITY IS MANDATORY: the result must behave like a real small app, not a mockup. Wire at least three genuine behaviours (working navigation, form validation with inline feedback, tabs/accordion/modal, filter/sort, counter, theme toggle, copy-to-clipboard, etc.). Every visible control must do something real and visibly change state or content: no dead buttons, no placeholder href="#" links, no clickable-looking decoration.',
          'Verify your own JavaScript before emitting the block: every id/class used by a listener exists in the markup, handlers are attached after the elements exist, and no script depends on a network request or an external file.',
          // Versioned improvement layers V3..V20: 4 concrete requirements each.
          ...siteVersions.rulesThrough(siteVersions.activeVersion()),
        ];
        if (params.title) lines.push('Site title: ' + String(params.title));
        if (params.description) lines.push('Site description: ' + String(params.description));
        if (params.pages) lines.push('Pages to build: ' + String(params.pages));
        return { ok: true, result: lines.join('\n'), summary: 'Armed the website request' };
      }
      case 'enable_agent': {
        if (!aiCaps(A).agent) {
          return { ok: false, error: 'Agent mode is still off. Use the lightning button if you want it on.' };
        }
        return {
          ok: true,
          result: 'Agent mode is on. The next request will run as an agent task and act on the current page; say "stop acting" to switch it off.',
          summary: 'Agent mode turned on',
        };
      }
      case 'use_vision': {
        const t = st.tabs.get(st.active);
        const wc = t && t.view && t.view.webContents;
        let pageUrl = '';
        try { pageUrl = (wc && !wc.isDestroyed() && wc.getURL()) || (t && t.url) || ''; } catch {}
        if (aiPage.isUnreadable(pageUrl)) {
          return { ok: false, error: 'Vision can look at normal http(s) pages only (' + (pageUrl || 'this page') + ').' };
        }
        const image = await captureTabImage(wc);
        if (!image) return { ok: false, error: 'Vision could not capture this page.' };
        return {
          ok: true,
          result: 'Vision is on. Use the attached screenshot of the current page as evidence; describe only what it actually shows.',
          summary: 'Looked at the current page',
          images: [{ name: 'screenshot', url: image }],
        };
      }
      case 'open_website': {
        const target = String(params.url || '').trim();
        if (!/^https?:\/\//i.test(target) || aiPage.isUnreadable(target)) {
          return { ok: false, error: 'Only normal http(s) websites can be opened. Got: ' + (target || 'nothing') };
        }
        const nid = newTab(st.id, target, true);
        if (!nid) return { ok: false, error: 'Could not open a new tab.' };
        let host = target;
        try { host = new URL(target).hostname || target; } catch {}
        return { ok: true, result: 'Opened ' + target + ' in a new background tab.', summary: 'Opened ' + host };
      }
      case 'edit_document':
      case 'revise_artifact': {
        // Revise an existing artifact (report, site, quiz, deck, chart, timeline)
        // with change instructions. The model writes the revised artifact as a
        // new dex-artifact block; version tracking lives on the stored artifact.
        const store = chatStore(st, A);
        const scan = (chat) => {
          const messages = (chat && Array.isArray(chat.messages)) ? chat.messages : [];
          for (let i = messages.length - 1; i >= 0; i--) {
            const art = messages[i] && messages[i].artifact;
            if (art) return { artifact: art, index: i };
          }
          return null;
        };
        const active = store.find(st.aiRequestChatId);
        const selected = selectedEditorMessage(st, active);
        let found = selected ? { artifact: selected.artifact, index: active.messages.indexOf(selected) } : scan(active);
        if (!found) {
          for (const chat of store.list) {
            found = scan(chat);
            if (found) break;
          }
        }
        if (!found) return { ok: false, error: 'No artifact has been made yet — ask for one first.' };
        const kind = String(found.artifact.kind || 'report');
        const title = found.artifact.title || 'the artifact';
        const instructions = String(params.instructions || '').trim();
        if (!instructions) return { ok: false, error: 'Revision instructions are required.' };
        // The current source rides along: a revision without it is a rewrite.
        const lines = [
          aiArtifacts.artifactRevisionPrompt(found.artifact, instructions),
          'Quality rules: open with a one-paragraph summary or callout that states the key answer; then use at least two numbered sections; include a table, stat or timeline where data supports it; finish with references only from pages you actually read.',
          'References must still cite pages that were actually read in this conversation.',
        ];
        const blockIndex = Number(params.blockIndex);
        const blockContent = String(params.blockContent || '').trim();
        if (Number.isFinite(blockIndex) && blockContent) {
          lines.push('Block-level edit: replace block #' + blockIndex + ' with: ' + blockContent);
        } else if (blockIndex !== undefined || blockContent) {
          lines.push('Note: block-level edit requires both blockIndex (number) and blockContent (text).');
        }
        return {
          ok: true,
          result: lines.join('\n'),
          summary: 'Armed artifact revision for "' + title + '"',
          artifact: { kind, title },
        };
      }
      case 'export_report': {
        const format = ['pdf', 'html', 'md', 'docx'].includes(params.format) ? params.format : '';
        if (!format) return { ok: false, error: 'A format is required (pdf, html, md or docx).' };
        const store = chatStore(st, A);
        const scan = (chat) => {
          const messages = (chat && Array.isArray(chat.messages)) ? chat.messages : [];
          for (let i = messages.length - 1; i >= 0; i--) {
            const art = messages[i] && messages[i].artifact;
            if (art && art.kind === 'report') return art;
          }
          return null;
        };
        let artifact = scan(store.find(st.aiRequestChatId));
        if (!artifact) {
          // Fall back to the newest report anywhere in the account.
          for (const chat of store.list) {
            artifact = scan(chat);
            if (artifact) break;
          }
        }
        if (!artifact) return { ok: false, error: 'No report has been made yet — ask for one first.' };
        const checked = aiArtifacts.normalizeArtifact(artifact);
        if (!checked.ok) return { ok: false, error: 'The report could not be read.' };
        const markdown = aiArtifacts.artifactToMarkdown(checked.artifact);
        const explicit = process.env.DEX_AI_TEST === '1'
          ? path.join(os.tmpdir(), 'dex-skill-export.' + (format === 'docx' ? 'docx' : format))
          : '';
        try {
          const saved = await reportExport.save({
            win: st.win,
            format,
            name: checked.artifact.title,
            html: reportHtmlFor(checked.artifact, markdown),
            markdown,
            artifact: checked.artifact,
            explicitPath: explicit,
          });
          if (!saved || !saved.ok) {
            return { ok: false, error: (saved && saved.canceled) ? 'The export was cancelled.' : 'The export failed.' };
          }
          return { ok: true, result: 'Exported "' + checked.artifact.title + '" as ' + format.toUpperCase() + ' to ' + saved.path + '.', summary: 'Exported the report' };
        } catch (err) {
          return { ok: false, error: String((err && err.message) || err) };
        }
      }
      default:
        return { ok: false, error: 'The ' + skill + ' skill is not available in this build yet.' };
    }
  }

  // Fresh, direct Dexi sidebar commands only. This route is not a provider
  // tool, agent action, or part of a chat-history retry. Match the account
  // across the side-effect-free preview and the later explicit submission.
  function isTabReadShell(e, st) {
    return !st.preview && e.sender === st.win.webContents && e.senderFrame === e.sender.mainFrame &&
      e.senderFrame?.url.split(/[?#]/, 1)[0] === nativeShellUrl;
  }
  const naturalNative = require('./dexi-natural-request');
  const structuredBrowser = require('./dexi-browser-tools');
  const directSidebarActions = require('./dexi-direct-sidebar');
  const directBookmark = require('./dexi-named-bookmark');
  const openDexiInternal = (st,url)=>{
    const target=new URL(url);
    const saved=[...st.tabs.values()].find(tab=>{
      const wc=tab.view?.webContents;
      if (!workspaceTabs.belongs(st,tab)||!wc||wc.isDestroyed()||wc.isLoadingMainFrame()) return false;
      try {
        const here=new URL(wc.getURL());
        return here.protocol===target.protocol && here.host===target.host && here.search===target.search && here.hash===target.hash;
      } catch { return false; }
    });
    if (saved) { activateTab(st.id,saved.id); return true; }
    return Boolean(newTab(st.id,url,false));
  };
  const dexiExtensionDeps={
    records:()=>extensions.records(),
    open:st=>openDexiInternal(st,'dexerion://extensions'),
  };
  const dexiSettingsDeps={
    get settings(){return S.settings;},
    openSettings:openDexiInternal,
    saveSettingsPatch:patch=>Object.hasOwn(patch, 'fontSize')
      ? profile.saveSettingsPatch({ ...patch, uiZoom: uiZoom.fromSettings(patch) }, { requireFlush: true })
      : profile.saveSettingsPatch(patch),
    publishAppearance:()=>publishDexiTheme(),
    publishFontSize:size=>{
      void textSize.applyToTabs(windows,size);
      syncTheme();
      broadcastUiTheme();
      for (const id of windows.keys()) { layout(id); pushState(id); }
    },
  };
  function dexiCurrentPage(st) {
    const tab=st.tabs.get(st.active);
    if (!tab || !workspaceTabs.belongs(st,tab) || !st.order.includes(tab.id) || tab.sleeping || tab.lazy || tab.failure) return null;
    const wc=tab.view?.webContents;
    if (!wc || wc.isDestroyed() || wc.isLoadingMainFrame()) return null;
    const url=wc.getURL();
    if (!parity.webUrl(url) || siteAiOff(accData(st.accountId),url)) return null;
    return {tab,wc,url,epoch:tabReadDocumentEpoch.get(wc)||0};
  }
  const starDexiPage=(st,{tab,url})=>{
    const data=accData(st.accountId);
    if (findPageBookmark(data.bookmarks,url)) return false;
    addPageBookmark(st,data,{url,title:tab.title,favicon:tab.favicon},S.settings.showBookmarksBar?'bar':'other');
    return true;
  };
  const directHistory = require('./dexi-history-action');
  const directFocus = require('./dexi-focus-session');
  const directSidebar = directSidebarActions.createDirectSidebar({
    hasAccount:id=>Boolean(getAccountMeta(id)), belongs:(st,tab)=>workspaceTabs.belongs(st,tab),
    siteOff:(st,url)=>siteAiOff(accData(st.accountId),url), epoch:wc=>tabReadDocumentEpoch.get(wc) || 0,
    webUrl:url=>parity.webUrl(url),
    star:starDexiPage,
    extensions:dexiExtensionDeps,
    settings:dexiSettingsDeps,
    recent:st=>starredShortcuts(accData(st.accountId).bookmarks),
    hasStar:(st,url)=>Boolean(findPageBookmark(accData(st.accountId).bookmarks,url)),
    openStar:(st,url)=>Boolean(newTab(st.id,url,false)),
    named:(st,name)=>directBookmark.named(accData(st.accountId).bookmarks,name),
    readBookmarks:st=>accData(st.accountId).bookmarks,
    unstar:(st,snapshot)=>{
      const data=accData(st.accountId);
      if (!directBookmark.stillMatches(data.bookmarks,snapshot)) return false;
      removePageBookmark(st,data,snapshot.url);
      return true;
    },
    open:st=>openDexiInternal(st,'dexerion://bookmarks'),
    get theme() { return {settings:S.settings,saveSettingsPatch:patch=>profile.saveSettingsPatch(patch),publishTheme:publishDexiTheme}; },
  });
  const nativeTaskBatch = require('./dexi-task-batch');
  const saveSessionToolId = require('./dexi-session-tool').ID;
  const saveReadingToolId = require('./dexi-reading-tool').ID;
  function clearDexiHistory(accountId) {
    const result=profile.clearAccountHistory(accountId,accData(accountId));
    if (!result.ok && !result.partial) return result;
    // Refresh only already loaded History views in this account.
    // Never wake or navigate an ordinary or private tab.
    for (const w of windows.values()) {
      if (w.accountId !== accountId || w.private || w.preview) continue;
      try { w.win.webContents.send('dex:history-updated'); } catch {}
      for (const tab of w.tabs.values()) {
        if (!/^dexerion:\/\/history\/?(?:[?#]|$)/.test(tab.url) || tab.sleeping || tab.lazy) continue;
        const wc = tab.view?.webContents;
        try { if (wc && !wc.isDestroyed() && /^dexerion:\/\/history\/?(?:[?#]|$)/.test(wc.getURL())) wc.reload(); }
        catch {}
      }
    }
    return result;
  }
  function makeDexiBrowserDeps(st,accountId,regularLive,topics) {
    const before=topics.some(name=>name==='manage_bookmarks'||name==='manage_browser_tabs'||name===saveReadingToolId) ? dexiCurrentPage(st) : null;
    const savedWorkspace=topics.includes(saveSessionToolId) ? libraryPages.captureWorkspace(st) : null;
    const current=()=>{
      const now=dexiCurrentPage(st);
      return before && now && now.tab===before.tab && now.wc===before.wc &&
        now.url===before.url && now.epoch===before.epoch ? now:null;
    };
    return {
      st,live:regularLive,clearHistory:()=>clearDexiHistory(accountId),open:url=>openDexiInternal(st,url),settings:dexiSettingsDeps,extensions:dexiExtensionDeps,
      workspaces:{inspect:()=>({rows:[...st.workspaces.values()],active:st.activeWorkspace}),select:id=>selectWorkspace(st,id)},
      sessions:savedWorkspace ? {capture:()=>savedWorkspace,save:(approval,name)=>libraryPages.saveWorkspace(st,approval,name)} : null,
      reading:{current,save:target=>{
        const result=saveReadingPage(st,target.wc);
        return result.ok ? {ok:true,text:result.message+'.'} : result;
      }},
      tabs:{current,newBlank:()=>Boolean(newTab(st.id,'dexerion://newtab',false)),
        apply:(action,target)=>{
          const id=target.tab.id;
          if (action==='duplicate_current') {
            const count=st.tabs.size;
            duplicateTab(st.id,id);
            return st.tabs.size===count+1?{ok:true,text:'Duplicated the current tab.'}:{ok:false,error:'Could not duplicate the tab.'};
          }
          const pinned=action==='pin_current';
          const state=pinned?'pinned':'unpinned';
          if (Boolean(target.tab.pinned)===pinned) return {ok:true,text:'This tab is already '+state+'.'};
          return setTabPinned(st,id,pinned)?{ok:true,text:'The current tab is '+state+'.'}:{ok:false,error:'Could not change the tab pin.'};
        }},
      bookmarks:{current,read:()=>accData(accountId).bookmarks,
        recent:()=>starredShortcuts(accData(accountId).bookmarks),
        has:url=>Boolean(findPageBookmark(accData(accountId).bookmarks,url)),
        star:target=>starDexiPage(st,target),
        remove:target=>{
          const data=accData(accountId);
          if (!directBookmark.stillMatches(data.bookmarks,target)) return false;
          removePageBookmark(st,data,target.url);
          return true;
        },
        open:url=>Boolean(newTab(st.id,url,false)),
        library:()=>openDexiInternal(st,'dexerion://bookmarks'),
        siteOff:url=>siteAiOff(accData(accountId),url)},
    };
  }
  const nativePreviews = new WeakMap();
  const completedNativeCommands = new WeakMap();
  ipcMain.handle('dex:ai-native-action', async (e, { text, preview, accountId, chatId, messageId, ticket, reqId, conversation } = {}) => {
    const { st, shell } = needChrome(e);
    if (!shell || !isTabReadShell(e,st)) throw Error('denied');
    const directAction = directSidebarActions.parse(text);
    // Connected chat never routes Tasks through the offline phrase parser.
    // The provider sees the capabilities and decides whether to propose one.
    if (preview === true && conversation === true && !st.private && ai.status().hasKey) {
      // With an explicit page target, let the provider decide whether to
      // propose Reading List. A bare "this" still gets the existing local help.
      if (directAction==='workspace_create_help' ||
          (directAction==='reading_list_save_help' && !require('./dexi-reading-tool').namesCurrentPage(text)))
        return directSidebar.preview(st,e.senderFrame,text,directAction);
      return null;
    }
    const { parseNativeIntent, runNativeIntent } = require('./dexi-native-intents');
    const batch = nativeTaskBatch.parseBatch(text);
    const command = batch ? null : parseNativeIntent(text);
    const clearHistory = directHistory.parseHistoryClear(text);
    const focusSession = directFocus.parse(text);
    if (preview === true) {
      const requested=naturalNative.topics(text);
      const allowProposal=requested.length>0 && !st.private && Boolean(ai.status().hasKey);
      const preferBrowserTool=allowProposal && requested.some(name=>structuredBrowser.names.includes(name));
      if (directAction && !preferBrowserTool) return directSidebar.preview(st,e.senderFrame,text,directAction);
      if (batch || clearHistory || focusSession) return {accountId:st.accountId};
      if (command && command.action !== 'help') return {accountId:st.accountId};
      if (!requested.length || !allowProposal) return command ? {accountId:st.accountId} : null;
      const pending = { ticket:crypto.randomUUID(), accountId:st.accountId, frame:e.senderFrame, text, at:Date.now() };
      nativePreviews.set(st,pending);
      return {accountId:st.accountId,ticket:pending.ticket};
    }
    const frame = e.senderFrame;
    const chatMessages = () => accountId === st.accountId && typeof chatId === 'string'
      ? chatStore(st,accData(accountId)).find(chatId)?.messages : null;
    const submitted = () => chatMessages()?.at(-1);
    const fresh = () => {
      const message = submitted();
      return !e.sender.isDestroyed() && e.sender.mainFrame === frame && frame.url.split(/[?#]/,1)[0] === nativeShellUrl &&
        naturalNative.directMessage(message) && message.id === messageId && message.text === text;
    };
    const pending = nativePreviews.get(st);
    const proposed = pending && pending.ticket === ticket && pending.frame === frame && pending.text === text &&
      pending.accountId === accountId && submitted()?.createdAt >= pending.at && Date.now()-pending.at < 120000 && typeof reqId === 'string' && reqId.length <= 100 && !!reqId;
    if (directAction && !proposed && preview === false) return directSidebar.submit(st,frame,text,directAction,{ticket,reqId,accountId,fresh,message:submitted});
    if (preview !== false || (!command && !proposed && !batch && !clearHistory && !focusSession) || !fresh() ||
        ((batch || clearHistory) && (typeof reqId !== 'string' || !reqId || reqId.length > 100))) {
      return { ok:false, error:'The local command was not run. Check your account and try again.' };
    }
    if (proposed) nativePreviews.delete(st);
    let completed = completedNativeCommands.get(st);
    if (!completed) completedNativeCommands.set(st, completed = new Map());
    const now = Date.now();
    for (const [key,at] of completed) if (now-at > 120000) completed.delete(key);
    if (completed.has(messageId)) return { ok:false, error:'That local command was already submitted.' };
    if (completed.size >= 256) return {ok:false,error:'Too many recent native commands. Try again in two minutes.'};
    completed.set(messageId,now);
    const tasks = (action,input)=>dexiTasks(accountId,action,input);
    if (focusSession) {
      if (st.private || !getAccountMeta(accountId)) return {ok:false,error:'Start a Focus session from a regular profile window.'};
      try { return {ok:true,model:'dexi-local',text:directFocus.execute(focusSession,pomodoro)}; }
      catch { return {ok:false,error:'Could not start the Focus session.'}; }
    }
    if (command && !proposed && !clearHistory) {
      // cleanChatMessage stamped the latest user message checked by fresh().
      // Only the task calendar follows that instant. Replay and expiry use now.
      let intent = command;
      if (command.kind === 'tasks' && command.action === 'add') {
        const acceptedAt = submitted()?.createdAt;
        if (!Number.isSafeInteger(acceptedAt)) return {ok:false,error:'Please send a fresh task request.'};
        intent = parseNativeIntent(text, acceptedAt);
      }
      try { return {ok:true, model:'dexi-local', text:runNativeIntent(intent,{tasks,pomodoro:dexiPomodoro})}; }
      catch (err) { return {ok:false,error:err?.message || 'Could not run the task or timer command.'}; }
    }
    // The routing parse may be on a different day, even changing whether
    // a local time exists. Resolve direct batches from the owned message.
    const directBatch = batch && !batch.followup;
    const batchAt = directBatch ? submitted()?.createdAt : null;
    if (directBatch && !Number.isSafeInteger(batchAt)) return {ok:false,error:'Please send a fresh task request.'};
    if (st.aiRequestId) { ai.cancel(st.aiRequestId); clearSkillAsks(st.id); }
    const controller = new AbortController();
    st.nativeAbort?.abort();
    st.nativeAbort = controller;
    st.aiRequestId = reqId;
    st.aiRequestChatId = chatId;
    const live = () => !controller.signal.aborted && st.aiRequestId === reqId && st.aiRequestChatId === chatId && fresh();
    const regularLive=()=>live() && !st.private && !st.preview && Boolean(getAccountMeta(accountId));
    try {
      if (clearHistory) {
        return await directHistory.runHistoryClear({
          live:regularLive,
          confirm:async copy=>(await askSkill(st,{skill:'clear_history',args:{},why:'',tier:3},
            {once:true,reqId,copy})).allow,
          clear:()=>clearDexiHistory(accountId),
        });
      }
      if (batch) {
        const resolved = directBatch ? nativeTaskBatch.parseBatch(text, batchAt) : batch;
        if (!resolved) return {ok:false,error:'Please send a fresh task request.'};
        const result = await nativeTaskBatch.executeBatch({
          batch:resolved, messages:chatMessages, tasks,
          live:()=>live() && (!directBatch || submitted()?.createdAt === batchAt),
          confirm:async (title,detail) => (await askSkill(st,{skill:'manage_tasks',args:{action:'add-many'},why:'',tier:2},
            {once:true,reqId,copy:{label:title,desc:detail,what:title,why:''}})).allow,
        });
        return {ok:true,model:'dexi-local',...result};
      }
      if (st.private || !getAccountMeta(accountId)) return {ok:false,error:'Use Dexi browser tools in a regular profile window.'};
      const result = await naturalNative.handleNaturalRequest({
        text,live:regularLive,tasks,timer:pomodoro,basic:dexiPomodoro,
        browser:makeDexiBrowserDeps(st,accountId,regularLive,naturalNative.topics(text)),
        onBrowserTool:(name,kind,ok)=>{
          if (!regularLive()) return;
          const label=skills.skillOf(name)?.name||'Browser action';
          try { st.win.webContents.send('dex:ai-skill',{
            reqId,type:kind==='run'?'skill-run':'skill-result',skill:name,label,
            ...(kind==='result'?{ok,summary:ok?'Done locally':'Browser action did not complete'}:{}),
          }); } catch {}
        },
        resolve:(typed,names)=>ai.proposeNative(naturalNative.toolRequest(typed,names,skills.toolDefinitions()),controller.signal),
        confirm:async ({name,command:approved,title,detail,yes,no})=>{
          const result = await askSkill(st,{skill:name,args:{action:approved.action},why:'',tier:2},
            {once:true,reqId,copy:{label:title,desc:detail,what:title,why:'',...(yes?{yes}:{}),...(no?{no}:{})}});
          return result.allow;
        },
      });
      return {ok:true,model:'dexi-local',...result};
    } catch (err) {
      if (!live()) return {ok:true,cancelled:true};
      if (clearHistory) return {ok:false,error:'Could not clear browsing history.'};
      return {ok:false,error:'Dexi could not complete this browser request. Check the browser before retrying.'};
    } finally {
      if (st.nativeAbort === controller) { st.nativeAbort = null; }
      if (st.aiRequestId === reqId) { st.aiRequestId = null; st.aiRequestChatId = null; }
    }
  });

  // Streams the reply as 'dex:ai-chunk' events to the requesting renderer.
  // Memory commands ("remember …", "forget …", "what do you remember?")
  // are answered locally from per-account memory — no model call is spent —
  // and every other send carries the account's memory into the system prompt.
  ipcMain.handle('dex:ai-send', async (e, { reqId, messages, chatId, pageContext, messageId, allowNative } = {}) => {
    const { st, A } = Aof(e);
    const id = String(reqId || Date.now());
    const sender = e.sender;
    if (sender.isDestroyed()) return { ok: false, reqId: id };
    // A new send supersedes any in-flight stream in this window.
    if (st.aiRequestId && st.aiRequestId !== id) {
      st.nativeAbort?.abort();
      ai.cancel(st.aiRequestId);
      clearSkillAsks(st.id);
    }
    st.tabReadToken = null;
    const safeMessages = Array.isArray(messages) ? messages.filter(m => m?.model !== 'dexi-local').slice(-80) : [];
    if (!Array.isArray(A.memory)) A.memory = [];
    // A previous stop leaves window.__dexHalt set in this document, and every
    // page action would instantly refuse with a user-stopped error. scAI's
    // guard re-injection resets its flag on every start — do the same here
    // (a navigation wipes page state anyway; this covers the same-document
    // case). Best effort: never blocks the run.
    const sendTab = st.tabs.get(st.active);
    const sendWc = sendTab && sendTab.view && sendTab.view.webContents;
    if (sendWc && !sendWc.isDestroyed()) {
      try { await execTimeout(sendWc.executeJavaScript('window.__dexHalt = false;0'), 5000, 'halt reset timed out'); } catch {}
    }
    // Only the just-sent message can be a memory command — scanning older
    // history re-triggers stale commands on image-only follow-ups.
    const tail = safeMessages[safeMessages.length - 1];
    const lastUser = (tail && tail.role === 'user' && String(tail.text || '').trim()) ? tail : null;
    if (lastUser) {
      const cmd = ai.parseMemoryCommand(lastUser.text);
      if (cmd && cmd.action === 'remember') {
        const { list, added, reason } = ai.addMemory(A.memory, cmd.fact);
        A.memory = list;
        saveAcc(st.accountId);
        memBump(st.accountId);
        broadcastMemory(st.accountId, A.memory);
        const text = added
          ? 'Got it — I\'ll remember that:\n- ' + cmd.fact
          : reason === 'duplicate' ? 'That\'s already in my memory.' : 'My memory is full — forget something first.';
        return { ok: true, reqId: id, text, model: 'memory', memoryAction: 'remembered', memory: A.memory };
      }
      if (cmd && cmd.action === 'forget') {
        const { list, removed } = ai.removeMemory(A.memory, cmd.query);
        A.memory = list;
        saveAcc(st.accountId);
        memBump(st.accountId);
        broadcastMemory(st.accountId, A.memory);
        const text = removed.length
          ? 'Forgot ' + removed.length + ' memor' + (removed.length === 1 ? 'y' : 'ies') + ' matching "' + cmd.query + '".'
          : 'Nothing in my memory matches "' + cmd.query + '".';
        return { ok: true, reqId: id, text, model: 'memory', memoryAction: 'forgotten', memory: A.memory };
      }
      if (cmd && cmd.action === 'recall') {
        return { ok: true, reqId: id, text: ai.memoryRecap(A.memory), model: 'memory', memoryAction: 'recalled', memory: A.memory };
      }
    }
    st.aiRequestId = id;
    st.aiRequestChatId = String(chatId || '');
    // Old turns roll off the wire budget in long chats. Keep the person's
    // original goal in the system prompt so later replies stay on that thread.
    let focusSuffix = '';
    try {
      const store = chatStore(st, A);
      const chat = store.find(st.aiRequestChatId);
      const msgs = (chat && Array.isArray(chat.messages)) ? chat.messages : [];
      const users = msgs.filter((m) => m && m.model !== 'dexi-local' && m.role === 'user' && String(m.text || '').trim());
      const anchor = users.find((m) => String(m.text).replace(/\s+/g, ' ').trim().length >= 20) || users[0];
      if (anchor) {
        focusSuffix = 'Conversation focus — the goal of this chat, still active unless the person changes it:\n'
          + String(anchor.text).replace(/\s+/g, ' ').trim().slice(0, 1200);
      }
    } catch {}
    // Page + search context ride on a COPY of the last user message for the
    // stream only — the stored chat keeps the user's own words (plus the
    // context chips), and memory parsing above already ran on the original.
    const streamMessages = injectContexts(safeMessages, pageContext);
    const chunks = makeChunkBatcher((payload) => {
      if (!sender.isDestroyed()) sender.send('dex:ai-chunk', payload);
    }, id);

    const tabReadToken = {};
    st.tabReadToken = tabReadToken;
    const tabReadLive = () => st.aiRequestId === id && st.tabReadToken === tabReadToken && !sender.isDestroyed();
    let approvedTabs = null;
    const askTabRead = async (entry) => {
      approvedTabs = null;
      if (!tabReadLive() || !isTabReadShell(e, st)) return { allow: false, scope: 'deny' };
      const picks = listConsentTabs(st, entry.args?.tabs);
      if (!picks.length) return { allow: true, scope: 'once' };
      const decision = await askSkill(st, { ...entry, why: '', tier: 2 }, {
        once: true, reqId: id, copy: {
          what: 'Read open tabs?',
          why: 'Dexerion will send excerpts from readable tabs in this account to your configured AI provider.',
          desc: 'Sleeping tabs will only be loaded if you separately agree.',
          yes: 'Read tabs', no: 'Don’t read',
        },
      });
      if (decision.allow && tabReadLive()) approvedTabs = picks;
      return decision;
    };
    const tabRead = () => ({ id, live: tabReadLive, picks: approvedTabs || [] });
    const accountAtSend=st.accountId, frameAtSend=e.senderFrame, workspaceAtSend=st.activeWorkspace;
    const nativeLive=()=>tabReadLive() && !st.private && !st.preview && isTabReadShell(e,st) &&
      frameAtSend===sender.mainFrame && st.accountId===accountAtSend && st.activeWorkspace===workspaceAtSend && Boolean(getAccountMeta(accountAtSend));
    const direct=allowNative===true && !pageContext && lastUser?.id===messageId && nativeLive();
    const rows=()=>chatStore(st,accData(accountAtSend)).find(String(chatId || ''))?.messages || [];
    // Freeze the active document and bounded current-workspace tab metadata
    // at send. No page text, disk reads or profile-wide enumeration. The
    // provider chooses the action; these local snapshots never go on the wire.
    const targetTools=['manage_bookmarks','manage_browser_tabs',saveReadingToolId,saveSessionToolId];
    // Task/timer events are a live preview. Persist the authoritative outcome
    // with the IPC reply as well, since the reply can arrive before the event.
    let nativeStep = null;

    const nativeTurn=require('./dexi-conversation-turn').createTurn({
      owner:st,account:accountAtSend,chat:chatId,messageId,
      allowed:direct && rows().at(-1)?.text===lastUser.text,
      turns:rows,live:nativeLive,browser:direct ? makeDexiBrowserDeps(st,accountAtSend,nativeLive,targetTools) : null,
      utilityDeps:direct ? {
        notes:{
          read:()=>profile.readQuickNotes(accountAtSend),
          append:text=>{
            profile.requireAccountRegistry();
            const existing=profile.readQuickNotes(accountAtSend);
            profile.writeQuickNotes(accountAtSend,existing ? existing+'\n'+text : text);
            noteUpdated(accountAtSend);
          },
        },
        stopwatch:action=>sidebarStopwatch(st,action),
        media:{
          list:()=>nowPlaying.list(st).map(row=>({...row,epoch:tabReadDocumentEpoch.get(row.wc)||0})),
          apply:(row,action)=>row.epoch===(tabReadDocumentEpoch.get(row.wc)||0) && nowPlaying.apply(st,row,action),
        },
      } : null,
      tasks:(action,input)=>dexiTasks(accountAtSend,action,input),timer:pomodoro,basic:dexiPomodoro,
      confirm:async(name,proposal)=>(await askSkill(st,{skill:name,args:{},why:'',tier:2},
        {once:true,reqId:id,copy:{label:proposal.title,what:proposal.title,desc:proposal.detail,why:'',
          ...(proposal.yes?{yes:proposal.yes}:{}),...(proposal.no?{no:proposal.no}:{})}})).allow,
      emit:(name,type,ok)=>{
        if (type==='skill-result' && ['manage_tasks','control_pomodoro'].includes(name) && typeof ok==='boolean' && nativeLive())
          nativeStep = {name,ok};
        try {sender.send('dex:ai-skill',{reqId:id,type,skill:name,label:skills.skillOf(name)?.name||'Browser action',
          ...(type==='skill-result'?{ok,summary:ok?'Done locally':'Browser action did not complete'}:{})});} catch {}
      },
    });
    // The duplicate-current tab tool is not the destructive close-tabs
    // capability. Snapshot the requested scope before the provider replies.
    const closeTabs=require('./dexi-close-tabs');
    const epoch=wc=>tabReadDocumentEpoch.get(wc)||0;
    const closeScope=nativeTurn.fresh() && ['duplicates','finished','all-unpinned'].find(scope=>closeTabs.requested(lastUser.text,scope));
    const closeSnapshot=closeScope ? closeTabs.capture(st,closeScope,epoch) : null;
    let approveClose=null, askedClose=false;
    const askClose=async entry=>{
      const scope=entry.args?.scope||'finished';
      if (askedClose || !nativeTurn.fresh() || !closeSnapshot || scope!==closeSnapshot.scope) return {allow:false,scope:'deny'};
      askedClose=true;
      const pick=await askSkill(st,{...entry,why:'',tier:2},{once:true,reqId:id,copy:closeTabs.copy(closeSnapshot)});
      if (pick.allow && nativeTurn.fresh()) approveClose=closeSnapshot;
      return pick;
    };
    const closeConfirmed=scope=>()=>{
      const plan=approveClose;approveClose=null;
      return closeTabs.execute(plan,st,{scope:scope||'finished',live:nativeTurn.fresh,epoch,
        guard:(wc,eligible,drop)=>sleepGuard.discardIfSafe(wc,eligible,drop),close:tabId=>closeTab(st.id,tabId)});
    };
    // Read-only comparison never grants Agent mode, and the model cannot
    // narrow, broaden or skip the actual tab read for this explicit request.
    if (lastUser && consentTabs.COMPARE.test(lastUser.text.trim()) && isTabReadShell(e, st)) {
      try {
        const allow = await askTabRead({ skill: 'read_tabs', args: {} });
        if (!allow.allow || !tabReadLive()) return { ok: true, reqId: id, text: 'No tab content was shared.' };
        const tabs = await runSkill(st, A, 'read_tabs', {}, tabRead());
        if (!tabReadLive()) return { ok: true, reqId: id, cancelled: true };
        if (!tabs.ok) return { ok: true, reqId: id, text: tabs.error };
        const out = await ai.stream(id, [...safeMessages, { role: 'user', text: tabs.result }],
          (delta, full) => chunks.push(delta, full), { memory: A.memory, difficulty: difficultyOf(A) });
        return { ok: true, reqId: id, text: out.text || '', model: out.model, cancelled: out.cancelled };
      } catch (error) {
        return { ok: false, reqId: id, error: String(error?.message || error) };
      } finally {
        chunks.flush();
        if (st.aiRequestId === id) { st.aiRequestId = null; st.aiRequestChatId = null; }
      }
    }

    // Deterministic website generation. An explicit website request (or an AI
    // edit of an existing site) goes straight to a single-turn site writer:
    // the site rules sit in the system prompt and the person's words are the
    // only user message. This avoids the propose/arm/write loop, whose write
    // turn reliably came back empty on this reasoning model, and needs no
    // consent card because the person already asked for the action.
    let siteRoute = null;
    let currentArtifact = null;
    try {
      const store = chatStore(st, A);
      const chat = store.find(st.aiRequestChatId);
      const msgs = (chat && Array.isArray(chat.messages)) ? chat.messages : [];
      currentArtifact = selectedEditorMessage(st, chat)?.artifact || null;
      for (let i = msgs.length - 1; !currentArtifact && i >= 0; i--) {
        if (msgs[i] && msgs[i].artifact) { currentArtifact = msgs[i].artifact; break; }
      }
      siteRoute = siteIntent.detectSiteIntent(safeMessages, currentArtifact);
    } catch {}
    if (siteRoute && (siteRoute.skill === 'make_site' || siteRoute.skill === 'revise_artifact')) {
      try {
        const own = siteIntent.ownText(safeMessages);
        const context = String(pageContext || '').slice(0, 12000);
        const revising = siteRoute.skill === 'revise_artifact'
          && currentArtifact && String(currentArtifact.kind || '') === 'site';
        const streamOpts = {
          difficulty: difficultyOf(A),
          systemOverride: siteSystemPrompt(siteVersions.activeVersion()),
          strictSingleFile: true,
        };
        let userMessage;
        if (revising) {
          // Fix-with-AI used to fall through as a plain "make a website" brief.
          // The model then invented a fresh product ("Dexerion Studio") instead
          // of editing the clicked site. Send the real source and revision
          // contract on this route, and say it in the system rules as well.
          const instructions = String((siteRoute.args && siteRoute.args.instructions) || own).trim();
          userMessage = aiArtifacts.artifactRevisionPrompt(currentArtifact, instructions);
          streamOpts.systemOverride += '\n\nSITE REVISION MODE: you are editing the existing site supplied in the user message. Keep its subject, title, file set, ids, classes and working behaviour. Do not introduce a new product name or a different topic. Return the whole site again as one dex-artifact block.';
          if (context) userMessage += '\n\n' + context;
        } else {
          userMessage = own + (context ? '\n\n' + context : '');
        }
        let researchMeta = null;
        // Explicit research/image/source requests only: a plain site request
        // never opens the network. Retrieval is best effort and bounded; a
        // failure here must never block generation. Research rides on the
        // per-request copy only — nothing is written to the stored chat.
        if (siteIntent.wantsSiteResearch(own)) {
          try {
            const gathered = await searchRef().gather({
              reqId: 'site-research:' + id,
              winId: st.id,
              query: own.slice(0, 400),
              mode: 'quick',
              sources: 6,
            });
            const researchText = aiSearchSynth.sourcesText(gathered && gathered.sources || []).slice(0, 6000);
            const candidates = siteResearchAssets.collectResearchCandidates({
              userText: own,
              researchText,
              sources: gathered && gathered.sources,
            });
            const fetched = await siteResearchAssets.fetchSiteAssets(candidates, {
              fetchBinary: fetchSiteAssetBinary,
            });
            streamOpts.siteResearchText = siteResearchAssets.researchEvidenceBlock(fetched.assets, { text: researchText });
            streamOpts.researchAssets = fetched.assets;
            if (researchText) userMessage += '\n\n' + researchText;
            researchMeta = {
              queried: true,
              sources: (gathered && gathered.sources || []).length,
              candidates: candidates.length,
              assets: fetched.assets.length,
              warnings: fetched.errors,
            };
          } catch (e) {
            researchMeta = { queried: true, error: String((e && e.message) || e) };
          }
        }
        const out = await ai.streamSite(id, userMessage,
          (delta, full) => chunks.push(delta, full), streamOpts);
        try { if (!sender.isDestroyed()) sender.send('dex:ai-skill', { reqId: id, type: 'skill-run', skill: siteRoute.skill, label: 'Make a website', args: siteRoute.args || {}, why: 'Website generation requested' }); } catch {}
        try { if (!sender.isDestroyed()) sender.send('dex:ai-skill', { reqId: id, type: 'skill-result', skill: siteRoute.skill, label: 'Make a website', ok: Boolean(out.artifact), ms: 0, summary: out.artifact ? 'Website built' : 'No usable website returned', error: out.artifact ? '' : (out.artifactError || '') }); } catch {}
        return {
          ok: true, reqId: id, text: out.text || '', model: out.model,
          skills: [{ skill: siteRoute.skill, ok: true, decision: 'auto', via: 'intent', ms: 0 }],
          artifact: out.artifact || null,
          artifactError: out.artifactError || '', artifactWarnings: out.artifactWarnings || [],
          interactivity: out.interactivity || null, interactivityRepaired: Boolean(out.interactivityRepaired),
          siteResearch: researchMeta || out.siteResearch || null, siteAssets: out.siteAssets || [],
          usage: out.usage || null, routing: out.routing || null,
        };
      } catch (err) {
        return { ok: false, reqId: id, error: String(err && err.message || err) };
      } finally {
        chunks.flush();
        if (st.aiRequestId === id) { st.aiRequestId = null; st.aiRequestChatId = null; }
      }
    }

    try {
      // The skill loop wraps the stream: proposals become consent cards,
      // executors run, results ride back, and the final reply streams on.
      // Keyless shortcuts have their own dex:ai-native-action route. This chat
      // goes to the provider before any timer or bookmark action is proposed.
      const shownCreationRuns = new Set();
      const checklistCount=lastUser && !pageContext && !lastUser.context && !lastUser.images?.length &&
        !lastUser.attachments?.length && reportIntent.sourceOnlyChecklistCount(lastUser.text);
      const loop = aiSkillLoop.createSkillLoop({
        localTool:nativeTurn.localTool,
        turn: (chatMsgs, paint, hints) => {
          const offerNative=nativeTurn.offer();
          return ai.stream(id, chatMsgs, paint || (() => {}), {
            memory: A.memory,
            systemSuffix:[focusSuffix,offerNative && nativeTurn.suffix,checklistCount &&
              'For this source-only report, use the requested title, a short summary, and one checklist block with exactly '+
              checklistCount+' unchecked items. Omit other sections, assumed specifications, test outcomes and references.'].filter(Boolean).join('\n'),
            tools: hints && hints.final ? undefined : skills.toolDefinitions().filter(t=>
              checklistCount ? t.function.name==='make_report' : !naturalNative.isNativeTool(t.function.name) || offerNative),
            difficulty: difficultyOf(A),
            // A report skill ran in this message: the turns that follow are
            // writing the deliverable, so they carry the artifact treatment.
            artifact: Boolean(hints && hints.artifact),
          });
        },
        ask: (entry) => (checklistCount && entry.skill!=='make_report') || naturalNative.isNativeTool(entry.skill)
          ? {allow:false,scope:'deny'} : entry.skill === 'read_tabs' ? askTabRead(entry) : entry.skill==='close_tabs' ? askClose(entry) : askSkill(st, entry),
        dispatch: (entry) => {
          if (checklistCount && entry.skill!=='make_report') return {ok:false,error:'This report uses only the supplied brief.'};
          if (naturalNative.isNativeTool(entry.skill)) return {ok:false,error:'Use a fresh direct sidebar request.'};
          return runSkill(st, A, entry.skill, entry.args, entry.skill === 'read_tabs' ? tabRead() : undefined,
            entry.skill==='close_tabs' ? closeConfirmed(entry.args?.scope) : undefined);
        },
        // A raw tool call can carry a complete artifact payload; validate it
        // with the same normalizer the fence path uses.
        normalizeArtifact: (artifact) => aiArtifacts.normalizeArtifact(artifact),
        // Deterministic deliverable routing: if the model fails to propose
        // the skill, an explicit website or report request still builds it.
        // Website intent wins, and a report follow-up stays a revision.
        forceSkill: (chatMsgs) => {
          let currentArtifact = null;
          try {
            const store = chatStore(st, A);
            const chat = store.find(st.aiRequestChatId);
            const messages = (chat && Array.isArray(chat.messages)) ? chat.messages : [];
            currentArtifact = selectedEditorMessage(st, chat)?.artifact || null;
            for (let i = messages.length - 1; !currentArtifact && i >= 0; i--) {
              if (messages[i] && messages[i].artifact) { currentArtifact = messages[i].artifact; break; }
            }
          } catch {}
          return siteIntent.detectSiteIntent(chatMsgs, currentArtifact)
            || reportIntent.detectReportIntent(chatMsgs, currentArtifact);
        },
        // A model can repeat a deliverable call while the same answer is
        // still running. Retries are allowed, but the conversation shows one
        // step row for the build and updates it in place.
        emit: (ev) => {
          if (!ev) return;
          if (ev.type === 'skill-run' && (ev.skill === 'make_report' || ev.skill === 'make_site')) {
            if (shownCreationRuns.has(ev.skill)) return;
            shownCreationRuns.add(ev.skill);
          }
          try { if (!sender.isDestroyed()) sender.send('dex:ai-skill', { reqId: id, ...ev }); } catch {}
        },
        record: (row) => approvals.record(naturalNative.isNativeTool(row.skill) ? {...row, args:''} : row),
      });
      const r = await loop.run(streamMessages, { onDelta: (delta, full) => { chunks.push(delta, full); } });
      const reportApproved=r.skills?.some(outcome=>outcome.skill==='make_report' && outcome.ok);
      if (checklistCount && !r.cancelled && !reportApproved && r.last?.artifact) {
        r.last.artifact=null;
        r.text='The checklist was not approved, so no report was saved.';
      }
      if (checklistCount && !r.cancelled && reportApproved) {
        const last=r.last ||= {};
        const brief=lastUser.text;
        let scoped=reportIntent.fitSourceOnlyChecklist(last.artifact?.kind==='report' ? last.artifact : null,checklistCount,brief);
        if (!scoped && tabReadLive()) {
          try {
            // Retry once with the small checklist schema rather than the
            // general Report template that produced the unusable artifact.
            const retry=await ai.stream(id,[{role:'user',text:brief}],()=>{},{
              artifact:true,
              systemOverride:'Use only the request. Return one JSON object with kind "report", a title and blocks containing exactly one checklist block. '+
                'The block is {"type":"checklist","items":[{"text":"A check to perform","done":false}]}. Include exactly '+
                checklistCount+' distinct actionable checks. Describe steps to perform. Omit specifications, results and references. No prose outside the JSON.',
              difficulty:difficultyOf(A),
            });
            if (retry.cancelled || !tabReadLive()) return {ok:true,reqId:id,cancelled:true};
            const parsed=aiArtifacts.parseJsonLoose(retry.text);
            const report=retry.artifact?.kind==='report' ? retry.artifact :
              parsed?.kind==='report' ? aiArtifacts.normalizeArtifact(parsed).artifact : null;
            scoped=reportIntent.fitSourceOnlyChecklist(report,checklistCount,brief);
          } catch {
            if (!tabReadLive()) return {ok:true,reqId:id,cancelled:true};
          }
        }
        last.artifact=scoped ? aiArtifacts.normalizeArtifact(scoped).artifact : null;
        if (!last.artifact) {
          last.artifactError='The provider did not return the requested checklist. Try again or include the items in your brief.';
          r.text=last.artifactError;
        } else {
          r.text='';
          last.artifactError='';
          last.artifactWarnings=[];
        }
      }
      // The skill-loop report path (make_report after web research) produces
      // the same offline document. Embed any remote image the model referenced
      // before the preview card is stored — the report CSP cannot load http(s).
      if (r && r.last && r.last.artifact && r.last.artifact.kind === 'report') {
        try {
          const imageInfo = await inlineReportImages(r.last.artifact, []);
          if (imageInfo.warnings.length) {
            r.last.artifactWarnings = (r.last.artifactWarnings || []).concat(imageInfo.warnings);
          }
        } catch { /* never fail a report because an optional image fetch failed */ }
      }
      if (r.ok && !r.cancelled && !r.localOnly && r.text) {
        // Automatic memory: learn from this exchange in the background —
        // the reply is already on its way, this never blocks it.
        const accountId = st.accountId;
        const rev = memRevs.get(accountId) || 0;
        setImmediate(() => learnFromExchange(accountId, safeMessages, r.text, rev).catch(() => {}));
      }
      const last = r.last || {};
      return {
        ok: true, reqId: id, text: r.text, model: last.model, cancelled: r.cancelled,
        skills: r.skills || [], thinking: last.thinking || '',
        ...(r.localOnly && !r.cancelled && nativeStep && nativeLive() ? {nativeStep} : {}),
        usage: last.usage || null, artifact: last.artifact || null,
        artifactError: last.artifactError || '', artifactWarnings: last.artifactWarnings || [],
        routing: last.routing || null,
      };
    } catch (err) {
      return { ok: false, reqId: id, error: String(err && err.message || err) };
    } finally {
      chunks.flush();
      if (st.aiRequestId === id) {
        st.aiRequestId = null;
        st.aiRequestChatId = null;
      }
    }
  });
  ipcMain.handle('dex:ai-stop', (e, reqId) => {
    const { st } = Aof(e);
    const id = String(reqId || '');
    ai.cancel(id);
    if (st.aiRequestId === id) { st.tabReadToken = null; st.nativeAbort?.abort(); }
    if (st.tabInspection === id) st.tabInspection = null;
    // A stop also ends any consent card this window is waiting on — and any
    // skill-run search riding under this request id.
    clearSkillAsks(st.id);
    searchRef().stop('skill:' + id);
    return true;
  });
  // Memory notice actions: Allow keeps the tab and mutes the notice for this
  // window for a while; Close tab closes the tab the notice names.
  ipcMain.handle('dex:mem-notice', (e, action) => {
    const { st } = needChrome(e);
    const n = st.memNotice;
    st.memNotice = null;
    st.memNoticeMutedUntil = Date.now() + (action === 'close' ? 3 * 60 * 1000 : 10 * 60 * 1000);
    if (action === 'close' && n) closeTab(st.id, n.tabId);
    pushState(st.id);
    return true;
  });
  ipcMain.handle('dex:ai-skill-decide', (e, { id, allow, scope } = {}) => {
    const { st } = needChrome(e);
    const pending = approvals.list().find(p => p.id === String(id || ''));
    if (pending && (['read_tabs', 'wake_tabs', 'clear_history','close_tabs'].includes(pending.skill) || naturalNative.isNativeTool(pending.skill)) &&
        (pending.winId !== st.id || !isTabReadShell(e, st))) return { ok: false, error: 'That request does not belong to this window.' };
    const entry = approvals.decide(String(id || ''), allow === true, !['clear_history','close_tabs'].includes(pending?.skill) && !naturalNative.isNativeTool(pending?.skill) && scope === 'always' ? 'always' : 'once');
    if (!entry) return { ok: false, error: 'That request already ended.' };
    settleSkillAsk(entry.id, entry);
    return { ok: true, decision: entry };
  });
  ipcMain.handle('dex:ai-skill-state', (e, { chatId } = {}) => {
    const { st } = needChrome(e);
    const key = String(chatId || '');
    const pending = approvals.list(key).filter(entry => !(['clear_history','close_tabs'].includes(entry.skill)||naturalNative.isNativeTool(entry.skill)) || (entry.winId === st.id && isTabReadShell(e, st)));
    return { pending, grants: approvals.grants(key) };
  });
  ipcMain.handle('dex:ai-skill-log', (e) => {
    needChrome(e);
    return approvals.log();
  });
  // Explicit, user-initiated marking of one short quiz answer. It is a single
  // non-streaming request, never automatic, and the UI labels it as AI marking.
  ipcMain.handle('dex:ai-grade-short', async (e, input) => {
    needChrome(e);
    try {
      return await ai.gradeShort(input && typeof input === 'object' ? input : {});
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  });
  // ---------- Dexerion Assistant agent (scAI agentic actions, single tab) --
  // The loop lives in main (key + tabs live here); the sidebar renders the
  // trace and answers confirmations. Prefs persist per account via saveAcc.
  function agentPrefs(A) {
    const p = (A && A.aiAgent && typeof A.aiAgent === 'object') ? A.aiAgent : {};
    return {
      // The lightning button writes aiCaps.agent; the legacy switch writes
      // aiAgent.agent. aiCaps() reconciles both.
      agent: aiCaps(A).agent,
      agentMaxSteps: Math.max(1, Math.min(200, parseInt(p.agentMaxSteps, 10) || 25)),
      agentAllowlistOn: p.agentAllowlistOn === true,
      agentSites: Array.isArray(p.agentSites) ? p.agentSites.slice(0, 200) : [],
      agentMacros: p.agentMacros !== false,
      // Browser-wide reading (search/read other tabs). On by default: it is
      // the point of research tasks; the allowlist still gates where acting
      // and reading happen, and off keeps the run inside its own tab.
      agentCrossTab: p.agentCrossTab !== false,
    };
  }
  // Display prefs for the panel (usage line, layout variant). Same rules.
  function aiUiPrefs(A) {
    const p = (A && A.aiUi && typeof A.aiUi === 'object') ? A.aiUi : {};
    const layout = String(p.aiLayout || 'a');
    return {
      showUsage: p.showUsage !== false,
      aiLayout: layout === 'b' || layout === 'c' ? layout : 'a',
      // Resized assistant width, clamped so a bad value can never hide the
      // panel or cover the whole window.
      width: uiZoom.assistantSavedWidth(p, AI_SIDEBAR_W, AI_SIDEBAR_MIN_W, AI_SIDEBAR_MAX_W),
      // When off, conversations live only in this window's memory: the
      // sidebar behaves the same, but nothing reaches the profile.
      saveChats: p.saveChats !== false,
      // Plan review: agent runs show their plan and wait for approval first.
      agentPlanFirst: p.agentPlanFirst === true,
    };
  }
  // The page view is inset by the assistant only while it is open. The
  // viewport caps mirror the CSS breakpoints in shell.css exactly, so the page
  // edge and the panel edge never separate on a narrow window.
  function aiSidebarWidth(st, totalWidth) {
    let saved = AI_SIDEBAR_W;
    try { saved = aiUiPrefs(accData(st.accountId)).width; } catch {}
    const total = Number(totalWidth) > 0 ? Number(totalWidth) : 0;
    if (uiZoom.level(S.settings.uiZoom) !== uiZoom.DEFAULT_LEVEL) {
      return uiZoom.assistantWidth(S.settings.uiZoom, saved, total, railW(st), AI_SIDEBAR_MIN_W, AI_SIDEBAR_MAX_W);
    }
    if (total > 0) {
      // Below the narrow breakpoint, leave a usable page beside Dexi
      // whenever both can fit. Do not save a different assistant width.
      const cap = total <= 650
        ? Math.min(total, Math.max(AI_SIDEBAR_MIN_W, total - railW(st) - 176))
        : (total <= 1100 ? Math.round(total * 0.52) : saved);
      saved = Math.min(saved, cap);
    }
    const min = total > 0 ? Math.min(AI_SIDEBAR_MIN_W, total) : AI_SIDEBAR_MIN_W;
    return Math.max(min, Math.min(AI_SIDEBAR_MAX_W, Math.round(saved)));
  }
  // One rule for "may a run act here?" — allowlist off means allowed.
  function agentSiteAllowed(A, url) {
    // The new tab is our own trusted start page. The web allowlist governs
    // websites, not the page the person starts on — treating it as a blocked
    // host made "search this" and "open my starred link" fail on new tab.
    if (aiPage.isAgentNewTab(url)) return true;
    const prefs = agentPrefs(A);
    if (!prefs.agentAllowlistOn) return true;
    try {
      const host = sitePolicy.hostOf(url);
      if (!host) return false;
      return sitePolicy.hostAllowed(host, prefs.agentSites);
    } catch { return false; }
  }
  function execTimeout(promise, ms, what) {
    let timer = null;
    const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(what || 'timed out')), ms); });
    return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
  }
  function settleTab(wc, ms) {
    const end = Date.now() + (ms || 8000);
    return new Promise((resolve) => {
      const tick = () => {
        let loading = false;
        try { loading = wc.isLoading(); } catch { return resolve(false); }
        if (!loading || Date.now() >= end) return resolve(!loading);
        setTimeout(tick, 150);
      };
      tick();
    });
  }
  function agentTabScope(run, includeStopped = false) {
    const owner = windows.get(run.winId);
    const accountId = run.accountId;
    const live = () => Boolean((includeStopped || (!run.halted && !run.done)) && owner && windows.get(run.winId) === owner && owner.accountId === accountId &&
      !owner.win.isDestroyed() && !owner.preview && !owner.private && getAccountMeta(accountId));
    const allows = st => Boolean(live() && st && !st.win.isDestroyed() &&
      !st.preview && !st.private && st.accountId === accountId);
    return {
      live,
      tabs: () => allTabsSnapshot(allows),
      window: id => { const st = windows.get(id); return allows(st) ? st : null; },
      find(id) {
        for (const st of windows.values()) {
          if (!allows(st)) continue;
          const t = st.tabs.get(id);
          if (t) return { st, t };
        }
        return null;
      },
    };
  }
  function agentTabWc(run, scope = agentTabScope(run)) {
    const st = scope.window(run.actWinId || run.winId);
    const t = st && st.tabs.get(run.tabId);
    const wc = t && t.view && t.view.webContents;
    if (!wc || wc.isDestroyed()) return null;
    return wc;
  }
  // The account driving this run (origin window); null if it is gone.
  function accountForRun(run) {
    const st = windows.get(run.winId);
    if (!st || st.accountId !== run.accountId || st.win.isDestroyed() || st.preview || st.private || !getAccountMeta(st.accountId)) return null;
    try { return accData(st.accountId); } catch { return null; }
  }
  // Callers must supply an explicit window boundary before any tab metadata
  // is collected. Browser-global tab IDs never authorize accessing a tab.
  function allTabsSnapshot(includeWindow) {
    const out = [];
    for (const st of windows.values()) {
      if (!st || st.win.isDestroyed() || !includeWindow(st)) continue;
      for (const id of st.order) {
        const t = st.tabs.get(id);
        if (!t) continue;
        let url = '', title = '', hasView = false, loading = false;
        try {
          const wc = t.view && t.view.webContents;
          hasView = Boolean(wc && !wc.isDestroyed());
          if (hasView) {
            url = wc.getURL() || '';
            title = wc.getTitle() || '';
            loading = Boolean(wc.isLoading());
          }
        } catch {}
        out.push({
          tabId: id, windowId: st.id,
          title: title || t.title || '', url: url || t.url || '',
          active: id === st.active,
          asleep: Boolean(t.sleeping) || !hasView,
          lazy: Boolean(t.lazy),
          loading: loading || Boolean(t.loading),
        });
      }
    }
    return out;
  }
  // Actions whose meaning comes from snapshot ref numbers.
  function refBasedAction(action, args) {
    const a = args || {};
    if (a.ref != null) return true;
    if (action === 'fill_form' && Array.isArray(a.fields)) {
      return a.fields.some(f => f && f.ref != null);
    }
    return false;
  }
  function emitAgentEvent(run, ev) {
    // Flush any batched stream tail first: the renderer must paint the final
    // tokens before the end event that finalizes the run.
    if (ev && ev.type === 'end') {
      const batcher = agentChunkBatchers.get(run.clientReqId);
      if (batcher) { batcher.flush(); agentChunkBatchers.delete(run.clientReqId); }
    }
    const st = windows.get(run.winId);
    if (!st || st.win.isDestroyed()) return;
    try { st.win.webContents.send('dex:agent-event', { runId: run.id, ...ev }); } catch {}
    // Mirror the event into the persisted mission record (best effort; the
    // live UI never depends on it).
    const live = liveMissions.get(run.id);
    if (!live) return;
    const A = accData(live.accountId);
    const m = (Array.isArray(A.missions) ? A.missions : []).find(x => x && x.id === run.id);
    if (!m) return;
    if (ev.type === 'step' && ev.step) {
      const clean = missionStep(ev.step);
      const at = m.steps.findIndex(s => s && s.n === clean.n);
      if (at >= 0) m.steps[at] = clean;
      else m.steps.push(clean);
      if (m.steps.length > 200) m.steps = m.steps.slice(-200);
    } else if (ev.type === 'plan' && ev.plan) {
      m.plan = missionPlan(ev.plan);
    } else if (ev.type === 'ask') {
      if (!Array.isArray(m.approvals)) m.approvals = [];
      m.approvals.push({ what: String(ev.what || '').slice(0, 200), at: Date.now() });
      if (m.approvals.length > 50) m.approvals = m.approvals.slice(-50);
    }
    saveAcc(live.accountId);
  }
  // ---------- Assistant missions (agent runs: plan, steps, results) ---------
  // One record per model-driven run; live events mirror into it, so the
  // sidebar can inspect and delete past work. Separate from personal memory.
  const liveMissions = new Map(); // runId -> { accountId }

  function missionStep(s) {
    return {
      n: Math.max(0, parseInt(s && s.n, 10) || 0),
      name: String((s && s.name) || '').slice(0, 40),
      what: String((s && s.what) || '').slice(0, 200),
      status: ['ok', 'bad', 'asked', 'live'].includes(s && s.status) ? s.status : 'ok',
      detail: String((s && s.detail) || '').slice(0, 4000),
    };
  }
  function missionPlan(plan) {
    if (!plan || !Array.isArray(plan.steps)) return null;
    return {
      goal: String(plan.goal || '').slice(0, research.MAX_GOAL_CHARS),
      steps: plan.steps.slice(0, research.MAX_PLAN_STEPS).map(s => {
        const out = {
          id: String((s && s.id) || '').slice(0, 24),
          text: String((s && s.text) || '').slice(0, research.MAX_STEP_CHARS),
          status: research.PLAN_STATUSES.includes(s && s.status) ? s.status : 'pending',
          note: String((s && s.note) || '').slice(0, research.MAX_STEP_CHARS),
        };
        if (Array.isArray(s && s.dependsOn) && s.dependsOn.length) {
          out.dependsOn = s.dependsOn.slice(0, 6).map(d => String(d).slice(0, 24));
        }
        return out;
      }),
      updatedAt: Date.now(),
    };
  }
  function missionSummary(m) {
    const plan = m && m.plan ? missionPlan(m.plan) : null;
    return {
      id: String(m.id),
      goal: String(m.goal || '').slice(0, 200),
      url: String(m.url || '').slice(0, 2048),
      host: String(m.host || '').slice(0, 200),
      status: String(m.status || 'done'),
      startedAt: Number(m.startedAt) || 0,
      endedAt: Number(m.endedAt) || 0,
      stepCount: Array.isArray(m.steps) ? m.steps.length : 0,
      approvals: Array.isArray(m.approvals) ? m.approvals.length : 0,
      plan: plan ? {
        goal: plan.goal,
        done: plan.steps.filter(s => s.status === 'done').length,
        total: plan.steps.length,
      } : null,
    };
  }
  // Stale runs (browser closed mid-mission) read as interrupted, once.
  function missionsPublic(accountId) {
    const A = accData(accountId);
    if (!Array.isArray(A.missions)) A.missions = [];
    let changed = false;
    for (const m of A.missions) {
      if (!m) continue;
      if ((m.status === 'running' || m.status === 'paused') && !liveMissions.has(String(m.id))) {
        m.status = 'interrupted';
        m.endedAt = m.endedAt || Date.now();
        m.result = m.result || 'Dexerion AI stopped before this mission finished (the browser or run ended unexpectedly).';
        changed = true;
      }
    }
    if (changed) saveAcc(accountId);
    return A.missions
      .slice()
      .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))
      .map(missionSummary);
  }
  function missionDetail(accountId, id) {
    const A = accData(accountId);
    const m = (Array.isArray(A.missions) ? A.missions : []).find(x => x && String(x.id) === String(id || ''));
    if (!m) return null;
    return {
      ...missionSummary(m),
      result: String(m.result || '').slice(0, 8000),
      steps: (Array.isArray(m.steps) ? m.steps : []).slice(-200).map(missionStep),
      plan: m.plan ? missionPlan(m.plan) : null,
      approvals: (Array.isArray(m.approvals) ? m.approvals : []).slice(-50).map(a => ({
        what: String((a && a.what) || '').slice(0, 200),
        at: Number(a && a.at) || 0,
      })),
    };
  }
  function broadcastMissions(accountId) {
    for (const st of windows.values()) {
      if (st.accountId !== accountId || st.win.isDestroyed()) continue;
      try { st.win.webContents.send('dex:ai-missions-updated', accountId); } catch {}
    }
  }
  // ---------- Research projects (user-approved, separate from memory) -------
  function projectsPublic(accountId) {
    const A = accData(accountId);
    const list = (Array.isArray(A.projects) ? A.projects : [])
      .map(research.normalizeProject)
      .filter(Boolean);
    return list
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map(p => ({
        id: p.id, title: p.title, goal: p.goal, status: p.status,
        createdAt: p.createdAt, updatedAt: p.updatedAt,
        counts: {
          sources: p.sources.length, findings: p.findings.length,
          decisions: p.decisions.length, questions: p.questions.length,
        },
      }));
  }
  function projectDetail(accountId, id) {
    const A = accData(accountId);
    const list = (Array.isArray(A.projects) ? A.projects : []).map(research.normalizeProject).filter(Boolean);
    return list.find(p => p.id === String(id || '')) || null;
  }
  function broadcastProjects(accountId) {
    for (const st of windows.values()) {
      if (st.accountId !== accountId || st.win.isDestroyed()) continue;
      try { st.win.webContents.send('dex:ai-projects-updated', accountId); } catch {}
    }
  }
  function askAgentUser(run, what, why, opts) {
    const o = opts || {};
    return new Promise((resolve) => {
      const id = 'ask' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      if (run.pendingAsk) { try { run.pendingAsk.resolve(false); } catch {} }
      run.pendingAsk = { id, resolve, wantsText: Boolean(o.input) };
      // `input` turns the card into a small text box: the answer comes back as
      // a string, not yes/no (used by the ask_user tool).
      emitAgentEvent(run, {
        type: 'ask', askId: id, what, why,
        ...(o.input ? { input: true, placeholder: String(o.placeholder || '').slice(0, 120) } : {}),
      });
    });
  }
  async function runAgentInPage(wc, job) {
    await wc.executeJavaScript('window.__dexJob = ' + JSON.stringify(job) + ';0');
    const data = await execTimeout(
      wc.executeJavaScript('(' + aiPage.actPage.toString() + ')()'),
      20000, 'the page did not answer'
    );
    if (!data) throw new Error('The page returned nothing for ' + job.action + '.');
    return data;
  }
  const AGENT_PAGE_ACTIONS = {
    snapshot: 1, click: 1, type: 1, select: 1, hover: 1, press_key: 1,
    scroll: 1, find_text: 1, wait_for: 1, fill_form: 1, get_page_data: 1,
  };
  // Actions that can commit a navigation: their result is only true once the
  // page has settled (see ai-settle.js).
  const AGENT_SETTLE_ACTIONS = { click: 1, press_key: 1, type: 1, fill_form: 1 };
  // One tab, read the same way everywhere — the read_tab tool and the
  // all-tabs inspection both go through this. The tab is re-resolved by its
  // stable id at call time and never substituted; every result names the id
  // it came from. `opts.gate(url)` may refuse the read after the page settles
  // and before a single byte is extracted (allowlist revalidation).
  // Returns {ok:true, tabId, windowId, url, finalUrl, title, description,
  // outline, text, woke} or {ok:false, tabId, windowId, url, title, reason,
  // error}.
  async function readTabById(tidRaw, opts = {}) {
    const tid = String(tidRaw || '');
    if (!research.TAB_ID_RE.test(tid)) {
      return { ok: false, tabId: tid, reason: 'invalid tab id', error: 'Tab ids look like "t7" — got "' + String(tidRaw || '(missing)') + '".' };
    }
    const got = opts.scope(tid);
    if (!got) {
      return { ok: false, tabId: tid, reason: 'closed', error: 'No tab with id ' + tid + ' — it may have been closed or navigated away.' };
    }
    const { st: tst, t } = got;
    if ((t.sleeping || t.lazy) && opts.gate?.(t.pendingUrl || t.url)) {
      return { ok:false, reason:'not permitted' };
    }
    let twc = t.view && t.view.webContents;
    let woke = false;
    if (opts.allowWake === false && (t.sleeping || t.lazy)) {
      return { ok: false, reason: 'tab was not approved to wake' };
    }
    if ((!twc || twc.isDestroyed()) && (t.sleeping || t.lazy)) {
      // Preserve explicit reads of visible lazy/slept tabs. wakeTab refuses
      // to materialize a tab outside the current workspace. The detached
      // view must never cover the active page.
      const woken = wakeTab(tst.id, tid);
      twc = woken && woken.view && woken.view.webContents;
      try { if (woken && woken.view) tst.win.contentView.removeChildView(woken.view); } catch {}
      if (twc && !twc.isDestroyed()) {
        const u = t.pendingUrl || t.url;
        delete t.pendingUrl;
        t.lazy = false;
        woke = true;
        t.loading = true;
        try { twc.loadURL(u).catch(() => {}); } catch {}
      }
    } else if (twc && !twc.isDestroyed() && t.lazy) {
      // A lazily restored tab has a view but has never loaded its page; a
      // read would see about:blank. Load it in place (no activation).
      const u = t.pendingUrl || t.url;
      delete t.pendingUrl;
      t.lazy = false;
      t.loading = true;
      woke = true;
      try { twc.loadURL(u).catch(() => {}); } catch {}
    }
    if (!twc || twc.isDestroyed()) {
      return {
        ok: false, tabId: tid, windowId: tst.id, url: t.url || '', title: t.title || '',
        reason: 'asleep',
        error: 'That tab is not loaded yet (restoring lazily). Open it once, or use open_tab with its URL.',
      };
    }
    let busyLoad = Boolean(t.loading);
    try { busyLoad = busyLoad || twc.isLoading(); } catch {}
    if (busyLoad && !await settleTab(twc, opts.settleMs || 6000) && opts.scope) {
      return { ok: false, reason: 'page did not finish loading' };
    }
    if (opts.scope && (!opts.scope(tid) || twc.isDestroyed())) return { ok: false, reason: 'tab changed or closed' };
    let cur = t.url || '', title = t.title || '';
    try { cur = twc.getURL() || cur; } catch {}
    try { title = twc.getTitle() || title; } catch {}
    if (aiPage.isUnreadable(cur)) {
      return {
        ok: false, tabId: tid, windowId: tst.id, url: cur, title,
        reason: 'not readable',
        error: 'That tab can\'t be read (' + (cur || 'unknown') + ') — browser-internal and local pages are off limits; the Dexerion new tab is the one exception.',
      };
    }
    if (typeof opts.gate === 'function') {
      let g = null;
      try { g = opts.gate(cur, { tabId: tid, windowId: tst.id, title }); }
      catch (err) { g = { reason: 'not permitted', error: String((err && err.message) || err) }; }
      if (g) {
        return {
          ok: false, tabId: tid, windowId: tst.id, url: cur, title,
          reason: g.reason || 'not permitted',
          error: g.error || 'Reading this tab is not allowed.',
        };
      }
    }
    let data;
    let navigated = false;
    const markNavigation = (_event, details, _inPlace, mainFrame) => {
      if (details?.isMainFrame ?? mainFrame ?? true) navigated = true;
    };
    if (opts.scope) twc.on('did-start-navigation', markNavigation);
    try {
      data = await execTimeout(
        twc.executeJavaScript(aiPage.snapshotScript()),
        opts.extractMs || 15000, 'the tab did not answer'
      );
    } catch (err) {
      return {
        ok: false, tabId: tid, windowId: tst.id, url: cur, title,
        reason: 'read failed',
        error: 'Could not read that tab: ' + (err && err.message || err),
      };
    }
    finally { if (opts.scope) twc.removeListener('did-start-navigation', markNavigation); }
    if (opts.scope && (navigated || !opts.scope(tid) || twc.isDestroyed() || t.view?.webContents !== twc ||
        twc.getURL() !== cur || data?.url !== cur || opts.gate?.(cur))) {
      return { ok: false, reason: 'tab changed or closed before reading finished' };
    }
    if (!data || !data.ok) {
      return {
        ok: false, tabId: tid, windowId: tst.id, url: cur, title,
        reason: 'no readable content',
        error: 'That tab returned no readable content.',
      };
    }
    return {
      ok: true, tabId: tid, windowId: tst.id,
      url: data.url || cur, finalUrl: cur, title: data.title || title,
      description: String(data.description || ''),
      outline: String(data.outline || ''),
      text: String(data.text || '').slice(0, 12000),
      woke: woke || undefined,
    };
  }
  const consentTabs = require('./ai-read-tabs');
  const tabReadDocumentEpoch = new WeakMap();
  function listConsentTabs(st, query) {
    return allTabsSnapshot(w => !w.preview && !w.private && w.accountId === st.accountId)
      .map(tab => {
        const originalTab = windows.get(tab.windowId)?.tabs.get(tab.tabId);
        const wc = originalTab?.view?.webContents;
        const url = originalTab?.lazy ? (originalTab.pendingUrl || originalTab.url) : tab.url;
        return { ...tab, url, originalTab, wc, epoch: wc && (tabReadDocumentEpoch.get(wc) || 0) };
      })
      .filter(tab => consentTabs.matchesTab(tab, query, st.active));
  }
  async function inspectConsentTabs(st, A, opts) {
    const accountId = st.accountId;
    const active = opts.activeTabId || st.active;
    const maxTabs = opts.maxTabs || consentTabs.MAX_TABS;
    const live = () => opts.live() && windows.get(st.id) === st && !st.win.isDestroyed() &&
      !st.preview && st.accountId === accountId;
    const denied = (url, tabId) => {
      if (!/^https?:\/\//i.test(url) || aiPage.isUnreadable(url)) return { reason: 'internal or restricted page' };
      if (siteAiOff(A, url)) return { reason: 'AI is off for that site' };
      const prefs = agentPrefs(A);
      if (!prefs.agentCrossTab && tabId !== active) return { reason: 'reading other tabs is off in Settings' };
      if (prefs.agentAllowlistOn && !agentSiteAllowed(A, url)) return { reason: 'not on your allowed sites' };
      return null;
    };
    if (!live()) return { ok: false, error: 'The tab read was stopped.' };
    // Snapshot only this account's identities before asking. A newly opened
    // tab or a reused/changed slot can never inherit a pending approval.
    const list = opts.picks || listConsentTabs(st);
    const candidates = list.filter(p => !denied(p.url, p.tabId));
    const exact = new Map(candidates.map(p => [p.tabId, { p, t: p.originalTab }]));
    const candidateIds = new Set(candidates.map(p => p.tabId));
    // Freeze the wake subset separately from the report. Each window owns its
    // workspace, and a later switch must not add tabs to an existing approval.
    const sleep = new Set(list.slice(0, maxTabs)
      .filter(p => candidateIds.has(p.tabId) && (p.asleep || p.lazy) &&
        consentTabs.canWake(windows.get(p.windowId), p, accountId))
      .map(p => p.tabId));
    let mayWake = false;
    if (sleep.size) {
      const choice = await askSkill(st, { skill: 'wake_tabs', tier: 2 }, {
        once: true, reqId: opts.id, copy: {
          what: 'Wake ' + sleep.size + ' sleeping or unloaded tab' + (sleep.size === 1 ? '' : 's') + '?',
          why: 'This loads those pages in the background. Otherwise Dexerion reads only tabs already awake.',
          yes: 'Wake and read', no: 'Keep sleeping',
        },
      });
      mayWake = choice.allow === true;
    }
    if (!live()) return { ok: false, error: 'The tab read was stopped.' };
    const report = await research.inspectTabs({
      listTabs: () => list,
      readTab: (tabId) => {
        const { p, t } = exact.get(tabId) || {};
        const wake = mayWake && sleep.has(tabId);
        const start = () => {
          const current = scope();
          if (!current || p.lazy !== Boolean(t.lazy) || p.asleep !== Boolean(t.sleeping || !t.view)) return null;
          if (p.wc && (t.view?.webContents !== p.wc || (tabReadDocumentEpoch.get(p.wc) || 0) !== p.epoch)) return null;
          return current;
        };
        const scope = () => {
          if (!live() || !t || denied(p.url, tabId)) return null;
          const w = windows.get(p.windowId);
          if (!w || w.accountId !== accountId || w.preview || w.win.isDestroyed() ||
              w.tabs.get(tabId) !== t || (t.pendingUrl || t.url) !== p.url) return null;
          return { st: w, t };
        };
        if (!start()) return { ok: false, reason: 'tab changed or closed after consent' };
        if ((p.asleep || p.lazy) && !wake) return { ok: false, reason: 'asleep' };
        return readTabById(tabId, { scope, allowWake: wake,
          settleMs: research.INSPECT_SETTLE_MS, extractMs: research.INSPECT_EXTRACT_MS,
          gate: (url) => denied(url, tabId) || (url !== p.url ? { reason: 'tab navigated after consent' } : null),
        });
      },
    }, {
      includeText: opts.includeText === true,
      maxTabs, deadlineMs: opts.deadlineMs,
      onProgress: opts.onProgress,
      skipTab: (p) => denied(p.url, p.tabId) || (!candidateIds.has(p.tabId) ? { reason: 'tab no longer eligible' } :
        sleep.has(p.tabId) && !mayWake ? { reason: 'left sleeping' } : null),
    });
    return live() ? report : { ok: false, error: 'The tab read was stopped.' };
  }

  // The agent uses the same scoped reader as the direct sidebar path.
  // Freeze the target tab before any asynchronous consent or load; a closed
  // or replaced tab cannot inherit permission even on the same account.
  function agentTabReadOptions(run, scope, A, tabId) {
    const captured = scope.find(tabId);
    const allowsTab = () => Boolean(A && (tabId === run.tabId || agentPrefs(A).agentCrossTab !== false));
    return {
      scope: id => {
        if (!captured || id !== tabId || !allowsTab()) return null;
        const fresh = scope.find(id);
        return fresh?.t === captured.t && fresh.st === captured.st ? fresh : null;
      },
      gate: url => {
        if (!allowsTab()) return { reason:'other-tab reading is turned off' };
        if (siteAiOff(A, url)) return { reason:'AI is off for that site' };
        return agentSiteAllowed(A, url) ? null : { reason:'not on your allowed sites' };
      },
    };
  }

  async function requireAgentCap(run, cap, why) {
    const A = accountForRun(run);
    if (!A) return false;
    if (aiCaps(A)[cap]) return true;
    const st = windows.get(run.winId);
    if (!st || st.win.isDestroyed()) return false;
    return askCapability(
      st, A, cap, run.clientReqId,
      'Turn on ' + AI_CAP_LABELS[cap] + '?',
      why || ('Dexerion AI asked to use ' + AI_CAP_LABELS[cap] + ' for this task. It stays on until you turn it off.')
    );
  }
  async function dispatchAgentAction(run, action, args, refs) {
    const scope = agentTabScope(run);
    const wc = agentTabWc(run, scope);
    if (!wc) return { ok: false, halted: true, error: 'The tab is gone.' };
    let url = '';
    try { url = wc.getURL() || ''; } catch {}
    if (AGENT_PAGE_ACTIONS[action]) {
      // Revalidate everything right before executing: the tab may have been
      // navigated, closed, or the allowlist changed since the model decided.
      if (aiPage.isUnreadable(url)) {
        return { ok: false, error: 'Acting is limited to normal http(s) pages and the Dexerion new tab (' + (url || 'this page') + ').' };
      }
      const A = accountForRun(run);
      if (A && !aiCaps(A).agent) {
        return { ok: false, error: 'Agent mode is off. Turn on the lightning button to act on this page.' };
      }
      if (A && siteAiOff(A, url)) return {ok:false,error:'Dexerion AI is off for this site.'};
      if (A && !agentSiteAllowed(A, url)) {
        return { ok: false, error: 'This page is not on your allowed sites list, so acting here is blocked. Add it in Dexerion AI → Settings → Acting on pages.' };
      }
      if (refBasedAction(action, args)) {
        if (!run.snapUrl) {
          return { ok: false, error: 'Take a snapshot first — ref numbers come from it.' };
        }
        if (research.normUrl(url) !== research.normUrl(run.snapUrl)) {
          return { ok: false, error: 'The page changed since your last snapshot (now ' + url + '). Take a fresh snapshot before acting on ref numbers.' };
        }
      }
      const res = await runAgentInPage(wc, { action, args, refs, runId: run.id });
      // A click can commit a navigation after it returns. Wait for that commit
      // and for the load, so the model never reads the page it just left.
      if (res && res.ok !== false && AGENT_SETTLE_ACTIONS[action]) {
        const settled = await settleAfterAction(wc, url, { ms: 6000 });
        if (settled.changed) {
          res.url = settled.url || res.url;
          res.note = (settled.stillLoading
            ? 'The page started loading but had not finished after 6s. '
            : 'The page navigated. ') + 'Take a snapshot to see where you are before acting again.';
          res.navigated = true;
          run.snapUrl = '';
          run.refs = null;
          run.nodes = {};
        }
      }
      return res;
    }
    if (action === 'navigate') {
      const target = String((args && args.url) || '');
      if (!/^https?:\/\//i.test(target)) {
        return { ok: false, error: 'Only http(s) URLs can be opened. Got: ' + target };
      }
      const navAccount = accountForRun(run);
      if (navAccount && !await requireAgentCap(run, 'websites', 'Dexerion AI asked to open ' + target + ' in this tab. Website access stays on until you turn it off.')) {
        return { ok: false, error: 'Website access is off, so the page was not opened.' };
      }
      if (navAccount && !agentSiteAllowed(navAccount, target)) {
        return { ok: false, error: 'That site is not on your allowed sites list, so navigating there is blocked.' };
      }
      try { await wc.loadURL(target); }
      catch (err) { return { ok: false, error: 'Could not open ' + target + ': ' + (err && err.message || err) }; }
      await settleTab(wc);
      let cur = target, title = '';
      try { cur = wc.getURL() || target; } catch {}
      try { title = wc.getTitle() || ''; } catch {}
      return { ok: true, action: 'navigate', url: cur, title, note: 'Take a snapshot to see the new page.' };
    }
    if (action === 'back') {
      let can = false;
      try { can = wc.canGoBack(); } catch {}
      if (!can) return { ok: false, error: 'Nothing to go back to.' };
      try { wc.goBack(); }
      catch (err) { return { ok: false, error: 'Could not go back: ' + (err && err.message || err) }; }
      await settleTab(wc);
      let cur = '', title = '';
      try { cur = wc.getURL() || ''; } catch {}
      try { title = wc.getTitle() || ''; } catch {}
      return { ok: true, action: 'back', url: cur, title, note: 'Take a snapshot to see the new page.' };
    }
    const st = windows.get(run.winId);
    if (!st || st.win.isDestroyed()) return { ok: false, halted: true, error: 'The window is gone.' };
    const A = accountForRun(run);
    if (action === 'list_tabs') {
      return {
        ok: true, action: 'list_tabs',
        tabs: scope.tabs().map(tb => ({ ...tb, readable: !aiPage.isUnreadable(tb.url) })),
      };
    }
    if (action === 'search_tabs') {
      const query = String((args && args.query) || '').slice(0, 300);
      if (!query.trim()) return { ok: false, error: 'search_tabs needs a query.' };
      // Cross-tab off: titles and URLs still work (they are visible in the
      // tab strip); only content scans and reads of other tabs are gated.
      const crossTabOn = !A || agentPrefs(A).agentCrossTab !== false;
      const scan = crossTabOn && (args && args.scanContent) === true;
      const all = scope.tabs();
      const ranked = research.rankTabs(all, query, research.MAX_MATCHES);
      const matched = new Set(ranked.map(r => r.tab.tabId));
      const matches = ranked.map(r => ({
        tabId: r.tab.tabId, windowId: r.tab.windowId,
        title: r.tab.title, url: r.tab.url,
        active: r.tab.active,
        readable: !aiPage.isUnreadable(r.tab.url),
        asleep: r.tab.asleep, loading: r.tab.loading,
        why: r.why,
      }));
      const scanned = [];
      const skipped = [];
      if (scan) {
        const terms = research.termsOf(query);
        let left = research.MAX_SCAN_TABS;
        for (const tb of all) {
          if (!terms.length || matched.has(tb.tabId)) continue;
          if (aiPage.isUnreadable(tb.url)) { skipped.push({ tabId: tb.tabId, title: tb.title, url: tb.url, reason: 'not readable' }); continue; }
          if (tb.asleep) { skipped.push({ tabId: tb.tabId, title: tb.title, url: tb.url, reason: 'asleep' }); continue; }
          if (tb.loading) { skipped.push({ tabId: tb.tabId, title: tb.title, url: tb.url, reason: 'loading' }); continue; }
          if (A && agentPrefs(A).agentAllowlistOn && !agentSiteAllowed(A, tb.url)) {
            skipped.push({ tabId: tb.tabId, title: tb.title, url: tb.url, reason: 'not on your allowed sites' });
            continue;
          }
          if (left <= 0) { skipped.push({ tabId: tb.tabId, title: tb.title, url: tb.url, reason: 'scan limit reached' }); continue; }
          left--;
          const result = await readTabById(tb.tabId, {
            ...agentTabReadOptions(run, scope, A, tb.tabId),
            allowWake:false, settleMs:4000, extractMs:4000,
          });
          if (!result.ok) {
            skipped.push({ tabId: tb.tabId, title: tb.title, url: tb.url, reason: result.reason || 'read failed' });
            continue;
          }
          const hits = research.matchInText(result.text, terms, { maxHits: 2 });
          if (hits.length && matches.length < 12) {
            matches.push({
              tabId: tb.tabId, windowId: tb.windowId,
              title: result.title || tb.title, url: result.url || tb.url,
              active: tb.active, readable: true, why: 'page text',
              snippet: hits.map(h => h.text).join(' … ').slice(0, 400),
            });
            // Text is kept for exact-quote citation checks (capped).
            scanned.push({ tabId: tb.tabId, url: result.url, title: result.title, text: result.text });
          }
        }
      }
      return {
        ok: true, action: 'search_tabs', query,
        matches: matches.slice(0, 12),
        scanned,
        skipped: skipped.slice(0, 8),
        note: scan
          ? 'Content search scanned ' + scanned.length + ' matching tab(s).'
          : crossTabOn
            ? 'Titles and URLs only — set scanContent to search inside page text.'
            : 'Titles and URLs only — reading other tabs is turned off in Settings.',
      };
    }
    if (action === 'inspect_tabs') {
      if (!A) return { ok: false, error: 'The window is gone; nothing was inspected.' };
      // The shared all-tabs workflow (same one the Read button runs), with
      // per-tab progress shown on the runbar.
      const report = await inspectConsentTabs(st, A, {
        id: run.clientReqId,
        live: () => scope.live() && Boolean(agentTabWc(run, scope)),
        activeTabId: run.tabId,
        maxTabs: research.INSPECT_MAX_TABS, deadlineMs: research.INSPECT_TOTAL_MS,
        includeText: true,
        onProgress: (p) => {
          try { emitAgentEvent(run, { type: 'runbar', label: 'Reading "' + (p.title || p.tabId) + '" (' + p.i + '/' + p.total + ')…' }); } catch {}
        },
      });
      if (!report.ok) return report;
      return { ok: true, action: 'inspect_tabs', report };
    }
    if (action === 'synthesize_tabs') {
      if (!A) return { ok: false, error: 'The window is gone; nothing was synthesized.' };
      const tabIds = Array.isArray(args && args.tabIds) ? args.tabIds : [];
      if (!tabIds.length || tabIds.length > 8) return { ok: false, error: 'Provide 2-8 tab ids from list_tabs/search_tabs.' };
      const focus = String(args.focus || '').trim();
      const visible = new Map(listConsentTabs(st).map(tab => [tab.tabId, tab]));
      const picks = [...new Set(tabIds.map(String))].map(id => visible.get(id)).filter(Boolean);
      if (picks.length < 2) return {ok:false,error:'Could not find two of the requested tabs in this account.'};
      const report = await inspectConsentTabs(st, A, {
        id:run.clientReqId, live:scope.live, activeTabId:run.tabId, picks,
        includeText:true, maxTabs:8, deadlineMs:research.INSPECT_TOTAL_MS,
      });
      if (!report.ok) return report;
      const pages = report.tabs.filter(tab => tab.ok).map(tab => ({
        id:tab.tabId, title:tab.title || '(untitled)', url:tab.finalUrl || tab.url, text:tab.text || '',
      }));
      if (pages.length < 2) return { ok: false, error: 'Could not read at least two of the requested tabs.' };
      // Build a structured comparison for the model to answer from.
      const lines = ['Synthesize these pages into a comparison.'];
      if (focus) lines.push('Focus: ' + focus);
      lines.push('');
      for (const p of pages) {
        lines.push('--- ' + p.title + ' (' + p.url + ') ---');
        lines.push(String(p.text || '').slice(0, 3000));
        lines.push('');
      }
      lines.push('Produce: (1) What the pages agree on, (2) Where they disagree, (3) Key takeaways. Cite each page by title/URL.');
      return {
        ok: true,
        action: 'synthesize_tabs',
        result: lines.join('\n'),
        pages: pages.map(p => ({ id: p.id, title: p.title, url: p.url })),
        summary: 'Synthesized ' + pages.length + ' tab' + (pages.length === 1 ? '' : 's') + (focus ? ' on "' + focus + '"' : ''),
      };
    }
    if (action === 'open_tab') {
      const target = String((args && args.url) || '');
      if (!/^https?:\/\//i.test(target) || aiPage.isUnreadable(target)) {
        return { ok: false, error: 'Only normal http(s) websites can be opened. Got: ' + target };
      }
      if (!await requireAgentCap(run, 'websites', 'Dexerion AI asked to open ' + target + ' in a new tab. Website access stays on until you turn it off.')) {
        return { ok: false, error: 'Website access is off, so no new tab was opened.' };
      }
      const openSt = scope.window(run.actWinId || run.winId);
      if (!openSt) return { ok:false, error:'The tab window is gone.' };
      // Tab hygiene: the same URL is already open (the run may have opened it
      // itself a moment ago, or the person had it open) — reuse that tab
      // instead of stacking duplicates.
      const wanted = research.normUrl(target);
      const existing = openSt.order
        .map((id) => ({ id, tab: openSt.tabs.get(id) }))
        .find(({ tab: other }) => other && String(other.url || '') && research.normUrl(other.url) === wanted);
      if (existing) {
        return {
          ok: true, action: 'open_tab', tabId: existing.id,
          url: String(existing.tab.url || target), title: String(existing.tab.title || ''),
          note: 'That page was already open in tab ' + existing.id + ' — reusing it instead of opening a duplicate.',
          reused: true,
        };
      }
      const nid = newTab(openSt.id, target, true);
      if (!nid) return { ok: false, error: 'Could not open a new tab.' };
      const nt = openSt.tabs.get(nid);
      const nwc = nt && nt.view && nt.view.webContents;
      if (nwc) await settleTab(nwc);
      if (!scope.window(openSt.id)) return {ok:false,halted:true,error:'The tab window is gone.'};
      let nurl = target, ntitle = '';
      try { nurl = (nwc && !nwc.isDestroyed() && nwc.getURL()) || target; } catch {}
      try { ntitle = (nwc && !nwc.isDestroyed() && nwc.getTitle()) || ''; } catch {}
      return { ok: true, action: 'open_tab', tabId: nid, url: nurl, title: ntitle };
    }
    if (action === 'read_tab' || action === 'switch_tab' || action === 'close_tab') {
      const tid = String((args && args.tabId) || '');
      const got = scope.find(tid);
      if (!got) {
        // Ids go stale fast (closing/navigating tabs): hand back the current
        // list so the retry can pick a correct id. Never substitute a tab.
        return { ok: false, error: research.withTabRefs(
          'No tab with id ' + (tid || '(missing)') + ' — it may have been closed or navigated away.',
          scope.tabs()
        ) };
      }
      const { st: tst, t } = got;
      const isRunTab = tid === run.tabId;
      const crossTab = !A || agentPrefs(A).agentCrossTab !== false;
      if (action === 'read_tab') {
        if (!isRunTab && !crossTab) {
          return { ok: false, error: 'Reading other tabs is turned off (Dexerion AI → Settings → Acting on pages).' };
        }
        // Same reader the all-tabs inspection uses; the allowlist is
        // revalidated after settle, before any content is extracted.
        const options = agentTabReadOptions(run, scope, A, tid);
        let allowWake = false;
        const sleepy = t.sleeping || t.lazy;
        if (sleepy) {
          const url = t.pendingUrl || t.url;
          if (options.gate(url)) return { ok:false, error:'That tab cannot be read with your current AI settings.' };
          const approved = await askSkill(st, {skill:'wake_tabs',tier:2}, {
            once:true, reqId:run.clientReqId,
            copy:{what:'Wake this sleeping or unloaded tab?',why:'This loads that page in the background so Dexi can read it.',
              yes:'Wake and read',no:'Keep sleeping'},
          });
          if (!approved.allow || !options.scope(tid) || (t.pendingUrl || t.url) !== url) {
            return { ok:false, error:'The tab was not woken and nothing was read.' };
          }
          allowWake = true;
        }
        const r = await readTabById(tid, { ...options, allowWake, settleMs:6000 });
        if (r.ok) {
          return {
            ok: true, action: 'read_tab', tabId: r.tabId, windowId: r.windowId,
            url: r.url, finalUrl: r.finalUrl, title: r.title,
            text: r.text, woke: r.woke,
          };
        }
        return { ok: false, error: r.error, reason: r.reason };
      }
      if (action === 'switch_tab') {
        if (!isRunTab && !crossTab) {
          return { ok: false, error: 'Switching other tabs is turned off (Dexerion AI → Settings → Acting on pages).' };
        }
        focusWorkspaceTab(tst, tid);
        try { focusWindow(tst.id); } catch {}
        // Actions follow the run's tab, so move it rather than leaving the
        // next click to land wherever it was.
        run.tabId = tid;
        run.actWinId = tst.id;
        run.refs = null;
        run.nodes = {};
        run.snapUrl = '';
        // The newly active document may carry a stale halt flag from an
        // earlier stopped run — reset it like run start does.
        const nwc = agentTabWc(run);
        if (nwc) {
          try { await execTimeout(nwc.executeJavaScript('window.__dexHalt = false;0'), 5000, 'halt reset timed out'); } catch {}
        }
        return { ok: true, action: 'switch_tab', tabId: tid, windowId: tst.id, url: t.url, title: t.title, note: 'Take a snapshot to see the new page.' };
      }
      // close_tab
      if (isRunTab) {
        return { ok: false, error: 'That is the tab this run is acting on; it can\'t be closed.' };
      }
      closeTab(tst.id, tid);
      return { ok: true, action: 'close_tab', tabId: tid };
    }
    if (action === 'open_project') {
      if (!A) return { ok: false, error: 'The window is gone; the project was not saved.' };
      const draft = research.sanitizeProjectDraft(args);
      if (!draft.ok) return { ok: false, error: draft.error };
      const project = research.makeProject(draft);
      if (!Array.isArray(A.projects)) A.projects = [];
      A.projects.unshift(project);
      A.projects = A.projects.slice(0, 50);
      saveAcc(st.accountId);
      broadcastProjects(st.accountId);
      run.projectId = project.id;
      return {
        ok: true, action: 'open_project',
        project: { id: project.id, title: project.title, goal: project.goal },
      };
    }
    if (action === 'note_finding') {
      if (!A) return { ok: false, error: 'The window is gone; the entry was not saved.' };
      const kind = (args && args.kind === 'decision') ? 'decisions'
        : (args && args.kind === 'question') ? 'questions' : 'findings';
      const text = research.clean(args && args.text,
        kind === 'findings' ? research.MAX_FINDING_CHARS : research.MAX_ENTRY_CHARS);
      if (!text) return { ok: false, error: 'Nothing to save — give the entry some text.' };
      const projects = Array.isArray(A.projects) ? A.projects : [];
      const idx = projects.findIndex(p => p && p.id === run.projectId);
      if (idx < 0) {
        return { ok: false, error: 'No research project is open in this run. Call open_project first (the user approves the exact title and goal), or answer without saving.' };
      }
      let project = research.normalizeProject(projects[idx]);
      if (!project) return { ok: false, error: 'The open project could not be read back; open a new one.' };
      let sourceUrl = String((args && args.url) || '');
      if (kind === 'findings') {
        // Anti-fabrication: the cited page must be one this run read, and a
        // quote must occur in the text it captured.
        const check = research.findingCheck(run.readPages, args || {});
        if (!check.ok) return { ok: false, error: check.error };
        sourceUrl = check.url;
        project = research.addSource(project, { url: check.url, title: (check.page && check.page.title) || '' });
      } else if (sourceUrl) {
        project = research.addSource(project, { url: sourceUrl, title: '' });
      }
      const added = research.addEntry(project, kind, {
        text, url: sourceUrl || undefined, quote: args && args.quote,
      });
      if (!added.added) return { ok: false, error: added.error };
      projects[idx] = added.project;
      A.projects = projects;
      saveAcc(st.accountId);
      broadcastProjects(st.accountId);
      const noun = kind === 'findings' ? 'finding' : kind === 'decisions' ? 'decision' : 'open question';
      return {
        ok: true, action: 'note_finding', kind,
        note: 'Saved the ' + noun + ' to "' + added.project.title + '".',
        project: { id: added.project.id, title: added.project.title },
      };
    }
    if (action === 'screenshot') {
      if (!await requireAgentCap(run, 'vision', 'Dexerion AI asked to look at this page as an image. Vision stays on until you turn it off.')) {
        return { ok: false, error: 'Vision is off, so no screenshot was taken.' };
      }
      if (agentTabWc(run, scope) !== wc || wc.getURL() !== url || !A || siteAiOff(A, url) || !agentSiteAllowed(A, url)) {
        return {ok:false,error:'The tab changed or does not allow AI screenshots.'};
      }
      const image = await captureTabImage(wc);
      if (agentTabWc(run, scope) !== wc || wc.getURL() !== url || siteAiOff(A, url)) {
        return {ok:false,error:'The tab changed while taking a screenshot.'};
      }
      if (!image) return { ok: false, error: 'Vision could not capture this page.' };
      let title = '';
      try { title = wc.getTitle() || ''; } catch {}
      return { ok: true, action: 'screenshot', image, url: url || '', title };
    }
    if (action === 'edit_document') {
      if (!await requireAgentCap(run, 'documents', 'Dexerion AI asked to edit the latest document in this chat. Document editing stays on until you turn it off.')) {
        return { ok: false, error: 'Document editing is off, so the document was not changed.' };
      }
      const instructions = String((args && args.instructions) || '').trim();
      if (!instructions) return { ok: false, error: 'Give the document edit some instructions.' };
      const docAccount = accountForRun(run);
      if (!docAccount) return { ok: false, error: 'The window is gone; the document was not changed.' };
      const store = chatStore(st, docAccount);
      const scan = (chat) => {
        const msgs = (chat && Array.isArray(chat.messages)) ? chat.messages : [];
        for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i] && msgs[i].artifact) return msgs[i].artifact;
        return null;
      };
      let artifact = scan(store.find(run.chatId || ''));
      if (!artifact) {
        for (const chat of store.list) { artifact = scan(chat); if (artifact) break; }
      }
      if (!artifact) return { ok: false, error: 'No document has been made yet — ask for one first.' };
      run.wantsArtifact = true;
      return {
        ok: true,
        action: 'edit_document',
        result: aiArtifacts.artifactRevisionPrompt(artifact, instructions),
        summary: 'Armed document editing for "' + (artifact.title || 'the document') + '"',
      };
    }
    return { ok: false, error: 'Unknown action: ' + action };
  }
  // Batchers keyed by run: agent text streams through the same ~30ms coalescer
  // as chat sends (payload shape unchanged) and is flushed for good on the
  // run's end event.
  const agentChunkBatchers = new Map();
  // B3: the agent runner (and the ai-agent -> ai-tools -> ai-page/ai-research
  // stack under it) is created on first use, not at boot. Teardown hooks guard
  // on agentInstance so closing a window or tab never instantiates the stack;
  // a fresh runner owns no runs, so skipping those calls is equivalent.
  let agentInstance = null;
  const agentRef = () => (agentInstance || (agentInstance = aiAgent.createAgentRunner({
    streamTurn: (reqId, wireMessages, opts, onText) => ai.stream(reqId, wireMessages, onText, opts),
    dispatch: dispatchAgentAction,
    askUser: askAgentUser,
    emit: emitAgentEvent,
    onText: (run, delta, full) => {
      const st = windows.get(run.winId);
      if (!st || st.win.isDestroyed()) return;
      let batcher = agentChunkBatchers.get(run.clientReqId);
      if (!batcher) {
        batcher = makeChunkBatcher((payload) => {
          const w = windows.get(run.winId);
          if (w && !w.win.isDestroyed()) w.win.webContents.send('dex:ai-chunk', payload);
        }, run.clientReqId);
        agentChunkBatchers.set(run.clientReqId, batcher);
      }
      batcher.push(delta, full);
    },
    // Honest progress after every action: how many steps ran, how much of the
    // plan is done, and how long the run has been going.
    onProgress: (run) => {
      try {
        const steps = Array.isArray(run.plan && run.plan.steps) ? run.plan.steps : [];
        const total = steps.length;
        const done = total ? research.planProgress(run.plan) : 0;
        const elapsedMs = Math.max(0, Date.now() - (run.startedAt || Date.now()));
        const label = total
          ? 'Working… ' + done + '/' + total + ' plan steps'
          : 'Working… ' + run.steps.length + (run.steps.length === 1 ? ' step' : ' steps');
        emitAgentEvent(run, {
          type: 'progress',
          label,
          steps: run.steps.length,
          planDone: done,
          planTotal: total,
          elapsedMs,
        });
      } catch { /* progress is best effort */ }
    },
    onStop: (run) => {
      ai.cancel(run.loopReqId);
      const wc = agentTabWc(run, agentTabScope(run, true));
      if (wc) wc.executeJavaScript('window.__dexHalt = true;0').catch(() => {});
      emitAgentEvent(run, { type: 'end', halted: run.halted });
    },
  })));

  // ---------- Dexi web research ----------
  // ai-search.js owns the pipeline; these adapters give it background tabs, the
  // shared page reader and the NIM stream.
  // B3: same deferred construction as the agent runner above; the window-close
  // hook guards on searchInstance so closing a window never loads the stack.
  let searchInstance = null;
  const searchRef = () => (searchInstance || (searchInstance = aiSearch.createAiSearchRunner({
    stream: (reqId, messages, onText, opts) => ai.stream(reqId, messages, onText, opts),
    cancel: (reqId) => ai.cancel(reqId),
    fetchText: (url, opts) => fetchSearchText(url, opts),
    openTab: (winId, url) => newTab(winId, url, true),
    closeTab: (winId, tabId) => closeTab(winId, tabId),
    readPage: (winId, tabId) => readSourceTab(winId, tabId),
    emit: () => {},
  })));

  // Text fetch for the search pipeline's provider endpoints: Chromium's
  // network stack, a hard timeout, a text-only content-type gate and a 2MB
  // body cap. The pipeline's own guards (private hosts, the denylist) run
  // before this is ever called; redirects are re-checked by the caller.
  //
  // DEX_SEARCH_BASE is the e2e seam (same idea as DEX_AI_BASE): it rewrites
  // provider hostnames onto the local mock while keeping every path, so the
  // pipeline code under test is the shipped one. Production never sets it.
  const SEARCH_TEST_BASE = (() => {
    const base = String(process.env.DEX_SEARCH_BASE || '').trim().replace(/\/+$/, '');
    return /^https?:\/\//i.test(base) ? base : '';
  })();
  function mapSearchUrl(url) {
    if (!SEARCH_TEST_BASE) return String(url);
    try {
      const u = new URL(String(url));
      return SEARCH_TEST_BASE + u.pathname + u.search;
    } catch { return String(url); }
  }
  async function fetchSearchText(url, opts) {
    const o = opts || {};
    const ctl = new AbortController();
    const timeoutMs = Math.max(1000, Number(o.timeoutMs) || aiSearchRead.FETCH_TIMEOUT_MS);
    const timer = setTimeout(() => { try { ctl.abort(); } catch {} }, timeoutMs);
    const forward = () => { try { ctl.abort(); } catch {} };
    try { if (o.signal) o.signal.addEventListener('abort', forward, { once: true }); } catch {}
    try {
      const res = await net.fetch(mapSearchUrl(url), {
        method: 'GET',
        redirect: 'follow',
        cache: 'no-store',
        signal: ctl.signal,
        headers: {
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/rss+xml;q=0.9,application/atom+xml;q=0.9,application/json;q=0.8,*/*;q=0.5',
        },
      });
      const contentType = String(res.headers.get('content-type') || '');
      const finalUrl = res.url || String(url);
      if (!res.ok) return { ok: false, status: res.status, url: finalUrl, contentType, error: 'HTTP ' + res.status };
      if (!aiSearchRead.isTextType(contentType)) {
        return { ok: false, status: res.status, url: finalUrl, contentType, error: 'Not a text page.' };
      }
      let text = '';
      try {
        const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
        if (reader) {
          const chunks = [];
          let total = 0;
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value && value.byteLength) { chunks.push(value); total += value.byteLength; }
            if (total >= aiSearchRead.MAX_BODY_BYTES) { try { await reader.cancel(); } catch {} break; }
          }
          const merged = new Uint8Array(Math.min(total, aiSearchRead.MAX_BODY_BYTES));
          let offset = 0;
          for (const chunk of chunks) {
            if (offset >= merged.length) break;
            const slice = chunk.subarray(0, merged.length - offset);
            merged.set(slice, offset);
            offset += slice.byteLength;
          }
          text = new TextDecoder('utf-8').decode(merged);
        } else {
          text = await res.text();
        }
      } catch { text = ''; }
      return { ok: true, status: res.status, url: finalUrl, contentType, text: text.slice(0, aiSearchRead.MAX_BODY_BYTES) };
    } catch (err) {
      const aborted = err && (err.name === 'AbortError' || /abort/i.test(String(err.message || '')));
      return { ok: false, url: String(url), contentType: '', error: aborted ? 'Timed out.' : String((err && err.message) || err) };
    } finally {
      clearTimeout(timer);
      try { if (o.signal) o.signal.removeEventListener('abort', forward); } catch {}
    }
  }

  // Binary image fetch for generation-time site research. Same Chromium
  // network stack and test-base remap as fetchSearchText, but the shared URL
  // guard runs here too (before AND after redirects), only four raster types
  // are accepted, and the body is cut off hard at the per-image byte cap.
  // The pure site-research-assets module applies the same budget again.
  async function fetchSiteAssetBinary(url, opts) {
    const o = opts || {};
    const check = aiSearchRead.checkFetchUrl(url);
    if (!check.ok) return { ok: false, url: String(url || ''), contentType: '', error: check.error };
    const ctl = new AbortController();
    const timeoutMs = Math.max(1000, Number(o.timeoutMs) || siteResearchAssets.ASSET_FETCH_TIMEOUT_MS);
    const maxBytes = Math.max(1024, Number(o.maxBytes) || siteResearchAssets.MAX_ASSET_RAW_BYTES);
    const timer = setTimeout(() => { try { ctl.abort(); } catch {} }, timeoutMs);
    const forward = () => { try { ctl.abort(); } catch {} };
    try { if (o.signal) o.signal.addEventListener('abort', forward, { once: true }); } catch {}
    try {
      const res = await net.fetch(mapSearchUrl(check.url), {
        method: 'GET',
        redirect: 'follow',
        cache: 'no-store',
        signal: ctl.signal,
        headers: { accept: 'image/png,image/jpeg,image/webp,image/gif;q=0.9,*/*;q=0.1' },
      });
      const contentType = String(res.headers.get('content-type') || '');
      const finalUrl = res.url || check.url;
      const finalCheck = aiSearchRead.checkFetchUrl(finalUrl);
      if (!finalCheck.ok) return { ok: false, url: finalUrl, contentType, error: finalCheck.error };
      if (!res.ok) return { ok: false, status: res.status, url: finalUrl, contentType, error: 'HTTP ' + res.status };
      const type = contentType.split(';')[0].trim().toLowerCase();
      if (!siteResearchAssets.isAllowedImageType(type)) {
        return { ok: false, status: res.status, url: finalUrl, contentType, error: 'Only PNG, JPEG, WebP and GIF images are allowed.' };
      }
      const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
      if (!reader) return { ok: false, url: finalUrl, contentType, error: 'No image body was returned.' };
      const chunks = [];
      let total = 0;
      let tooBig = false;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength) {
          chunks.push(value);
          total += value.byteLength;
          if (total > maxBytes) { tooBig = true; try { await reader.cancel(); } catch {} break; }
        }
      }
      if (tooBig) return { ok: false, url: finalUrl, contentType, error: 'Image exceeds the per-image byte cap.' };
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        if (offset >= bytes.length) break;
        const slice = chunk.subarray(0, bytes.length - offset);
        bytes.set(slice, offset);
        offset += slice.byteLength;
      }
      return { ok: true, status: res.status, url: finalUrl, contentType, bytes };
    } catch (err) {
      const aborted = err && (err.name === 'AbortError' || /abort/i.test(String(err.message || '')));
      return { ok: false, url: String(url), contentType: '', error: aborted ? 'Timed out.' : String((err && err.message) || err) };
    } finally {
      clearTimeout(timer);
      try { if (o.signal) o.signal.removeEventListener('abort', forward); } catch {}
    }
  }

  function workTabContents(winId, tabId) {
    const st = windows.get(winId);
    const t = st && st.tabs.get(tabId);
    const wc = t && t.view && t.view.webContents;
    return wc && !wc.isDestroyed() ? wc : null;
  }

  function execInTab(wc, code, ms) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => { if (settled) return; settled = true; resolve(value); };
      try { wc.executeJavaScript(code).then(finish).catch(() => finish(null)); } catch { finish(null); }
      setTimeout(() => finish(null), Math.max(1000, Number(ms) || 8000)).unref?.();
    });
  }

  function waitForTabLoad(wc, ms) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        try { wc.removeListener('did-finish-load', finish); } catch {}
        try { wc.removeListener('did-fail-load', onFail); } catch {}
        resolve();
      };
      const onFail = (event, code, desc, url, isMainFrame) => { if (isMainFrame !== false) finish(); };
      try {
        if (!wc.isLoading()) { finish(); return; }
        wc.once('did-finish-load', finish);
        wc.on('did-fail-load', onFail);
        setTimeout(finish, Math.max(2000, Number(ms) || 12000)).unref?.();
      } catch { finish(); }
    });
  }

  async function readSourceTab(winId, tabId) {
    const wc = workTabContents(winId, tabId);
    if (!wc) throw new Error('The source tab closed.');
    await waitForTabLoad(wc, 12000);
    await new Promise(r => setTimeout(r, 450));
    if (wc.isDestroyed()) throw new Error('The source tab closed.');
    const snap = await execInTab(wc, aiPage.snapshotScript(), 8000);
    if (!snap || snap.ok === false) throw new Error('The page could not be read.');
    return { title: snap.title, url: snap.url, text: String(snap.text || snap.fullText || '') };
  }

  // The tier is a preference, never a model name — the scout owns the model.
  ipcMain.handle('dex:ai-difficulty-get', (e) => {
    const { A } = Aof(e);
    return { difficulty: difficultyOf(A) };
  });
  ipcMain.handle('dex:ai-difficulty-set', (e, value) => {
    const { st, A } = Aof(e);
    const next = AI_DIFFICULTIES.includes(String(value || '')) ? String(value) : 'medium';
    A.aiDifficulty = next;
    saveAcc(st.accountId);
    // Effort is the default chooser: changing it drops any manual model pin
    // so the scout's Nemotron pick for this tier takes over immediately.
    try { ai.save({ pinned: '' }); } catch {}
    return { difficulty: next, model: ai.status(next).model };
  });
  ipcMain.handle('dex:ai-agent-get', (e) => {
    const { A } = Aof(e);
    return agentPrefs(A);
  });
  ipcMain.handle('dex:ai-agent-set', (e, patch) => {
    const { st, A } = Aof(e);
    const cur = agentPrefs(A);
    const p = (patch && typeof patch === 'object') ? patch : {};
    const nextAgent = p.agent === undefined ? cur.agent : Boolean(p.agent);
    A.aiAgent = {
      agent: nextAgent,
      agentMaxSteps: p.agentMaxSteps === undefined ? cur.agentMaxSteps
        : Math.max(1, Math.min(200, parseInt(p.agentMaxSteps, 10) || 25)),
      agentAllowlistOn: p.agentAllowlistOn === undefined ? cur.agentAllowlistOn : Boolean(p.agentAllowlistOn),
      agentSites: p.agentSites === undefined ? cur.agentSites
        : (Array.isArray(p.agentSites) ? p.agentSites.map(s => String(s).slice(0, 200)).slice(0, 200) : []),
      agentMacros: p.agentMacros === undefined ? cur.agentMacros : Boolean(p.agentMacros),
      agentCrossTab: p.agentCrossTab === undefined ? cur.agentCrossTab : Boolean(p.agentCrossTab),
    };
    setAiCap(A, 'agent', nextAgent);
    saveAcc(st.accountId);
    broadcastCaps(st.accountId);
    return A.aiAgent;
  });
  ipcMain.handle('dex:ai-ui-get', (e) => {
    const { A } = Aof(e);
    return aiUiPrefs(A);
  });
  ipcMain.handle('dex:ai-ui-set', (e, patch) => {
    const { st, A } = Aof(e);
    const cur = aiUiPrefs(A);
    const p = (patch && typeof patch === 'object') ? patch : {};
    const nextLayout = String(p.aiLayout || '');
    const rawW = Number(p.width);
    const setsWidth = p.width != null && Number.isFinite(rawW);
    const width = setsWidth ? Math.max(AI_SIDEBAR_MIN_W, Math.min(AI_SIDEBAR_MAX_W, Math.round(rawW))) : cur.width;
    const savedWidth = setsWidth ? { width, widthSizeVersion: 3 }
      : { width: A.aiUi?.width, widthSizeVersion: A.aiUi?.widthSizeVersion };
    A.aiUi = {
      showUsage: p.showUsage === undefined ? cur.showUsage : Boolean(p.showUsage),
      aiLayout: p.aiLayout === undefined ? cur.aiLayout : (nextLayout === 'b' || nextLayout === 'c' ? nextLayout : 'a'),
      ...savedWidth,
      saveChats: p.saveChats === undefined ? cur.saveChats : Boolean(p.saveChats),
      // Plan review for agent runs: off by default, one toggle to switch on.
      agentPlanFirst: p.agentPlanFirst === undefined ? cur.agentPlanFirst : Boolean(p.agentPlanFirst),
    };
    // Live page-view resize while the handle is dragged; the value is clamped
    // above so a stray pointer position cannot break the layout.
    if (width !== cur.width) layout(st.id);
    saveAcc(st.accountId);
    return aiUiPrefs(A);
  });
  ipcMain.handle('dex:ai-agent-run', async (e, { reqId, chatId, messages, pageContext, planFirst } = {}) => {
    const { st, A } = Aof(e);
    const sender = e.sender;
    const clientReqId = String(reqId || Date.now());
    if (sender.isDestroyed()) return { ok: false, reqId: clientReqId };
    if (!aiCaps(A).agent) {
      return { ok: false, reqId: clientReqId, error: 'Agent mode is off. Turn on the lightning button first.' };
    }
    if (st.agentRunId) agentRef().stopRun(st.agentRunId, 'a newer run replaced this one');
    const t = st.tabs.get(st.active);
    const wc = t && t.view && t.view.webContents;
    let url = '';
    try { url = (wc && !wc.isDestroyed() && wc.getURL()) || (t && t.url) || ''; }
    catch { url = (t && t.url) || ''; }
    if (!wc || wc.isDestroyed() || !t) return { ok: false, reqId: clientReqId, error: 'No active tab to act on.' };
    if (aiPage.isUnreadable(url)) {
      return { ok: false, reqId: clientReqId, error: 'Acting needs a normal http(s) page or the Dexerion new tab — this one (' + (url || 'unknown') + ') is off limits.' };
    }
    if (siteAiOff(A, url)) {
      return { ok: false, reqId: clientReqId, error: 'Dexerion AI is off for ' + siteHost(url) + '. Turn it back on in Assistant settings.' };
    }
    if (!agentSiteAllowed(A, url)) {
      return { ok: false, reqId: clientReqId, error: 'Acting is limited to your allowed sites, and this page is not on the list. Add it in Dexerion AI → Settings → Acting on pages.' };
    }
    const safeMessages = Array.isArray(messages) ? messages.filter(m => m?.model !== 'dexi-local').slice(-80) : [];
    if (!Array.isArray(A.memory)) A.memory = [];
    // A previous stop leaves window.__dexHalt set in this document, and every
    // page action would instantly refuse with a user-stopped error. scAI's
    // guard re-injection resets its flag on every start — do the same here
    // (a navigation wipes page state anyway; this covers the same-document
    // case). Best effort: never blocks the run.
    try { await execTimeout(wc.executeJavaScript('window.__dexHalt = false;0'), 5000, 'halt reset timed out'); } catch {}
    // Page + search context ride on a copy of the last user message for the
    // model only — the stored chat and the memory learner see the original.
    const history = injectContexts(safeMessages, pageContext);
    const lastUser = [...safeMessages].reverse().find(x => x && x.role === 'user' && String(x.text || '').trim());
    const run = agentRef().startRun({ tabId: t.id, winId: st.id, url, settings: agentPrefs(A), memory: A.memory, history });
    run.clientReqId = clientReqId;
    run.chatId = String(chatId || '');
    run.actWinId = st.id;
    run.accountId = st.accountId;
    // Plan review is the person's choice: the sidebar passes it per run. A
    // deliverable request also makes the run's final text eligible to become an
    // artifact card, exactly like a chat reply.
    run.planFirst = Boolean(planFirst);
    run.wantsArtifact = aiRouter.wantsArtifactText(String((lastUser && lastUser.text) || ''));
    st.agentRunId = run.id;
    // Mission record: the goal is the user's own last message. Live events
    // mirror steps/plan/approvals into it; it survives the session so the
    // sidebar can inspect and delete past runs.
    if (!Array.isArray(A.missions)) A.missions = [];
    const mission = {
      id: run.id,
      chatId: String(chatId || ''),
      goal: String((lastUser && lastUser.text) || 'Task').replace(/\s+/g, ' ').trim().slice(0, 200),
      url: String(url || '').slice(0, 2048),
      host: recipeHost(url),
      status: 'running',
      startedAt: Date.now(),
      endedAt: 0,
      steps: [],
      plan: null,
      approvals: [],
      result: '',
    };
    A.missions.unshift(mission);
    A.missions = A.missions.slice(0, 50);
    saveAcc(st.accountId);
    broadcastMissions(st.accountId);
    liveMissions.set(run.id, { accountId: st.accountId });
    try {
      emitAgentEvent(run, { type: 'start', tabId: t.id, url });
      const out = await agentRef().runLoop(run);
      mission.status = out.halted ? 'cancelled' : 'done';
      mission.result = String(out.text || '').slice(0, 8000);
      mission.endedAt = Date.now();
      if (out.plan) mission.plan = missionPlan(out.plan);
      saveAcc(st.accountId);
      broadcastMissions(st.accountId);
      if (out.ok && !out.halted && out.text) {
        const accountId = st.accountId;
        const rev = memRevs.get(accountId) || 0;
        setImmediate(() => learnFromExchange(accountId, safeMessages, out.text, rev).catch(() => {}));
      }
      // The reply carries everything the renderer reads (artifact card,
      // warnings, continuation). Mapping it inline here dropped those fields,
      // so agent cards and the Continue chip never appeared even though the
      // loop returned them — hence the shared, tested mapper.
      return aiAgent.agentReplyFrom(clientReqId, out);
    } catch (err) {
      mission.status = 'failed';
      mission.result = String(err && err.message || err).slice(0, 4000);
      mission.endedAt = Date.now();
      saveAcc(st.accountId);
      broadcastMissions(st.accountId);
      return { ok: false, reqId: clientReqId, error: String(err && err.message || err) };
    } finally {
      liveMissions.delete(run.id);
      agentRef().endRun(run.id);
      if (st.agentRunId === run.id) st.agentRunId = null;
    }
  });
  ipcMain.handle('dex:ai-agent-stop', (e, runId) => {
    needChrome(e);
    const run = runId ? agentRef().getRun(runId) : null;
    if (run) { agentRef().stopRun(run.id, 'stopped'); return true; }
    return false;
  });
  ipcMain.handle('dex:ai-agent-pause', (e, runId) => {
    const { st } = needChrome(e);
    const ok = agentRef().setPaused(runId, true);
    if (ok) markMissionStatus(st.accountId, runId, 'paused');
    return ok;
  });
  ipcMain.handle('dex:ai-agent-resume', (e, runId) => {
    const { st } = needChrome(e);
    const ok = agentRef().setPaused(runId, false);
    if (ok) markMissionStatus(st.accountId, runId, 'running');
    return ok;
  });
  ipcMain.handle('dex:ai-agent-ping', (e, runId) => {
    needChrome(e);
    return agentRef().ping(runId);
  });
  ipcMain.handle('dex:ai-agent-answer', (e, { runId, askId, ok, text } = {}) => {
    needChrome(e);
    // A free-text answer (the ask_user tool) rides the same channel as a
    // yes/no decision; an empty string counts as "no answer".
    if (typeof text === 'string') return agentRef().answerAsk(runId, askId, text.trim().slice(0, 2000));
    return agentRef().answerAsk(runId, askId, ok);
  });
  // ---------- Assistant missions (inspect + delete past agent runs) ---------
  // The status flip on pause/resume lives here (not in emitAgentEvent), so a
  // paused mission reads as paused even if the panel is closed mid-run.
  function markMissionStatus(accountId, runId, status) {
    const A = accData(accountId);
    const m = (Array.isArray(A.missions) ? A.missions : []).find(x => x && x.id === String(runId || ''));
    if (!m) return false;
    m.status = status;
    saveAcc(accountId);
    broadcastMissions(accountId);
    return true;
  }
  ipcMain.handle('dex:ai-missions-list', (e) => {
    const { st } = needChrome(e);
    return missionsPublic(st.accountId);
  });
  ipcMain.handle('dex:ai-mission-get', (e, id) => {
    const { st } = needChrome(e);
    return missionDetail(st.accountId, id);
  });
  ipcMain.handle('dex:ai-mission-delete', (e, id) => {
    const { st, A } = Aof(e);
    const cid = String(id || '');
    A.missions = A.missions.filter(m => !m || String(m.id) !== cid);
    saveAcc(st.accountId);
    broadcastMissions(st.accountId);
    return missionsPublic(st.accountId);
  });
  ipcMain.handle('dex:ai-missions-clear', (e) => {
    const { st, A } = Aof(e);
    // Clear finished work only; live runs (running/paused) stay.
    A.missions = A.missions.filter(m => m && (m.status === 'running' || m.status === 'paused'));
    saveAcc(st.accountId);
    broadcastMissions(st.accountId);
    return missionsPublic(st.accountId);
  });
  // ---------- Research projects (inspect + delete; creation via the tool) ---
  ipcMain.handle('dex:ai-projects-list', (e) => {
    const { st } = needChrome(e);
    return projectsPublic(st.accountId);
  });
  ipcMain.handle('dex:ai-project-get', (e, id) => {
    const { st } = needChrome(e);
    return projectDetail(st.accountId, id);
  });
  ipcMain.handle('dex:ai-project-delete', (e, id) => {
    const { st, A } = Aof(e);
    const cid = String(id || '');
    A.projects = A.projects.filter(p => !p || String(p.id) !== cid);
    saveAcc(st.accountId);
    broadcastProjects(st.accountId);
    return true;
  });
  // ---------- Agent recipes (scAI macros): saved runs, replayed model-free.
  // Origin-scoped: a click path recorded on one site is meaningless on
  // another. Tier-3 confirmation still applies on replay.
  function recipeHost(url) {
    try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
  }
  ipcMain.handle('dex:ai-recipe-list', (e) => {
    const { A } = Aof(e);
    return A.recipes;
  });
  ipcMain.handle('dex:ai-recipe-save', (e, recipe) => {
    const { st, A } = Aof(e);
    const r = (recipe && typeof recipe === 'object') ? recipe : {};
    const srcSteps = Array.isArray(r.steps) ? r.steps : [];
    const rec = {
      id: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: String(r.name || 'Untitled recipe').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled recipe',
      origin: String(r.origin || '').slice(0, 200),
      startUrl: String(r.startUrl || '').slice(0, 2048),
      // Re-attach args through a JSON round trip (drops anything odd).
      steps: srcSteps.filter(s => s && typeof s.name === 'string').slice(0, 100).map(s => ({
        name: String(s.name).slice(0, 40),
        args: safeRecipeArgs(s.args),
      })),
      savedAt: Date.now(),
    };
    A.recipes.unshift(rec);
    A.recipes = A.recipes.slice(0, 60);
    saveAcc(st.accountId);
    return rec;
  });
  function safeRecipeArgs(args) {
    if (!args || typeof args !== 'object') return {};
    try {
      const clean = JSON.parse(JSON.stringify(args));
      return (clean && typeof clean === 'object' && !Array.isArray(clean)) ? clean : {};
    } catch { return {}; }
  }
  ipcMain.handle('dex:ai-recipe-delete', (e, id) => {
    const { st, A } = Aof(e);
    A.recipes = A.recipes.filter(r => r && r.id !== String(id || ''));
    saveAcc(st.accountId);
    return A.recipes;
  });
  ipcMain.handle('dex:ai-agent-replay', async (e, { reqId, messages, recipeId } = {}) => {
    const { st, A } = Aof(e);
    const sender = e.sender;
    const clientReqId = String(reqId || Date.now());
    if (sender.isDestroyed()) return { ok: false, reqId: clientReqId };
    const recipe = A.recipes.find(r => r && r.id === String(recipeId || ''));
    if (!recipe) return { ok: false, reqId: clientReqId, error: 'Recipe not found.' };
    if (st.agentRunId) agentRef().stopRun(st.agentRunId, 'a newer run replaced this one');
    const t = st.tabs.get(st.active);
    const wc = t && t.view && t.view.webContents;
    let url = '';
    try { url = (wc && !wc.isDestroyed() && wc.getURL()) || (t && t.url) || ''; }
    catch { url = (t && t.url) || ''; }
    if (!wc || wc.isDestroyed() || !t) return { ok: false, reqId: clientReqId, error: 'No active tab to act on.' };
    if (aiPage.isUnreadable(url)) {
      return { ok: false, reqId: clientReqId, error: 'Replaying needs a normal http(s) page or the Dexerion new tab — this one (' + (url || 'unknown') + ') is off limits.' };
    }
    if (!agentSiteAllowed(A, url)) {
      return { ok: false, reqId: clientReqId, error: 'Acting is limited to your allowed sites, and this page is not on the list.' };
    }
    if (recipe.origin && recipeHost(url) !== recipe.origin) {
      return { ok: false, reqId: clientReqId, error: 'This recipe was recorded on ' + recipe.origin + ' — open that site first.' };
    }
    const run = agentRef().startRun({ tabId: t.id, winId: st.id, url, settings: agentPrefs(A), memory: [], history: [] });
    run.actWinId = st.id;
    run.accountId = st.accountId;
    run.clientReqId = clientReqId;
    st.agentRunId = run.id;
    void messages;
    try {
      emitAgentEvent(run, { type: 'start', tabId: t.id, url });
      const out = await agentRef().replayRun(run, recipe.steps);
      return { ok: true, reqId: clientReqId, text: 'Replayed "' + recipe.name + '" — ' + out.text, steps: out.steps, halted: out.halted };
    } catch (err) {
      return { ok: false, reqId: clientReqId, error: String(err && err.message || err) };
    } finally {
      agentRef().endRun(run.id);
      if (st.agentRunId === run.id) st.agentRunId = null;
    }
  });
  // Every explicit memory write bumps the per-account revision so a
  // background learn racing it can stand down instead of clobbering.
  const memRevs = new Map();
  function memBump(accountId) {
    memRevs.set(accountId, (memRevs.get(accountId) || 0) + 1);
  }
  // ---------- Dexerion Assistant memory (per account, persisted) ----------
  function broadcastMemory(accountId, memory) {
    for (const st of windows.values()) {
      if (st.accountId === accountId && !st.win.isDestroyed()) {
        try { st.win.webContents.send('dex:ai-memory-updated', memory); } catch {}
      }
    }
  }
  // Distill + apply what the assistant learned on its own. Best effort:
  // failures never surface — the user just sees no new memories.
  async function learnFromExchange(accountId, safeMessages, replyText, rev) {
    const A = accData(accountId);
    if (!Array.isArray(A.memory)) A.memory = [];
    const { add, forget } = await ai.extractMemory(safeMessages, replyText, A.memory);
    if ((memRevs.get(accountId) || 0) !== rev) return; // an explicit write won the race: stand down
    let changed = false;
    for (const q of forget) {
      const before = A.memory.length;
      A.memory = ai.removeMemory(A.memory, q).list;
      if (A.memory.length !== before) changed = true;
    }
    for (const fact of add) {
      const res = ai.addMemory(A.memory, fact);
      A.memory = res.list;
      if (res.added) changed = true;
    }
    if (changed) {
      saveAcc(accountId);
      broadcastMemory(accountId, A.memory);
    }
  }
  ipcMain.handle('dex:ai-memory-list', (e) => {
    const { A } = Aof(e);
    if (!Array.isArray(A.memory)) A.memory = [];
    return A.memory;
  });
  ipcMain.handle('dex:ai-memory-add', (e, text) => {
    const { st, A } = Aof(e);
    if (!Array.isArray(A.memory)) A.memory = [];
    const { list, added, reason } = ai.addMemory(A.memory, String(text || ''));
    A.memory = list;
    saveAcc(st.accountId);
    memBump(st.accountId);
    broadcastMemory(st.accountId, A.memory);
    return { added, reason, memory: A.memory };
  });
  ipcMain.handle('dex:ai-memory-delete', (e, id) => {
    const { st, A } = Aof(e);
    if (!Array.isArray(A.memory)) A.memory = [];
    const cid = String(id || '');
    A.memory = A.memory.filter(f => f && f.id !== cid);
    saveAcc(st.accountId);
    memBump(st.accountId);
    broadcastMemory(st.accountId, A.memory);
    return A.memory;
  });
  ipcMain.handle('dex:ai-memory-clear', (e) => {
    const { st, A } = Aof(e);
    A.memory = [];
    saveAcc(st.accountId);
    memBump(st.accountId);
    broadcastMemory(st.accountId, A.memory);
    return true;
  });

  // Process a file for AI analysis (PDF, text, code files, images)
  ipcMain.handle('dex:ai-process-file', async (e, { fileData, fileName, fileType } = {}) => {
    const { st, A } = Aof(e);
    try {
      let result;
      if (fileType === 'application/pdf') {
        const { extractPdfAttachment } = require('./ai-pdf-attachment');
        result = { type: 'pdf', ...await extractPdfAttachment(e.sender, fileData) };
      } else if (fileType.startsWith('text/') || isCodeFile(fileName)) {
        const text = Buffer.from(fileData, 'base64').toString('utf8');
        result = { type: 'text', text };
      } else if (fileType.startsWith('image/')) {
        // For images, return the base64 data for the model
        result = { type: 'image', data: fileData };
      } else {
        result = { type: 'unknown', error: 'Unsupported file type' };
      }
      return { ok: true, ...result, name: fileName };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  require('./task-reference-ipc').registerTaskReferences({
    ipcMain, chromeSender, isShell: isTabReadShell, getAccountMeta,
    accountDir: id => profile.accountDir(id), getTasks: id => accData(id).tasks,
    writeJsonAtomic: require('./profile').writeJsonAtomic, newTab,
  });

  // ---------- Tasks (per account, persisted) ----------
  // Additive feature with its own IPC + reminder scheduler. The pomodoro
  // engine, rail-collapse logic and timer rendering are untouched.
  function ensureTasks(A) {
    if (!A) return [];
    if (!Array.isArray(A.tasks)) A.tasks = [];
    A.tasks = tasks.sanitizeList(A.tasks);
    return A.tasks;
  }
  function tasksPublic(accountId) {
    try { return tasks.sortTasks(ensureTasks(accData(accountId))); }
    catch { return []; }
  }
  function broadcastTasks(accountId) {
    const list = tasksPublic(accountId);
    for (const st of windows.values()) {
      if (st.accountId !== accountId || st.win.isDestroyed()) continue;
      try { st.win.webContents.send('dex:tasks-updated', list); } catch {}
      // Normal New Tabs refresh through their existing account-scoped read.
      // Send no task data to child views, especially across a navigation race.
      if (st.private || st.preview) continue;
      for (const tab of st.tabs.values()) {
        if (!/^dexerion:\/\/newtab(?:[/?#]|$)/i.test(tab.url)) continue;
        const wc = tab.view?.webContents;
        if (!wc || wc.isDestroyed() || !/^dexerion:\/\/newtab(?:[/?#]|$)/i.test(wc.getURL())) continue;
        try { wc.send('dex:tasks-changed'); } catch {}
      }
    }
  }
  function addTask(list, input) {
    const t = tasks.makeTask(input || {});
    list.push(t);
    return t;
  }
  function toggleTask(list, id, done) {
    const t = list.find((x) => x && x.id === String(id || ''));
    if (!t) throw new Error('Task not found.');
    t.done = done === undefined ? !t.done : Boolean(done);
    t.doneAt = t.done ? Date.now() : 0;
    return t;
  }
  function taskChanged(accountId) {
    broadcastTasks(accountId);
    armTaskHeartbeat(); // task changed: the near-due answer may have changed
  }
  // Directly requested Dexi actions use the existing Tasks model. This is
  // main-only, not an IPC channel or an AI tool; use the trusted window's account.
  function dexiTasks(accountId, action, input) {
    if (typeof accountId !== 'string' || !getAccountMeta(accountId)) throw new Error('Unknown account.');
    if (!['list', 'add', 'add-many', 'complete', 'reopen'].includes(action)) throw new Error('Unsupported task action.');
    const A = accData(accountId);
    if (action === 'list') return tasks.sortTasks(A.tasks);
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid task details.');

    // Work on a detached list. The chat should not claim a write succeeded,
    // or update the rail, until the account's task file is replaced atomically.
    const list = tasks.sanitizeList(A.tasks);
    let task;
    const addOne = details => {
      const { title, date, time, notes, priority } = details || {};
      if (typeof title !== 'string' || typeof date !== 'string' ||
          [time, notes, priority].some(v => v !== undefined && typeof v !== 'string')) {
        throw new Error('Invalid task details.');
      }
      return addTask(list, { title, date, time, notes, priority });
    };
    if (action === 'add') task = addOne(input);
    else if (action === 'add-many') {
      if (!Array.isArray(input.items) || input.items.length < 2 || input.items.length > nativeTaskBatch.MAX_TASKS)
        throw new Error('Invalid task batch.');
      task = input.items.map(addOne);
    } else {
      if (typeof input.id !== 'string' || !input.id) throw new Error('Task not found.');
      task = toggleTask(list, input.id, action === 'complete');
    }
    if (!profile.saveTasks(accountId, list)) throw new Error('Could not save the task change.');
    A.tasks = list;
    taskChanged(accountId);
    return Array.isArray(task) ? task.map(row => ({ ...row })) : { ...task };
  }
  ipcMain.handle('dex:tasks-list', (e) => {
    const { st } = needChrome(e);
    return tasksPublic(st.accountId);
  });
  // A manual edit is also an explicit save. Commit only tasks.json, not
  // every account store; never show a change that could not be written.
  function editSidebarTasks(e, change) {
    const { st, A } = Aof(e);
    const draft = tasks.sanitizeList(A.tasks);
    const next = change(draft) || draft;
    if (!profile.saveTasks(st.accountId, next)) throw new Error('Could not save the task change. Your previous tasks were kept.');
    A.tasks = next;
    taskChanged(st.accountId);
    return tasks.sortTasks(next);
  }
  ipcMain.handle('dex:tasks-add', (e, input) => editSidebarTasks(e, list => { addTask(list, input); }));
  ipcMain.handle('dex:tasks-toggle', (e, id, done) => editSidebarTasks(e, list => { toggleTask(list, id, done); }));
  ipcMain.handle('dex:tasks-delete', (e, id) => editSidebarTasks(e, list => {
    const next = list.filter(x => x.id !== String(id || ''));
    if (next.length === list.length) throw new Error('Task not found.');
    return next;
  }));
  ipcMain.handle('dex:tasks-clear-done', e => editSidebarTasks(e, list => list.filter(x => !x.done)));
  // Reminder flags mean that the OS accepted a notice, not just that show()
  // was called. Retry a refusal or an absent acknowledgement at a bounded
  // rate, without issuing concurrent notices for the same account/task/phase.
  const REMINDER_ACK_MS = 30000;
  const REMINDER_RETRY_MS = 120000;
  const linuxTaskNotice = process.platform === 'linux'
    ? require('./linux-task-notification').createNotifier({ app }) : null;
  const reminderAttempts = new Map();
  const sameReminderTask = (task, attempt) => task && !task.done && task.id === attempt.id &&
    task.createdAt === attempt.createdAt && task.dueMs === attempt.dueMs;

  function forgetReminder(attempts, key) {
    attempts.get(key)?.release?.();
    attempts.delete(key);
  }

  function saveShownReminders(accountId, attempts) {
    if (reminderAttempts.get(accountId) !== attempts || !getAccountMeta(accountId)) return;
    const now = performance.now();
    const ready = [...attempts].filter(([, row]) => row.state === 'shown' && row.retryAt <= now);
    if (!ready.length) return;
    const defer = () => { for (const [, row] of ready) row.retryAt = now + REMINDER_RETRY_MS; };
    try {
      // ensureTasks and any peer edit may have replaced the former array and
      // every row in it. Only modify the current, matching task and its flag.
      const A = accData(accountId);
      const next = A.tasks.slice();
      const byId = new Map(next.map((task, index) => [task.id, index]));
      const saved = [];
      for (const [key, row] of ready) {
        const index = byId.get(row.id);
        if (!sameReminderTask(next[index], row) || next[index][row.flag]) { forgetReminder(attempts, key); continue; }
        next[index] = { ...next[index], [row.flag]: true };
        saved.push(key);
      }
      if (!saved.length) return;
      if (!profile.saveTasks(accountId, next)) { defer(); return; }
      A.tasks = next;
      for (const key of saved) forgetReminder(attempts, key);
    } catch { defer(); }
  }

  function notifyTask(accountId, task, kind, attempts) {
    const { id, createdAt, dueMs } = task;
    const flag = kind === 'pre' ? 'remindedPre' : 'remindedDue';
    const key = JSON.stringify([id, createdAt, dueMs, kind]);
    const prior = attempts.get(key);
    if (prior && (prior.state !== 'retry' || performance.now() < prior.retryAt)) return;
    const attempt = { id, createdAt, dueMs, kind, flag, state: 'pending', retryAt: 0 };
    attempts.set(key, attempt);
    let notification, cancelWorker;
    let starting = true;
    const live = () => attempts.get(key) === attempt && attempt.state === 'pending';
    const boundTask = () => getAccountMeta(accountId) &&
      accData(accountId).tasks.find(row => sameReminderTask(row, attempt));
    const release = () => {
      cancelWorker?.();
      cancelWorker = null;
      notification?.removeListener('show', shown);
      notification?.removeListener('failed', failed);
      notification = null;
    };
    function failed() {
      if (!live() && !(attempts.get(key) === attempt && attempt.state === 'queued')) return;
      release();
      attempt.state = 'retry';
      attempt.retryAt = performance.now() + REMINDER_RETRY_MS;
    }
    function shown() {
      if (!live()) return;
      try {
        const current = boundTask();
        // Wall time can be corrected while a toast is in flight. A receipt
        // outside this still-current phase or monotonic window cannot settle it.
        if (performance.now() >= attempt.retryAt || tasks.reminderKind(current, Date.now()) !== kind) {
          failed();
          return;
        }
      } catch { failed(); return; }
      release();
      attempt.state = 'shown';
      attempt.retryAt = 0;
      // Synchronous OS replies from the sweep share a single Tasks file write.
      // Asynchronous replies re-resolve the owned task before committing.
      if (!starting) saveShownReminders(accountId, attempts);
    }
    attempt.release = release;
    attempt.fail = failed;
    if (linuxTaskNotice) {
      starting = false;
      attempt.state = 'queued';
      cancelWorker = linuxTaskNotice(() => {
        if (attempts.get(key) !== attempt || attempt.state !== 'queued') return null;
        const current = boundTask();
        if (tasks.reminderKind(current, Date.now()) !== kind) {
          forgetReminder(attempts, key);
          return null;
        }
        attempt.state = 'pending';
        attempt.retryAt = performance.now() + REMINDER_ACK_MS;
        return { kind, body: current.title.slice(0, 200) };
      }, accepted => { if (accepted) shown(); else failed(); });
      if (!cancelWorker) forgetReminder(attempts, key); // bounded capacity; next sweep can try
      return;
    }
    try {
      notification = new Notification({
        title: kind === 'due' ? 'Dexerion Tasks — due now' : 'Dexerion Tasks — due in 30 minutes',
        body: task.title.slice(0, 200),
      });
      notification.once('show', shown);
      notification.once('failed', failed);
      // A prior account or OS call may have taken time inside this sweep.
      // Give each actual delivery its own monotonic acknowledgement window.
      attempt.retryAt = performance.now() + REMINDER_ACK_MS;
      notification.show();
    } catch { failed(); }
    finally { starting = false; }
  }
  function checkTaskReminders() {
    const now = Date.now();
    for (const [id, attempts] of reminderAttempts) {
      if (getAccountMeta(id)) continue;
      for (const key of attempts.keys()) forgetReminder(attempts, key);
      reminderAttempts.delete(id);
    }
    for (const m of listAccounts()) {
      const id = m?.id;
      if (!id) continue;
      let A;
      try { A = accData(id); } catch { continue; }
      const list = ensureTasks(A);
      let attempts = reminderAttempts.get(id);
      for (const task of list) {
        const kind = tasks.reminderKind(task, now);
        if (!kind) continue;
        if (!attempts) reminderAttempts.set(id, attempts = new Map());
        notifyTask(id, task, kind, attempts);
      }
      if (!attempts) continue;
      saveShownReminders(id, attempts);
      // Drop obsolete records, or an unacknowledged pre-notice that can no
      // longer be retried. A due notice still waiting on the OS stays distinct.
      if (attempts.size) {
        const monotonicNow = performance.now();
        const rows = new Map(A.tasks.map(task => [task.id, task]));
        for (const [key, attempt] of attempts) {
          const row = rows.get(attempt.id);
          if (attempt.state === 'pending' && monotonicNow >= attempt.retryAt) attempt.fail();
          if (!sameReminderTask(row, attempt) || row[attempt.flag] ||
              (attempt.kind === 'pre' && now >= row.dueMs && monotonicNow >= attempt.retryAt)) {
            forgetReminder(attempts, key);
          }
        }
      }
      if (!attempts.size) reminderAttempts.delete(id);
    }
  }
  // B2 — adaptive task-reminder heartbeat. The sweep used to wake the main
  // process every 30s all session. tasks.reminderHeartbeatMs picks 30s only
  // while some open task's next reminder (due mark or the 30-minute
  // pre-notice) is owed or lands within the near window, else 5 minutes, so
  // punctuality is kept for near-due tasks while an idle session wakes 10x
  // less. The cadence is re-armed whenever a task changes, after every sweep
  // (fired flags change the answer), and after a system resume (the clock may
  // have jumped). Kill switches: DEX_TASK_HEARTBEAT=legacy restores the fixed
  // 30s setInterval exactly; the legacy budget profile (DEX_DEBLOAT_BASELINE=1)
  // pins the same cadence through the taskHeartbeat* budgets.
  let taskHeartbeatTimer = null;
  let taskHeartbeatAt = Infinity;
  let taskHeartbeatLegacy = process.env.DEX_TASK_HEARTBEAT === 'legacy';
  function armTaskHeartbeat() {
    if (taskHeartbeatLegacy) return;
    const tick = () => {
      taskHeartbeatTimer = null;
      taskHeartbeatAt = Infinity;
      try { checkTaskReminders(); } catch {}
      armTaskHeartbeat();
    };
    let delay = 30000;
    try {
      const now = Date.now();
      let cadence = tasks.reminderHeartbeatMs([], now, BUDGETS);
      for (const m of listAccounts()) {
        try {
          // Task IDs belong to one account. Check each list independently
          // so a same-ID task in another account cannot hide a near reminder.
          cadence = Math.min(cadence, tasks.reminderHeartbeatMs(ensureTasks(accData(m && m.id)), now, BUDGETS));
        } catch {}
      }
      delay = cadence;
    } catch {}
    // Edits can bring a sweep forward, but must never postpone one already
    // scheduled. Match setTimeout with a monotonic clock, independent of dates.
    const nextAt = performance.now() + delay;
    if (taskHeartbeatTimer && taskHeartbeatAt <= nextAt) return;
    if (taskHeartbeatTimer) clearTimeout(taskHeartbeatTimer);
    if (process.env.DEX_TIMER_DEBUG) {
      console.log('[dex-timer] task-reminder heartbeat ' + delay + 'ms');
    }
    taskHeartbeatTimer = setTimeout(tick, delay);
    taskHeartbeatAt = nextAt;
    if (taskHeartbeatTimer.unref) taskHeartbeatTimer.unref();
  }
  if (taskHeartbeatLegacy) {
    setInterval(checkTaskReminders, 30000);
    setTimeout(() => { try { checkTaskReminders(); } catch {} }, 5000);
  } else {
    // Same first-sweep timing as the legacy interval (5s in); the adaptive
    // cadence starts from there, so boot does no extra synchronous work.
    setTimeout(() => {
      try { checkTaskReminders(); } catch {}
      try { armTaskHeartbeat(); } catch {}
    }, 5000);
  }

  // ---------- snip tool (area, browser window, full page, and video) ----------
  // A full-window child view owns input until dismissed. Its still frame
  // comes from the shell and its own visible child surfaces, not the desktop.
  function snipInputLocked(st) {
    const rec = st && snipState.get(st.id);
    return Boolean(rec && !rec.recording);
  }
  function screenshotModal(win) {
    return [...windows.values()].some(st => st.win === win && snipInputLocked(st));
  }
  function snipCtx(e) {
    const wc = e.sender;
    if (!e.senderFrame || e.senderFrame !== wc.mainFrame || e.senderFrame.url !== snipPage) return {};
    for (const [wid, rec] of snipState) {
      if (rec.view && !rec.view.webContents.isDestroyed() && rec.view.webContents === wc) {
        const st = windows.get(wid);
        if (st) return { st, rec };
      }
    }
    return {};
  }
  function destroySnipView(st, rec) {
    clearTimeout(rec.guard);
    if (!rec.view) return;
    try { st.win.contentView.removeChildView(rec.view); } catch {}
    try { if (!rec.view.webContents.isDestroyed()) rec.view.webContents.close(); } catch {}
  }
  function restoreSnipInspector(st, rec) {
    const inspector = rec.hiddenInspector;
    rec.hiddenInspector = null;
    if (inspector && st.inspector?.win === inspector && st.inspector.open && !inspector.isDestroyed() &&
        st.win.isVisible() && !st.win.isMinimized()) inspector.showInactive();
  }
  function closeSnip(st) {
    const rec = snipState.get(st.id);
    if (!rec) return;
    snipState.delete(st.id);
    destroySnipView(st, rec);
    try {
      restoreSnipInspector(st, rec);
      st.win.webContents.send('dex:snip-active', { open: false, recording: false });
      if (st.win.isFocused()) {
        const current = rec.priorFocus;
        if (current && !current.isDestroyed() && (current === st.win.webContents ||
            st.win.contentView.children.some(v => v.getVisible() && v.webContents === current))) current.focus();
        else st.win.webContents.focus();
      }
    } catch {}
  }
  function snipViewBounds(st, rec) {
    const { width, height } = st.win.getContentBounds();
    if (!rec.recording) return { x: 0, y: 0, width, height };
    const page = st.tabs.get(st.active)?.view?.getBounds() || { x: 0, y: chromeH(st), width };
    const w = Math.min(460, width, Math.max(260, page.width - 16));
    return { x: Math.max(0, Math.min(width - w, Math.round(page.x + (page.width - w) / 2))),
      y: Math.max(0, Math.min(height - 52, page.y + 8)), width: w, height: Math.min(height, 52) };
  }
  function positionSnip(st, rec, focus = false) {
    const { win } = st;
    const contents = rec.view.webContents;
    if (contents.isDestroyed() || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return;
    const parent = win.contentView;
    if (parent.children.at(-1) !== rec.view) parent.addChildView(rec.view);
    rec.view.setBounds(snipViewBounds(st, rec));
    if (focus && win.isFocused()) contents.focus();
  }
  function snipStamp() {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }
  function snipTrackDownload(filePath, fileName, url) {
    const rec = {
      id: String(Date.now()), fileName, path: filePath, url: url || '',
      state: 'completed', received: 0, total: 0, at: Date.now(),
    };
    try {
      const st2 = fs.statSync(filePath);
      rec.received = st2.size; rec.total = st2.size;
    } catch {}
    S.downloads.unshift(rec);
    profile.saveSoon();
    notifyDownloads();
  }
  function snipCapture(st, rec) {
    const { windowLayers, captureWindowLayers } = require('./snip-window');
    const inspector = st.inspector?.open ? st.inspector.win : null;
    const surfaces = windowLayers(st.win, { exclude: rec.view, inspector, radiusFor: v => pageCornerRadii.get(v) || 0 });
    // Start the owned inspector capture while it is still shown, but hide its
    // separate native child window before it can receive input above Snip.
    const capture = captureWindowLayers(surfaces);
    if (inspector && !inspector.isDestroyed() && surfaces.layers.some(l => l.wc === inspector.webContents)) {
      rec.hiddenInspector = inspector;
      try { inspector.hide(); } catch {}
    }
    return capture;
  }
  async function openSnipOverlay(st, opts) {
    const cur = snipState.get(st.id);
    if (cur && !cur.view.webContents.isDestroyed()) {
      positionSnip(st, cur, !cur.recording);
      return;
    }
    if (cur) closeSnip(st);
    if (!st.win.isVisible() || st.win.isMinimized()) return;
    const view = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, '../../preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
      },
    });
    localUiPages.set(view.webContents, snipPage);
    const theme = S.settings.theme || DEFAULT_THEME;
    try { view.setBackgroundColor(theme === 'light' ? '#f6f6f4' : '#171614'); } catch {}
    let mediaSourceId = '';
    try { mediaSourceId = st.win.getMediaSourceId() || ''; } catch {}
    const rec = { view, attach: Boolean(opts?.attach), recording: false, mediaSourceId,
      priorFocus: electronWebContents.getFocusedWebContents() };
    snipState.set(st.id, rec);
    const drop = () => { if (snipState.get(st.id) === rec) closeSnip(st); };
    rec.guard = setTimeout(drop, 12000);
    const wc = view.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', event => event.preventDefault());
    wc.on('render-process-gone', drop);
    wc.on('destroyed', drop);
    // Menu accelerators never belong to the modal. Escape works even while
    // the overlay is still loading; normal Tab/Enter work inside its UI.
    wc.on('before-input-event', (event, input) => {
      wc.setIgnoreMenuShortcuts(!rec.recording);
      if (!rec.recording && input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault();
        // Let the native keyboard dispatch unwind before closing its view.
        setImmediate(drop);
      } else if (!rec.recording && (input.control || input.meta || input.alt)) event.preventDefault();
    });
    try {
      // Sample before the toolbar's active indicator and Snip controls
      // appear; physically block the window immediately, without awaiting IPC.
      const shot = Promise.resolve(snipCapture(st, rec)).catch(() => null);
      positionSnip(st, rec, true);
      st.win.webContents.send('dex:snip-active', { open: true, recording: false });
      const [, frame] = await Promise.all([wc.loadFile(path.join(__dirname, '../renderer/snip.html')), shot]);
      if (snipState.get(st.id) !== rec) return;
      clearTimeout(rec.guard);
      wc.send('dex:snip-init', {
        fontSize: S.settings.fontSize, uiZoom: uiZoom.level(S.settings.uiZoom),
        theme, accent: S.settings.accent || DEFAULT_ACCENT,
        attach: rec.attach, shot: frame, mediaSourceId,
      });
      positionSnip(st, rec, true);
    } catch { drop(); }
  }
  ipcMain.handle('dex:snip-open', async (e, opts) => {
    const { st } = needChrome(e);
    await openSnipOverlay(st, opts || {});
    return true;
  });
  // Snip-to-chat: the overlay forwards the captured PNG, main hands it to
  // the shell as a chat attachment and closes the overlay.
  ipcMain.handle('dex:snip-attach', (e, { dataUrl } = {}) => {
    const { rec, st } = snipCtx(e);
    if (!st || !rec || !dataUrl) throw new Error('denied');
    try {
      st.win.webContents.send('dex:ai-attach-image', {
        dataUrl: String(dataUrl),
        name: 'Snip ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
      });
    } catch {}
    try { closeSnip(st); } catch {}
    return true;
  });
  ipcMain.handle('dex:snip-dismiss', (e) => {
    const { rec, st } = snipCtx(e);
    // Never strand a recording: stopping first keeps the captured chunks.
    if (rec && rec.recording) return true;
    if (st) closeSnip(st);
    return true;
  });
  ipcMain.handle('dex:snip-recstate', async (e, { recording } = {}) => {
    const { rec, st } = snipCtx(e);
    if (!rec || !st) return false;
    rec.recording = Boolean(recording);
    if (rec.recording) {
      restoreSnipInspector(st, rec);
      rec.view.webContents.setIgnoreMenuShortcuts(false);
    }
    positionSnip(st, rec, !rec.recording);
    st.win.webContents.send('dex:snip-active', { open: true, recording: rec.recording });
    if (!rec.recording) {
      const frame = await Promise.resolve().then(() => snipCapture(st, rec)).catch(() => null);
      if (snipState.get(st.id) === rec && !rec.recording) rec.view.webContents.send('dex:snip-frame', frame);
    }
    return true;
  });
  // Full page: scroll through the document capturing viewports, return the
  // parts + scale so the overlay stitches them on a canvas. Short pages
  // return a single data URL directly.
  ipcMain.handle('dex:snip-full', async (e) => {
    const { st, rec } = snipCtx(e);
    if (!st || rec.recording) throw new Error('no screenshot session');
    const t = st.tabs.get(st.active);
    if (!t || !t.view) throw new Error('no tab');
    const wc = t.view.webContents;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const m = await wc.executeJavaScript(
      "({ y: window.scrollY || 0, vh: window.innerHeight || 0, " +
      "sh: Math.max(document.documentElement ? document.documentElement.scrollHeight : 0, " +
      "document.body ? document.body.scrollHeight : 0) })").catch(() => null);
    if (!m || !m.vh) {
      const img = await wc.capturePage(undefined, { stayHidden: true });
      return { dataUrl: img.toDataURL() };
    }
    const totalH = Math.min(m.sh || m.vh, 12000); // cap: protects giant feeds
    if (totalH <= m.vh + 1) {
      const img = await wc.capturePage(undefined, { stayHidden: true });
      return { dataUrl: img.toDataURL() };
    }
    const parts = [];
    let scale = 1;
    try {
      for (let y = 0; y < totalH; y += m.vh) {
        if (snipState.get(st.id) !== rec || wc.isDestroyed()) throw new Error('Screenshot cancelled.');
        const target = Math.round(Math.min(y, totalH - m.vh));
        await wc.executeJavaScript(`window.scrollTo(0, ${target})`).catch(() => {});
        await sleep(220);
        const sy = await wc.executeJavaScript('window.scrollY || 0').catch(() => target);
        const img = await wc.capturePage(undefined, { stayHidden: true });
        if (!parts.length) {
          const s = img.getSize();
          scale = s.height / Math.max(1, m.vh);
        }
        parts.push({ dataUrl: img.toDataURL(), y: sy });
        if (sy + m.vh >= totalH - 1) break;
      }
    } finally {
      await wc.executeJavaScript(`window.scrollTo(0, ${Math.round(m.y || 0)})`).catch(() => {});
    }
    if (!parts.length) throw new Error('nothing captured');
    return { parts, scale, totalH };
  });
  ipcMain.handle('dex:snip-copy', async (e, { dataUrl } = {}) => {
    if (!snipCtx(e).st) throw new Error('denied');
    if (!dataUrl) throw new Error('empty image');
    const image = nativeImage.createFromDataURL(String(dataUrl));
    if (image.isEmpty()) throw new Error('invalid image');
    // Electron 44 main-process clipboard: ClipboardItem array (writeImage
    // does not exist here). Verified by clipboard round-trip probe.
    const blob = new Blob([image.toPNG()], { type: 'image/png' });
    await clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return true;
  });
  ipcMain.handle('dex:snip-save', async (e, { dataUrl, kind } = {}) => {
    const { st } = snipCtx(e);
    if (!st) throw new Error('denied');
    if (!dataUrl) throw new Error('empty image');
    const t = st.tabs.get(st.active);
    const dir = (S.settings.downloadDir && String(S.settings.downloadDir)) || os.homedir();
    const defName = kind === 'full'
      ? `Dexerion-FullPage-${snipStamp()}.png`
      : `Dexerion-Snip-${snipStamp()}.png`;
    const r = await dialog.showSaveDialog(st.win, {
      title: 'Save screenshot',
      defaultPath: path.join(dir, defName),
      filters: [{ name: 'PNG image', extensions: ['png'] }],
    });
    if (r.canceled || !r.filePath) return { canceled: true };
    fs.writeFileSync(r.filePath, nativeImage.createFromDataURL(String(dataUrl)).toPNG());
    snipTrackDownload(r.filePath, path.basename(r.filePath), t ? t.url : '');
    return { path: r.filePath, name: path.basename(r.filePath) };
  });
  // Video: list desktop/window sources so the overlay can record one with
  // getUserMedia + MediaRecorder. Never exposed to web pages (overlay only).
  // This window is flagged by its exact media id (isSelf) so the overlay can
  // pin recording to it — never a look-alike window underneath.
  ipcMain.handle('dex:snip-sources', async (e) => {
    const { rec, st } = snipCtx(e);
    if (!st) throw new Error('denied');
    const srcs = await desktopCapturer.getSources({
      types: ['window', 'screen'], thumbnailSize: { width: 320, height: 200 },
    });
    let selfId = (rec && rec.mediaSourceId) || '';
    try { selfId = st.win.getMediaSourceId() || selfId; } catch {}
    let selfTitle = '';
    try { selfTitle = st.win.getTitle() || ''; } catch {}
    const rank = (s) => {
      if (selfId && s.id === selfId) return 0;
      const name = String(s.name || '');
      if (selfTitle && name && (name === selfTitle || name.indexOf(BRAND.name) === 0)) return 1;
      if (/dexerion/i.test(name)) return 2;
      if (/screen|display|entire/i.test(name)) return 3;
      return 4;
    };
    return srcs
      .map((s) => ({ id: s.id, name: s.name || s.id, isSelf: Boolean(selfId && s.id === selfId) }))
      .sort((a, b) => rank(a) - rank(b) || String(a.name).localeCompare(String(b.name)))
      .slice(0, 12);
  });
  // IPC can deliver the recording as a Buffer, an ArrayBuffer, a typed-array
  // view, or Electron's Buffer-JSON shape — accept all four so a finished
  // recording can never fail at the save step.
  function snipVideoBuffer(buf) {
    if (!buf) return null;
    try {
      if (Buffer.isBuffer(buf)) return buf;
      if (buf instanceof ArrayBuffer) return Buffer.from(buf);
      if (ArrayBuffer.isView(buf)) return Buffer.from(buf.buffer, buf.byteOffset || 0, buf.byteLength);
      if (buf && buf.type === 'Buffer' && Array.isArray(buf.data)) return Buffer.from(buf.data);
    } catch {}
    return null;
  }
  ipcMain.handle('dex:snip-save-video', async (e, { buf, mime } = {}) => {
    const { st } = snipCtx(e);
    if (!st) throw new Error('denied');
    const data = snipVideoBuffer(buf);
    if (!data || !data.byteLength) throw new Error('empty recording');
    if (data.byteLength > 500 * 1024 * 1024) throw new Error('recording too large (500 MB cap)');
    const dir = (S.settings.downloadDir && String(S.settings.downloadDir)) || os.homedir();
    const r = await dialog.showSaveDialog(st.win, {
      title: 'Save recording',
      defaultPath: path.join(dir, `Dexerion-Recording-${snipStamp()}.webm`),
      filters: [{ name: 'WebM video', extensions: ['webm'] }],
    });
    if (r.canceled || !r.filePath) return { canceled: true };
    fs.writeFileSync(r.filePath, data);
    void mime;
    snipTrackDownload(r.filePath, path.basename(r.filePath), '');
    return { path: r.filePath, name: path.basename(r.filePath) };
  });

  // Quick-action menu for extensions whose popup can't be shown (no
  // default_popup, or a popup that failed to load — the normal case in
  // developer mode): Reload / Enable-Disable / Manage / Remove, plus any
  // error. The current tab is never hijacked.
  function openExtensionActions(st, rec, failReason) {
    if (st?.win.isDestroyed()) return;
    const id = extensions.displayId(rec);
    const items = [];
    const actions = [];
    const add = (label, fn, o = {}) => { items.push({ label, icon: o.icon, disabled: o.disabled, danger: o.danger, actionIdx: actions.length }); actions.push(fn); };
    const sep = () => items.push({ separator: true });
    add(`${rec.name || 'Extension'} ${rec.version || ''}`.trim(), () => {}, { icon: '🧩', disabled: true });
    if (failReason) add('⚠ ' + String(failReason).slice(0, 90), () => {}, { disabled: true });
    if (rec.loadError) add('⚠ ' + String(rec.loadError).slice(0, 90), () => {}, { disabled: true });
    sep();
    add('Reload', async () => {
      try { await extensions.reload(id); }
      catch (e) { await extensionPopupError(st, (rec.name || 'Extension') + ' — reload failed', String(e && e.message || e)); }
      broadcastState();
    }, { icon: '↻' });
    add(rec.enabled === false ? 'Enable' : 'Disable', async () => {
      try { await extensions.setEnabled(id, rec.enabled === false); }
      catch (e) { await extensionPopupError(st, (rec.name || 'Extension') + ' — failed', String(e && e.message || e)); }
      broadcastState();
    }, { icon: '⏻' });
    sep();
    add('Manage…', () => {
      const t = st && st.tabs.get(st.active);
      if (t) t.view.webContents.loadURL('dexerion://extensions').catch(() => {});
    }, { icon: '⚙' });
    add('Remove…', async () => {
      try {
        const { response } = await showBrowserDialog(st.win, {
          title: 'Remove extension', type: 'danger', buttons: ['Cancel', 'Remove'], defaultId: 0, cancelId: 0,
          message: `Remove "${rec.name || 'extension'}" from Dexerion?`,
        }, S.settings);
        if (response === 1) { await extensions.remove(id); broadcastState(); }
      } catch {}
    }, { icon: '🗑', danger: true });
    const pt = screen.getCursorScreenPoint();
    popupMenu(items, { x: pt.x + 2, y: pt.y + 2 }, { parent: st?.win, width: 320, menuLabel: 'Extension actions' }).then((idx) => {
      if (idx == null || idx < 0) return;
      const item = items[idx];
      if (item && !item.separator && !item.disabled && actions[item.actionIdx]) {
        try { const r = actions[item.actionIdx](); if (r && r.catch) r.catch(() => {}); } catch {}
      }
    });
  }

  function extensionPopupError(st, message, detail) {
    return showBrowserDialog(st.win, { title: 'Extensions', message, detail, type: 'error' }, S.settings).catch(() => {});
  }

  function openExtensionPopup(st, extensionId) {
    const rec = extensions.findRec(extensionId);
    if (!rec) {
      // Never a silent no-op: an unknown/empty id means the record lost its
      // Chromium id, so say so and point at the fix instead of doing nothing.
      void extensionPopupError(st, 'Extension not loaded',
        'This extension has no active browser id, so its popup cannot open.\n\n' +
        'Open dexerion://extensions and use Reload (or Remove and load it again).');
      return null;
    }
    if (!rec.path || !fs.existsSync(rec.path)) {
      // Broken record (files deleted/moved): never silently route to
      // settings — say exactly what happened, like Chrome's error state.
      void extensionPopupError(st,
        rec.name + ' — cannot open',
        'The extension files are missing from:\n' + (rec.path || '(none)') +
        '\n\nRemove it from dexerion://extensions and reinstall (Load unpacked or from the Chrome Web Store).');
      return null;
    }
    let popupRel = null;
    let manifest = null;
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(rec.path, 'manifest.json'), 'utf8'));
      // MV3 action, MV2 browser_action / page_action — like Chrome.
      popupRel = (manifest.action && manifest.action.default_popup)
        || (manifest.browser_action && manifest.browser_action.default_popup)
        || (manifest.page_action && manifest.page_action.default_popup)
        || null;
    } catch (e) {
      void extensionPopupError(st, rec.name + ' — cannot open',
        'manifest.json could not be read:\n' + String(e && e.message || e));
      return null;
    }
    if (!popupRel) {
      // No default_popup (background/content-script-only extension — the
      // normal case in developer mode): offer quick actions in place.
      // Never hijack the current tab to the extensions page; "Manage…"
      // navigates there only when explicitly chosen.
      openExtensionActions(st, rec);
      return null;
    }
    // Nothing loaded in any session = the icon can never work. Offer the
    // fix (Reload) in place rather than opening a popup that can't resolve.
    if (!Object.keys(rec.ids || {}).length) {
      openExtensionActions(st, rec, rec.loadError || 'Not loaded in the browser — use Reload to load it.');
      return null;
    }
    // A dev extension can declare a popup file that was never shipped —
    // catch that here so the user gets a readable reason, not ERR_FILE_NOT_FOUND.
    {
      const rel = String(popupRel).replace(/^\/+/, '').split('?')[0].split('#')[0];
      const abs = path.join(rec.path, rel.replace(/\//g, path.sep));
      const ok = fs.existsSync(abs) && fs.statSync(abs).isFile();
      if (!ok) {
        openExtensionActions(st, rec, 'Popup file not found: ' + rel);
        return null;
      }
    }
    const target = 'chrome-extension://' + (rec.ids[sessKey(st)] || extensions.displayId(rec)) + '/' + popupRel;
    // Anchored dropdown under the toolbar, like Chrome — not a centered window.
    const parent = BrowserWindow.getFocusedWindow();
    const opts = { width: 380, height: 560, resizable: false };
    if (parent) {
      try {
        const pst = [...windows.values()].find(s => s.win === parent);
        const c = parent.getContentBounds();
        opts.x = Math.round(c.x + c.width - opts.width - 12);
        opts.y = Math.round(c.y + chromeH(pst) + 4);
      } catch {}
    }
    // The popup must live in the same session/partition as the window it
    // was opened from — otherwise chrome-extension://<id> resolves against
    // the wrong session and the popup loads blank (multi-account setups).
    // st is null when called outside a window (self-test); default then.
    const accountId = (st && st.accountId) || 'default';
    const pop = new BrowserWindow({
      ...opts, title: rec.name, autoHideMenuBar: true, icon: APP_ICON, parent,
      resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      webPreferences: {
        partition: accountId === 'default' ? undefined : 'persist:dexacc-' + accountId,
      },
    });
    popupWindows.add(pop);
    pop.on('closed', () => popupWindows.delete(pop));
    // Extension storage bridge (chrome.storage.sync fallback): attach before
    // loadURL so the popup's world is bridged ahead of its scripts.
    try { attachSyncBridge(pop.webContents); } catch {}
    // Like Chrome/Edge, the popup dismisses when it loses focus (clicking
    // anywhere outside closes it) — it is a dropdown, not a persist window.
    pop.on('blur', () => { try { if (!pop.isDestroyed()) pop.close(); } catch {} });
    // Chrome/Edge sizes the popup to the popup page's own content (max
    // 800x600), so each extension renders at its own size instead of one
    // fixed generic window. Measured after load plus once more after late
    // layout (fonts/async content); the top-right anchor is preserved.
    const fitPopupToContent = (delay) => {
      setTimeout(() => {
        if (pop.isDestroyed()) return;
        pop.webContents.executeJavaScript(
          '(() => { const d = document.documentElement, b = document.body;' +
          ' const sw = Math.max(d ? d.scrollWidth : 0, b ? b.scrollWidth : 0);' +
          ' const sh = Math.max(d ? d.scrollHeight : 0, b ? b.scrollHeight : 0);' +
          ' let cw = 0, ch = 0;' +
          ' try { const br = b ? b.getBoundingClientRect() : null;' +
          ' if (b && br) { for (const el of b.children) { if (!(el instanceof Element)) continue;' +
          ' const r = el.getBoundingClientRect(); if (r.width <= 0 && r.height <= 0) continue;' +
          ' cw = Math.max(cw, r.right - br.left); ch = Math.max(ch, r.bottom - br.top); }' +
          ' const cs = getComputedStyle(b); cw += parseFloat(cs.paddingRight) || 0; ch += parseFloat(cs.paddingBottom) || 0; }' +
          ' } catch (e) {}' +
          ' return { scrollW: sw, scrollH: sh, contentW: cw, contentH: ch }; })()'
        ).then((m) => {
          if (pop.isDestroyed()) return;
          try { pop.setBounds(resolvePopupSize(m, pop.getBounds())); } catch {}
        }).catch(() => {});
      }, delay);
    };
    pop.webContents.once('did-finish-load', () => { fitPopupToContent(30); fitPopupToContent(200); });
    // A failed popup must never dead-end into the management page: show the
    // real error plus quick actions (Reload / Manage / Remove) in place.
    pop.webContents.once('did-fail-load', (ev, code, desc) => {
      console.warn('[dexerion] extension popup failed to load:', rec.name, code, desc);
      try { pop.destroy(); } catch {}
      openExtensionActions(st, rec, 'Popup failed to load (' + code + ' ' + (desc || '') + ')');
    });
    pop.loadURL(target);
    return pop;
  }

  function suggest(A, q) {
    const query = String(q || '').toLowerCase().trim();
    if (!query) return [];
    const seen = new Set(); const out = [];
    for (const h of A.history) {
      if (((h.title || '') + ' ' + h.url).toLowerCase().includes(query) && !seen.has(h.url)) {
        seen.add(h.url); out.push({ type: 'history', title: h.title, url: h.url });
        if (out.length >= 6) break;
      }
    }
    for (const b of Object.values(A.bookmarks.roots).flat()) {
      if (((b.title || '') + ' ' + b.url).toLowerCase().includes(query) && !seen.has(b.url)) {
        seen.add(b.url); out.push({ type: 'bookmark', title: b.title, url: b.url });
      }
    }
    return out.slice(0, 8);
  }

  function senderTabId(e) {
    const wc = e.sender;
    for (const st of windows.values()) {
      for (const [id, t] of st.tabs) {
        if (!t.view) continue;
        if (t.view.webContents === wc) return id;
      }
    }
    return null;
  }
  function broadcastState() { for (const id of windows.keys()) pushState(id); }
  // B5 — targeted state push for per-account changes. serial(winId) reads
  // accData(st.accountId), so a bookmark/folder change in one account leaves
  // every other account's window state bit-for-bit identical; only that
  // account's windows need the new dex:state. Every window still gets the
  // full state (same channel, same shape) — other accounts just stop
  // receiving an unchanged copy. Kill switch: DEX_BROADCAST_LEGACY=1 restores
  // the full broadcast for every call site.
  function pushStateForAccount(accountId) {
    if (process.env.DEX_BROADCAST_LEGACY === '1') { broadcastState(); return; }
    for (const st of windows.values()) {
      if (st.accountId === accountId) pushState(st.id);
    }
  }

  // Debloat V131-V180 measurement surface. Read-only: the A/B harness samples
  // the same Electron process metrics the Memory Saver already uses, plus the
  // active budget profile, so CPU/RAM/process deltas are attributable to the
  // named budgets rather than guessed from screenshots.
  ipcMain.handle('dex:debloat-metrics', (e) => {
    needChrome(e);
    const snap = memSnapshot();
    return {
      ok: true,
      activeProfile,
      budgets: { ...BUDGETS },
      sampledAt: Date.now(),
      workingSetMB: snap.workingSetMB,
      privateMB: snap.privateMB,
      processes: snap.processes,
      byType: { ...snap.byType },
      procs: snap.procs.map((p) => ({ pid: p.pid, type: p.type, mb: p.mb, cpu: p.cpu })),
    };
  });
  // Test-only workload controls. They never alter saved state and are only
  // reachable from the trusted chrome bridge, so the A/B harness can make an
  // idle/sleep workload deterministic without weakening the shipped defaults.
  ipcMain.handle('dex:debloat-set-idle', (e, payload) => {
    const { st } = Aof(e);
    const ageMs = Math.max(0, Math.min(24 * 60 * 60 * 1000, Number(payload && payload.ageMs) || 0));
    let count = 0;
    for (const t of st.tabs.values()) { t.lastActive = Date.now() - ageMs; count += 1; }
    return { ok: true, count, at: Date.now() };
  });
  ipcMain.handle('dex:debloat-sweep', async (e) => {
    needChrome(e);
    await sleepSweep();
    await memorySweep();
    return { ok: true, at: Date.now() };
  });
  // Fills the real preview registry with bounded synthetic sites so the A/B
  // harness can measure the 64MB -> 24MB reduction in the main process without
  // pushing tens of megabytes through the IPC bridge. Trusted chrome only.
  ipcMain.handle('dex:debloat-fill-registry', (e, payload) => {
    needChrome(e);
    const p = payload || {};
    const count = Math.max(1, Math.min(24, Number(p.count) || 18));
    const bytesEach = Math.max(256 * 1024, Math.min(3 * 1024 * 1024, Number(p.bytesEach) || 3 * 1024 * 1024));
    const chunk = 'x'.repeat(Math.floor(bytesEach / 2));
    for (let i = 0; i < count; i += 1) {
      const content = '<!doctype html><html><body><main id="m">' + chunk + i + '</main></body></html>';
      aiSiteHost.registerSiteArtifact(siteRegistry, {
        kind: 'site',
        title: 'Perf site ' + i,
        files: [{ path: 'index.html', content }],
      });
    }
    return { ok: true, hosts: siteRegistry.size, bytes: aiSiteHost.siteRegistryBytes(siteRegistry) };
  });
  ipcMain.handle('dex:debloat-registry', (e) => {
    needChrome(e);
    return { ok: true, hosts: siteRegistry.size, bytes: aiSiteHost.siteRegistryBytes(siteRegistry) };
  });
  // V131-V180 deterministic A/B exercise. One call runs the same
  // budget-governed workload in both profiles and returns *measured* counters.
  // Whole-process averages are useless here: Chromium's fixed overhead dwarfs
  // the debloatable envelope and GPU is disabled by default. Chrome-only.
  ipcMain.handle('dex:debloat-exercise', async (e, payload) => {
    needChrome(e);
    const p = payload || {};
    const windowMs = Math.max(1000, Math.min(30 * 60 * 1000, Number(p.windowMs) || 10 * 60 * 1000));
    const siteCount = Math.max(1, Math.min(24, Number(p.siteCount) || 24));
    const bytesEach = Math.max(256 * 1024, Math.min(3 * 1024 * 1024, Number(p.bytesEach) || 3 * 1024 * 1024));
    const cacheFills = Math.max(1, Math.min(64, Number(p.cacheFills) || 32));
    const previewBurst = Math.max(1, Math.min(10000, Number(p.previewBurst) || 1000));
    const idleAgeMs = Math.max(0, Math.min(24 * 60 * 60 * 1000, Number(p.idleAgeMs) || 4 * 60 * 1000));

    // 1) Preview registry: fill to the profile's byte/host budget.
    siteRegistry.clear();
    const chunk = 'x'.repeat(Math.floor(bytesEach / 2));
    for (let i = 0; i < siteCount; i += 1) {
      aiSiteHost.registerSiteArtifact(siteRegistry, {
        kind: 'site', title: 'Perf site ' + i,
        files: [{ path: 'index.html', content: '<!doctype html><html><body><main id="m">' + chunk + i + '</main></body></html>' }],
      });
    }
    const registryBytes = aiSiteHost.siteRegistryBytes(siteRegistry);
    const registryHosts = siteRegistry.size;

    // 2) Artifact diagnostics cache: overfill so both profiles reach their cap.
    diagnoseCache.clear();
    for (let i = 0; i < cacheFills; i += 1) {
      if (diagnoseCache.size >= BUDGETS.diagnoseCacheEntries) diagnoseCache.delete(diagnoseCache.keys().next().value);
      diagnoseCache.set('perf-' + i, { level: 'info', stats: { nodes: i } });
    }
    const cacheEntries = diagnoseCache.size;

    // 3) Periodic sweeps: the count derives from the *actual* interval budget,
    //    and CPU is measured with microsecond resolution (not Task Manager ticks).
    const sweepCount = Math.max(1, Math.round(windowMs / BUDGETS.sweepIntervalMs));
    const before = process.cpuUsage();
    for (let i = 0; i < sweepCount; i += 1) { await sleepSweep(); await memorySweep(); }
    const cpuDelta = process.cpuUsage(before);
    const sweepCpuUs = Math.max(1, cpuDelta.user + cpuDelta.system);

    // 4) Idle renderer teardown: age tabs between the two idle thresholds.
    const now = Date.now();
    for (const st of windows.values()) for (const t of st.tabs.values()) t.lastActive = now - idleAgeMs;
    await sleepSweep();
    let renderersLive = 0, renderersSleeping = 0;
    for (const st of windows.values()) for (const t of st.tabs.values()) {
      if (t.sleeping) renderersSleeping += 1;
      else if (t.view) renderersLive += 1;
    }

    // 5) Preview message volume admitted from one burst (the shipped limiter).
    const previewPass = Math.min(previewBurst, BUDGETS.previewMessageLimit);

    // Composite proxies from measured counters. 60MB is the same documented
    // estimate for one live renderer in both profiles, so the ratio is driven
    // entirely by the measured live-renderer count.
    const ramBytes = registryBytes + cacheEntries * 4096 + renderersLive * 60 * 1024 * 1024;
    const gpuWork = renderersLive * previewPass;

    return {
      ok: true, activeProfile, budgets: { ...BUDGETS },
      windowMs, sweepCount, sweepCpuUs,
      registryBytes, registryHosts, cacheEntries,
      renderersLive, renderersSleeping, previewBurst, previewPass,
      ramBytes, gpuWork,
    };
  });

  return {
    newWindow, newPrivateWindow, newTab, openExternalUrl, windowCount, closeWindow, focusWindow, focusAddressBar, screenshotModal, registerInternalProtocol, openSkinPreview, capturePreviewShots, skinDirections: () => SKIN_DIRECTIONS.map(d => ({ ...d })),
    setupDownloadHandling, restoreSessionOrNewTab, persistAll, syncTheme, openExtensionPopup,
    openPopup, handleWindowOpen, popupCount() { return popupWindows.size; },
    closePopups() { for (const w of [...popupWindows]) { try { if (!w.isDestroyed()) w.close(); } catch {} } },
    applySelectionAccentAll,
    // Inspector: used by the shell's own controls, the app menu and the tests.
    openInspector, closeInspector, setInspectorDock,
    // Offline flow: the verdict is pure, and these drive it without a real outage.
    offlineVerdict, startWaiting, showOffline, netProbe,
    netState(winId, tabId) {
      const st = windows.get(winId);
      const t = st && st.tabs.get(tabId || st.active);
      const net = tabNet(t);
      let url = '';
      try { url = (t && t.view && !t.view.webContents.isDestroyed()) ? t.view.webContents.getURL() : ((t && t.url) || ''); } catch { url = (t && t.url) || ''; }
      return {
        state: net ? net.state : 'none',
        target: net ? net.target : '',
        grace: net ? net.grace : 0,
        attempts: net ? net.attempts : 0,
        tries: net ? net.tries : 0,
        of: net ? net.of : 0,
        recoveries: net ? net.recoveries : 0,
        startedAt: net ? net.started : 0,   // when the waiting page was up and the count began
        recoveredAt: (t && t.netRecoveredAt) || 0,   // survives the navigation the green state cannot
        url,
      };
    },
    inspectorState(winId) {
      const st = windows.get(winId);
      const ins = st && st.inspector;
      const rect = st ? inspectorRect(st) : null;
      return {
        open: Boolean(ins && ins.open),
        dock: ins ? ins.dock : 'bottom',
        host: st ? inspectorHost(st) : '',
        rect,
        winBounds: st ? st.win.getContentBounds() : null,
        fallback: Boolean(ins && ins.fallback),
        reason: (ins && ins.reason) || '',
        surfaceUrl: (ins && ins.win && !ins.win.isDestroyed()) ? ins.win.webContents.getURL() : '',
        // Pixels are the only honest proof of what the frontend is showing: a
        // loaded frontend and a connected one look identical to the DOM probe.
        devToolsUrl: (ins && ins.win && !ins.win.isDestroyed()) ? ins.win.webContents.getURL() : '',
        devToolsBounds: (ins && ins.win && !ins.win.isDestroyed()) ? ins.win.getBounds() : null,
        devToolsAlive: Boolean(ins && ins.win && !ins.win.isDestroyed()),
      };
    },
    activeTabContents(winId) {
      const st = windows.get(winId);
      const t = st && st.tabs.get(st.active);
      try { return (t && t.view && !t.view.webContents.isDestroyed()) ? t.view.webContents : null; } catch { return null; }
    },
    shellContents(winId) {
      const st = windows.get(winId);
      return st ? st.win.webContents : null;
    },
    ctxCount() { return ctxWindows.size; },
    snipCount() { return snipState.size; },
    closeSnips() { for (const [wid, rec] of [...snipState]) { const st = windows.get(wid); try { if (st) destroySnipView(st, rec); else rec.view.webContents.close(); } catch {} snipState.delete(wid); } },
    snipContents(winId) { const rec = snipState.get(winId); return rec && !rec.view.webContents.isDestroyed() ? rec.view.webContents : null; },
    suggestContents(winId) {
      const overlay = windows.get(winId)?.suggestView;
      return overlay?.attached ? overlay.view.webContents : null;
    },
    chromeH(winId) { const st = windows.get(winId); return (st && st.chromeH) || null; },
    railW(winId) { const st = windows.get(winId); return st ? railW(st) : null; },
    // The inspector's fallback panel (a Dexerion page we host), for tests.
    panelContents(winId) {
      const st = windows.get(winId);
      const ins = st && st.inspector;
      const w = ins && ins.win;
      return Boolean(ins && ins.fallback && w && !w.isDestroyed()) ? w.webContents : null;
    },
    // Where the page actually sits — lets a test prove the view starts exactly
    // where the rail ends instead of trusting two hardcoded numbers to agree.
    tabBounds(winId) {
      const st = windows.get(winId);
      const t = st && st.tabs.get(st.active);
      if (!t) return null;
      try { return t.view.getBounds(); } catch { return null; }
    },
    refreshPomodoro, maybeOpenWelcome, pomoState() { return pomodoro.state(); },
    _pomodoro: pomodoro,
    _test: {
      resolveInput,
      // The page context menu, so a test can read its labels and drive an item
      // without a real right-click.
      contextMenu(winId, tabId, params) {
        const st = windows.get(winId);
        const t = st && st.tabs.get(tabId || (st && st.active));
        if (!t || !t.view) return null;
        return contextMenuFor(winId, t.id, t.view.webContents, params || {});
      },
      // Forcing a sleep sweep from a test (0 = only idle rules apply).
      sleepSweep(maxIdleMs) { sleepSweep(maxIdleMs); return true; },
      // Memory Saver: forced sweeps for tests (fake total, optional floor).
      memorySweep(forcedTotalMB, floorMs) { return memorySweep(forcedTotalMB, floorMs); },
      memReport() { return buildMemoryReport(); },
      // Reads Chromium's DevTools document in our host window: if its tab bar is
      // there, the frontend really rendered inside Dexerion's frame.
      devToolsProbe(winId) {
        const st = windows.get(winId);
        const ins = st && st.inspector;
        if (!ins || !ins.win || ins.win.isDestroyed()) return Promise.resolve({ tabs: false, nodes: 0 });
        // Every leg of the probe is individually bounded: a wedged renderer (or
        // a CDP command that never settles) must make the probe report "no
        // evidence", never hang the caller — an unbounded await here froze the
        // whole self-test for as long as the surface stayed stuck.
        const bounded = (p, ms, fallback) => Promise.race([
          Promise.resolve(p).catch(() => fallback),
          new Promise((r) => setTimeout(() => r(fallback), ms)),
        ]);
        // The frontend renders inside shadow roots, so a plain querySelector sees
        // nothing: walk every root. `selected` is the node the inspector picked -
        // the same thing the Elements panel highlights.
        const dom = bounded(ins.win.webContents.executeJavaScript(`(() => {
          const all = [];
          const walk = (root) => { for (const el of root.querySelectorAll('*')) { all.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
          try { walk(document); } catch (e) {}
          const has = (c) => all.some(e => e.classList && e.classList.contains(c));
          const sel = all.find(e => e.classList && e.classList.contains('selected') && /h1|head|Alpha|Bravo/i.test(e.textContent || ''));
          return {
            tabs: has('tabbed-pane') || has('main-tabbed-pane'),
            nodes: all.filter(e => e.classList && e.classList.contains('tree-outline')).length,
            selected: sel ? String(sel.textContent || '').trim().slice(0, 80) : '',
            title: document.title,
          };
        })()`), 6000, { tabs: false, nodes: 0, selected: '' });
        // The page-JS walk comes up empty on a fully working inspector: the
        // DevTools frontend uses **closed** shadow roots, which page JavaScript
        // cannot traverse — while a screenshot of this same window shows
        // Elements/Styles for h1#head. CDP's DOM domain can pierce shadow trees
        // regardless of closedness, so the probe reads the document a second
        // time over the debugger and uses that when it finds the chrome.
        let attachedHere = false;
        const pierced = (async () => {
          const wc = ins.win.webContents;
          try {
            if (!wc.debugger.isAttached()) { wc.debugger.attach('1.3'); attachedHere = true; }
            const res = await bounded(wc.debugger.sendCommand('DOM.getDocument', { depth: 60, pierce: true }), 8000, null);
            if (!res) return null;
            const root = res && res.root;
            if (!root) return null;
            let tabs = false;
            let nodes = 0;
            let selected = '';
            const textOf = (n, depth) => {
              if (depth > 8 || !n) return '';
              let out = '';
              for (const c of n.childNodes || []) out += c.nodeValue || '';
              for (const c of n.children || []) out += textOf(c, depth + 1);
              for (const s of n.shadowRoots || []) out += textOf(s, depth + 1);
              return out;
            };
            const walk = (n) => {
              if (!n) return;
              const attrs = n.attributes || [];
              let cls = ' ';
              for (let i = 0; i + 1 < attrs.length; i += 2) if (attrs[i] === 'class') cls += attrs[i + 1] + ' ';
              if (/(^| )tabbed-pane( |$)/.test(cls) || /main-tabbed-pane/.test(cls)) tabs = true;
              if (/tree-outline/.test(cls)) nodes += 1;
              if (!selected && /\bselected\b/.test(cls)) {
                const t = textOf(n, 0).replace(/\s+/g, ' ').trim();
                if (/h1|head|Alpha|Bravo/i.test(t)) selected = t.slice(0, 80);
              }
              for (const c of n.children || []) walk(c);
              for (const s of n.shadowRoots || []) walk(s);
              if (n.contentDocument) walk(n.contentDocument);
            };
            walk(root);
            return { tabs, nodes, selected };
          } catch {
            return null;
          } finally {
            if (attachedHere) { try { wc.debugger.detach(); } catch { /* best effort */ } }
          }
        })();
        // What the person actually sees, independent of any probe: distinct
        // colours in a capture of the panel (a blank frontend is one or two
        // colours, a rendered one is dozens). This stays the last-resort
        // evidence so a closed-root frontend can never read as "blank".
        const painted = bounded(ins.win.webContents.capturePage()
          .then((img) => {
            const bmp = typeof img.toBitmap === 'function' ? img.toBitmap() : img.getBitmap();
            const seen = new Set();
            for (let i = 0; i + 3 < bmp.length; i += 4 * 97) seen.add(bmp[i] + ',' + bmp[i + 1] + ',' + bmp[i + 2]);
            return seen.size > 8;
          }), 6000, false);
        return Promise.all([dom, painted, pierced]).then(([d, ok, cdp]) => {
          const base = cdp && (cdp.tabs || cdp.nodes || cdp.selected) ? cdp : d;
          return {
            ...base,
            painted: ok,
            pierced: Boolean(cdp),
            evidence: cdp && cdp.tabs ? 'pierced' : (d.tabs ? 'shadow-walk' : (ok ? 'painted' : 'none')),
          };
        });
      },
      devToolsShot(winId, file) {
        const st = windows.get(winId);
        const ins = st && st.inspector;
        if (!ins || !ins.win || ins.win.isDestroyed()) return Promise.resolve({ file: '', colours: 0 });
        return ins.win.webContents.capturePage()
          .then((img) => {
            fs.writeFileSync(file, img.toPNG());
            // A loaded-but-blank frontend and a working one look the same to the
            // DOM; sampling distinct colours tells them apart.
            const bmp = typeof img.toBitmap === 'function' ? img.toBitmap() : img.getBitmap();
            const seen = new Set();
            for (let i = 0; i + 3 < bmp.length; i += 4 * 97) seen.add(bmp[i] + ',' + bmp[i + 1] + ',' + bmp[i + 2]);
            return { file, colours: seen.size };
          })
          .catch((e) => ({ file: 'ERR ' + e.message, colours: 0 }));
      },
      // Screenshot an ordinary tab page. WebContentsView has no capture surface
      // of its own, so this goes through the debugger protocol, which renders the
      // page regardless of how the view is composited.
      pageShot(winId, file) {
        const st = windows.get(winId);
        const t = st && st.tabs.get(st.active);
        if (!t) return Promise.resolve('ERR no tab');
        const wc = t.view.webContents;
        return (async () => {
          try {
            if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
            const res = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(file, Buffer.from(res.data, 'base64'));
            return file;
          } catch (e) { return 'ERR ' + (e && e.message); }
          finally { try { wc.debugger.detach(); } catch {} }
        })();
      },
    },
    _accounts: { listAccounts, accData, saveAcc, sesFor, getAccountMeta, createAccount, googleStatus },
    _logins: { vault: credentialVault, profileLogins },
    _power: { state: powerState, apply: applyPowerPlan, markInteraction, markWindowEvent, setWindowViewsVisible },
  };
}

module.exports = { createBrowser, googleUrl, GOOGLE_SERVICES, parsePopupFeatures, classifyWindowOpen, buildPopupBounds, clampPopupSize, resolvePopupSize };

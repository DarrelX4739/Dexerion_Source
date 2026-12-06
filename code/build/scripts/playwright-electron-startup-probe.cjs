'use strict';

// Opt-in CI fixture for the locked Playwright 1.65.0 server bundle. Add
// boundary markers in memory only. No changes to the app or installed files.
const Module = require('node:module');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const points = [
  ['const browser = await progress2.race(CRBrowser.connect(this.attribution.playwright, chromeTransport, browserOptions));',
    'chromium:initialize:begin', 'chromium:initialize:ok'],
  ['await session.send("Target.getTargetInfo");', 'chromium:target-barrier:begin', 'chromium:target-barrier:ok'],
  ['await browser._waitForAllPagesToBeInitialized();', 'chromium:initial-pages:begin', 'chromium:initial-pages:ok'],
  ['await progress2.race(app.initialize());', 'node:initialize:begin', 'node:initialize:ok'],
  ['await this._nodeSession.send("Runtime.enable", {});', 'node:runtime-enable:begin', 'node:runtime-enable:ok'],
  ['await this._nodeSession.send("Runtime.evaluate", { expression: "__playwright_run()" });',
    'node:playwright-run:begin', 'node:playwright-run:ok'],
];
const marker = staticName => 'process.stderr.write(' + JSON.stringify('[startup-boundary] ' + staticName + '\n') + ');';

// page ID is an ordinal scoped to one Chromium connection. No original
// target IDs, paths, hosts, query strings or URL text leave the probe.
function initialPageCategory(value) {
  const url = typeof value === 'string' ? value : null;
  if (url === null) return 'unknown';
  if (url === '' || url === ':') return 'initial-empty';
  if (/^about:blank(?:[?#]|$)/i.test(url)) return 'about-blank';
  if (/(?:^|\/)options-menu\.html(?:[?#]|$)/i.test(url) && /^file:/i.test(url)) return 'options-menu';
  if (/^file:\/\//i.test(url)) return /(?:^|\/)shell\.html(?:[?#]|$)/i.test(url) ? 'shell' : 'local-file';
  const internal = /^dexerion:\/\/([^/?#]+)/i.exec(url)?.[1]?.toLowerCase();
  if (internal) {
    if (['newtab', 'new-tab', 'bookmarks', 'settings', 'welcome'].includes(internal)) {
      return internal === 'newtab' ? 'new-tab' : internal;
    }
    return 'internal';
  }
  if (/^dexsite:/i.test(url)) return 'preview';
  if (/^chrome-extension:/i.test(url)) return 'extension';
  if (/^devtools:/i.test(url)) return 'devtools';
  // Fixed, synthetic Search restart response, not URL text. Keeping this
  // separate can distinguish a ready fixture document from a pending page.
  if (/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/fallback\?q=(?:!|%21)manual$/.test(url)) return 'search-loopback-fixture';
  if (/^https?:/i.test(url)) return 'web';
  return 'other';
}

function pageDetail(state, crPage, phase, url) {
  try {
    const owner = crPage._browserContext._browser;
    if (owner.options.name !== 'electron') return;
    let run = state.get(owner);
    if (!run) {
      run = { ids:new WeakMap(), next:0, count:0 };
      state.set(owner, run);
    }
    if (run.count >= 100) {
      if (run.count++ === 100) process.stderr.write('[startup-page-limit]\n');
      return;
    }
    let id = run.ids.get(crPage);
    if (!id) { id = ++run.next; run.ids.set(crPage, id); }
    if (url === undefined) {
      try { url = crPage._page.mainFrame().url(); } catch { /* frame does not yet exist */ }
    }
    run.count++;
    process.stderr.write('[startup-page] ' + id + ' ' + phase + ' ' + initialPageCategory(url) + '\n');
  } catch { /* diagnostics must not throw into startup */ }
}

const initialWait = 'await Promise.all([...this._crPages.values()].map((crPage) => crPage._page.waitForInitializedOrError()));';
const pageCreated = 'this._crPages.set(targetInfo.targetId, crPage);';
const pageDetached = 'const crPage = this._crPages.get(targetId);\n        if (crPage) {\n          this._crPages.delete(targetId);';
const frameCommit = 'this._page.frameManager.frameCommittedNewDocumentNavigation(framePayload.id, framePayload.url + (framePayload.urlFragment || ""), framePayload.name || "", framePayload.loaderId, initial);';
const initialGate = 'const isInitialEmptyPage = this._isMainFrame() && (this._page.mainFrame().url() === ":" || this._page.mainFrame().url() === "");';
const waitNav = 'promises2.push(this._firstNonInitialNavigationCommittedPromise);';
const beforeFrameTree = 'let lifecycleEventsEnabled;';
const rendererListeners = 'this._addRendererListeners();';

function applyInitialShellCommit(session, targetUrl, frame, fromSnapshot = false) {
  const current = session._page.mainFrame();
  if (!frame?.loaderId || !frame.id || frame.parentId || initialPageCategory(current.url()) !== 'initial-empty' ||
      initialPageCategory(targetUrl) !== 'shell' || frame.url !== targetUrl) return false;
  if (frame.id !== current._id) {
    // Only an authoritative root snapshot from the original CDP session can
    // repair a provisional frame ID. A buffered event alone cannot do that.
    if (!fromSnapshot || frame.id !== session._targetId) return false;
    session._onFrameAttached(frame.id, null);
  }
  session._onFrameNavigated(frame, false);
  return session._page.mainFrame().url() === targetUrl;
}

// Chromium can emit the shell commit after it snapshots the initial empty
// document and before Playwright registers Page.frameNavigated. Keep that
// event on the same session long enough to hand it to Playwright's listener.
function bufferInitialShellCommit(session) {
  let frame;
  const record = event => {
    if (!event.frame.parentId && initialPageCategory(event.frame.url) === 'shell') frame = event.frame;
  };
  session._client.on('Page.frameNavigated', record);
  return targetUrl => {
    session._client.removeListener('Page.frameNavigated', record);
    return applyInitialShellCommit(session, targetUrl, frame);
  };
}

async function reconcileInitialShellFrame(session, targetUrl) {
  if (initialPageCategory(targetUrl) !== 'shell' ||
      initialPageCategory(session._page.mainFrame().url()) !== 'initial-empty') return false;
  const { frameTree } = await session._client.send('Page.getFrameTree').catch(() => ({}));
  return applyInitialShellCommit(session, targetUrl, frameTree?.frame, true);
}

function instrument(source) {
  const anchors = [...points.map(([anchor]) => anchor), initialWait, pageCreated, pageDetached,
    frameCommit, initialGate, waitNav, beforeFrameTree, rendererListeners];
  if (!anchors.every(anchor => source.indexOf(anchor) >= 0 && source.indexOf(anchor) === source.lastIndexOf(anchor))) return null;
  for (const [anchor, begin, end] of points) source = source.replace(anchor, marker(begin) + anchor + marker(end));
  source = source
    .replace(pageCreated, pageCreated + '__dexStartupPage(crPage,"created",targetInfo.url);if(targetInfo.openerId)__dexStartupPage(crPage,"has-opener",targetInfo.url);if(targetInfo.subtype==="prerender")__dexStartupPage(crPage,"prerender",targetInfo.url);')
    .replace(pageDetached, pageDetached + '__dexStartupPage(crPage,"detached");')
    .replace(frameCommit, frameCommit + 'if(this._isMainFrame()&&!framePayload.parentId)__dexStartupPage(this._crPage,initial?"initial-frame":"committed-frame",framePayload.url);')
    .replace(initialGate, initialGate + 'if(this._isMainFrame())__dexStartupPage(this._crPage,isInitialEmptyPage?"gate-initial-empty":"gate-initial-committed");')
    .replace(waitNav, `if(this._isMainFrame()){
      void Promise.all(promises2).then(()=>__dexStartupPage(this._crPage,"commands-ready"),()=>__dexStartupPage(this._crPage,"commands-error"));
      void this._firstNonInitialNavigationCommittedPromise.then(()=>__dexStartupPage(this._crPage,"navigation-settled"),()=>__dexStartupPage(this._crPage,"navigation-rejected"));
    }` + waitNav)
    .replace(initialWait, `await Promise.all([...this._crPages.values()].map(crPage => {
      const idle = crPage._page.waitForInitializedOrError();
      __dexStartupPage(crPage,'waiting');
      void idle.then(value => __dexStartupPage(crPage,value instanceof Error?'resolved-error':'ready'),
        () => __dexStartupPage(crPage,'rejected'));
      return idle;
    }));`);
  // CRPage is associated with its original target before its asynchronous
  // FrameSession initialization reaches the wait above.
  source = source.replace(pageCreated, pageCreated + '__dexStartupShellTargets.set(crPage,targetInfo.url);')
    .replace(beforeFrameTree, beforeFrameTree + `const __dexApplyCommit = process.platform==="win32" &&
      this._isMainFrame() && browserOptions.name==="electron" ? bufferInitialShellCommit(this) : null;`)
    .replace(rendererListeners, rendererListeners + '__dexApplyCommit?.(__dexStartupShellTargets.get(this._crPage));')
    .replace(waitNav, `if(__dexApplyCommit){
      void Promise.all(promises2).then(()=>reconcileInitialShellFrame(this,__dexStartupShellTargets.get(this._crPage))).catch(()=>{});
    }` + waitNav);
  return source + '\n' + initialPageCategory.toString() + '\n' + pageDetail.toString() + '\n' +
    [applyInitialShellCommit, bufferInitialShellCommit, reconcileInitialShellFrame].map(String).join('\n') +
    '\nconst __dexStartupShellTargets=new WeakMap();const __dexStartupPageState=new WeakMap();function __dexStartupPage(...args) {pageDetail(__dexStartupPageState,...args);}\n';
}

function install() {
  // Resolve relative to Playwright's package so hoisted and nested installs
  // both identify the same locked module that @playwright/test uses.
  const fromTests = Module.createRequire(require.resolve('@playwright/test/package.json'));
  const fromPlaywright = Module.createRequire(fromTests.resolve('playwright/package.json'));
  const corePackage = fromPlaywright.resolve('playwright-core/package.json');
  if (JSON.parse(readFileSync(corePackage, 'utf8')).version !== '1.65.0') {
    process.stderr.write('[startup-boundary] probe-unavailable\n');
    return;
  }
  const core = path.join(path.dirname(corePackage), 'lib', 'coreBundle.js');
  const original = Module._extensions['.js'];
  Module._extensions['.js'] = function (module, filename) {
    if (filename !== core) return original(module, filename);
    Module._extensions['.js'] = original;
    const next = instrument(readFileSync(filename, 'utf8'));
    if (next === null) {
      process.stderr.write('[startup-boundary] probe-unavailable\n');
      return original(module, filename);
    }
    process.stderr.write('[startup-boundary] probe-active\n');
    return module._compile(next, filename);
  };
}

if (process.env.DEX_E2E_STARTUP_DETAIL === '1') install();
module.exports = { instrument, initialPageCategory, bufferInitialShellCommit, reconcileInitialShellFrame };

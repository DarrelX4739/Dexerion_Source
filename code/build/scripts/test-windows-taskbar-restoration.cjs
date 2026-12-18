'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../code/src/main/browser.js'), 'utf8');

function section(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  assert(start >= 0 && end > start, 'Use the current browser window handlers, not a test reimplementation.');
  return source.slice(start, end);
}

const rect = (x, y, width, height) => ({ x, y, width, height });
const primary = rect(0, 0, 1280, 800);
const taskbar = rect(0, 0, 1280, 752);
function fixture(saved, { maximized = false, platform = 'win32' } = {}) {
  let monitor = { bounds: primary, workArea: primary };
  let fullscreen = false, wasMaximized = maximized;
  const timers = new Map(), actions = [], probe = [], chrome = [];
  const win = new EventEmitter();
  Object.assign(win, {
    isDestroyed: () => false,
    isMaximized: () => wasMaximized,
    isFullScreen: () => fullscreen,
    isMaximizable: () => true,
    getNormalBounds: () => saved,
    getBounds: () => saved,
    maximize() { actions.push(['maximize']); wasMaximized = true; },
    restore() { actions.push(['restore']); wasMaximized = false; },
    unmaximize() { actions.push(['unmaximize']); wasMaximized = false; },
    rejectNextExit: false,
    setFullScreen(on) {
      actions.push(['fullscreen', on]);
      if (!on && this.rejectNextExit) { this.rejectNextExit = false; return; }
      fullscreen = on;
      wasMaximized = false;
    },
    setBounds(bounds) { actions.push(['bounds', { ...bounds }]); },
    webContents: new EventEmitter(),
  });
  win.webContents.send = (channel, on) => { if (channel === 'dex:html-fullscreen') chrome.push(on); };
  const st = { id: 1, win, tabs: new Map() };
  const handlers = new Map(), contentInputs = new Map();
  const ctx = vm.createContext({
    windows: new Map([[st.id, st]]), process: { platform },
    snipInputLocked: () => false, selectSplitPane() {}, closeShellSuggestions() {},
    screen: { getDisplayMatching(bounds) { probe.push({ ...bounds }); return monitor; } },
    clearTabIdentifier() {}, clearCredentialChoice() {}, closeOptionsMenu() {}, layout() {},
    setTimeout(fn, ms) { const id = Symbol(ms); timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
    broadcastOverlayFullscreen() {}, popupWindows: new Set(), popupFsRestore: new WeakMap(),
    parityShell: () => st, ipcMain: { handle(name, fn) { handlers.set(name, fn); } },
  });
  vm.runInContext(
    section('  const FS_HEAL_MS', '  function openReportOverlay(') +
    section('  function trackPopupWindow(', '  // Hidden blank pre-opens') +
    section("  ipcMain.handle('dex:browser-command',", "  const libraryPages="),
    ctx,
  );
  function input(tabId) {
    if (contentInputs.has(tabId)) return contentInputs.get(tabId);
    const wc = new EventEmitter();
    wc.executeJavaScript = (source, gesture) => {
      assert.equal(source, 'document.exitFullscreen()');
      assert.equal(gesture, true);
      actions.push(['document-exit', tabId]);
      return Promise.resolve();
    };
    ctx.inputFixture = { wc, winId: st.id, tabId };
    vm.runInContext(
      '{ const { wc, winId, tabId } = inputFixture;\n' +
      section("    wc.on('before-input-event', (ev, input) => {\n      if (!input) return;", '    watchOptionsMenuKeys(windows.get(winId), wc);') +
      section('    // Video fullscreen in this tab: the transitions below own the window', "    // Chrome's loading signal") +
      '\n}', ctx,
    );
    contentInputs.set(tabId, wc);
    return wc;
  }
  return {
    win, st, actions, probe, chrome, ctx,
    mediaEnter(tabId = 'video') { input(tabId).emit('enter-html-full-screen'); },
    mediaLeave(tabId = 'video') { input(tabId).emit('leave-html-full-screen'); },
    keyEscape(tabId = 'video') { input(tabId).emit('before-input-event', {}, { type: 'keyDown', key: 'Escape' }); },
    runNextTimer(delay) {
      const first = timers.entries().next().value;
      assert.ok(first);
      const [id, cb] = first;
      assert.equal(id.description, String(delay));
      timers.delete(id);
      cb();
    },
    workArea(workArea, bounds = primary) { monitor = { bounds, workArea }; },
    pendingTimer() { assert.equal(timers.size, 1); return timers.values().next().value; },
    runTimers() { for (const [id, fn] of timers) { timers.delete(id); fn(); } },
    command(action) { return handlers.get('dex:browser-command')({}, action); },
    enter() { ctx.enterHtmlFullscreen(st.id, 'video'); },
    exit() { ctx.exitHtmlFullscreen(st.id); },
  };
}

test('leaving HTML fullscreen respects a newly reserved bottom taskbar and keeps the shell state', () => {
  const f = fixture(primary);
  f.enter();
  assert.equal(f.win.isFullScreen(), true);
  f.workArea(taskbar);
  f.exit();
  f.runTimers();
  assert.deepEqual(f.actions, [['fullscreen', true], ['fullscreen', false], ['bounds', taskbar]]);
  assert.deepEqual(f.probe, [primary]);
  assert.deepEqual(f.chrome, [true, false]);
  assert.equal(f.win.isFullScreen(), false);
});

test('restoring against a bottom taskbar can shift rather than shrink a normal window', () => {
  const saved = rect(200, 200, 950, 580);
  const f = fixture(saved);
  f.enter();
  f.workArea(taskbar);
  f.exit();
  assert.deepEqual(f.actions.at(-1), ['bounds', rect(200, 172, 950, 580)]);
});

test('left, right and top reservations on a negative-origin display are respected', () => {
  const display = rect(-1280, -180, 1280, 800);
  for (const workArea of [
    rect(-1232, -180, 1232, 800),
    rect(-1280, -180, 1232, 800),
    rect(-1280, -132, 1280, 752),
  ]) {
    const f = fixture(display);
    f.enter();
    f.workArea(workArea, display);
    f.exit();
    assert.deepEqual(f.actions.at(-1), ['bounds', workArea]);
  }
});

test('unobstructed bounds and an auto-hidden taskbar do not change normal size or position', () => {
  for (const [saved, workArea] of [
    [rect(100, 100, 900, 600), taskbar],
    [primary, primary],
    [rect(-120, 100, 1250, 620), taskbar], // cross-display edge without a reservation
    [rect(1280, 740, 600, 450), taskbar], // outside the reported monitor, no strip intersection
  ]) {
    const f = fixture(saved);
    f.enter();
    f.workArea(workArea);
    f.exit();
    assert.deepEqual(f.actions.at(-1), ['bounds', saved]);
  }
});

test('normal and maximized F11, and normal maximize/restore, remain native window operations', async () => {
  const f = fixture(primary);
  f.workArea(taskbar);
  await f.command('maximize-restore-window');
  await f.command('maximize-restore-window');
  assert.deepEqual(f.actions, [['maximize'], ['unmaximize']]);
  assert.deepEqual(f.probe, []);
  for (const maximized of [false, true]) {
    const f11 = fixture(primary, { maximized });
    f11.workArea(taskbar);
    await f11.command('fullscreen');
    assert.equal(f11.win.isFullScreen(), true);
    await f11.command('fullscreen');
    assert.equal(f11.win.isFullScreen(), false);
    assert.deepEqual(f11.actions, [['fullscreen', true], ['fullscreen', false]]);
    assert.deepEqual(f11.probe, []);
  }
});

test('a previously maximized video window restores with native maximize, not custom bounds', () => {
  const f = fixture(primary, { maximized: true });
  f.enter();
  f.workArea(taskbar);
  f.exit();
  assert.deepEqual(f.actions, [['fullscreen', true], ['fullscreen', false], ['maximize']]);
  assert.deepEqual(f.probe, []);
});

test('the existing fullscreen exit retry uses the newest work area too', () => {
  const f = fixture(primary);
  f.enter();
  f.win.rejectNextExit = true;
  f.exit();
  f.workArea(taskbar);
  f.runTimers();
  assert.equal(f.win.isFullScreen(), false);
  assert.deepEqual(f.actions.slice(-2), [['fullscreen', false], ['bounds', taskbar]]);
});

test('leaving a fullscreen preview restores normal bounds without covering the taskbar', () => {
  const overlay = fixture(primary, { maximized: true });
  overlay.workArea(taskbar);
  overlay.ctx.exitOverlayFullscreen(overlay.st, { fullscreen: true, priorBounds: primary, priorMaximized: false });
  assert.deepEqual(overlay.actions, [['restore'], ['bounds', taskbar]]);
});

test('leaving HTML fullscreen in a popup respects the taskbar too', () => {
  const popup = fixture(primary);
  popup.ctx.trackPopupWindow(popup.st, popup.win);
  popup.win.webContents.emit('enter-html-full-screen');
  popup.workArea(taskbar);
  popup.win.webContents.emit('leave-html-full-screen');
  assert.deepEqual(popup.actions, [['fullscreen', true], ['fullscreen', false], ['bounds', taskbar]]);
});

test('Linux and macOS fullscreen restores do not inspect or change the saved window bounds', () => {
  for (const platform of ['linux', 'darwin']) {
    const f = fixture(primary, { platform });
    f.enter();
    f.workArea(taskbar);
    f.exit();
    assert.deepEqual(f.actions.at(-1), ['bounds', primary]);
    assert.deepEqual(f.probe, []);
  }
});

test('a completed video exit must not undo a subsequent intentional F11 before its heal timer', async () => {
  const f = fixture(primary);
  f.enter();
  f.workArea(taskbar);
  f.exit();
  assert.equal(f.win.isFullScreen(), false);
  await f.command('fullscreen');
  assert.equal(f.win.isFullScreen(), true);
  const before = f.actions.length;
  f.workArea(rect(48, 0, 1232, 800));
  f.runTimers();
  assert.deepEqual(f.actions.slice(before), [], 'old video timer uses a new fullscreen owner and old normal geometry');
  assert.equal(f.win.isFullScreen(), true);
});

test('a completed video exit must not undo a newly entered tab fullscreen before its heal timer', () => {
  const f = fixture(primary, { maximized: true });
  f.enter();
  f.exit();
  assert.equal(f.win.isFullScreen(), false);
  assert.equal(f.win.isMaximized(), true);
  f.enter();
  assert.equal(f.st.htmlFullscreen, true);
  const before = f.actions.length;
  f.runTimers();
  assert.deepEqual(f.actions.slice(before), [], 'old fullscreen exit still owns geometry during newer video session');
  assert.equal(f.win.isFullScreen(), true);
  assert.equal(f.st.htmlFullscreen, true);
});

test('a superseded video retry cannot consume a newer real exit recovery', () => {
  const f = fixture(primary);
  f.enter();
  f.exit();
  const stale = f.pendingTimer();
  f.enter();
  f.win.rejectNextExit = true;
  f.exit();
  assert.equal(f.win.isFullScreen(), true);
  const before = f.actions.length;
  stale();
  assert.deepEqual(f.actions.slice(before), []);
  assert.equal(f.win.isFullScreen(), true);
  f.workArea(taskbar);
  f.runTimers();
  assert.equal(f.win.isFullScreen(), false);
  assert.deepEqual(f.actions.slice(before), [['fullscreen', false], ['bounds', taskbar]]);
});

test('a native fullscreen exit attempt does not retire an outstanding video recovery', async () => {
  const f = fixture(primary);
  f.enter();
  f.win.rejectNextExit = true;
  f.exit();
  assert.equal(f.win.isFullScreen(), true);
  f.win.rejectNextExit = true;
  await f.command('fullscreen');
  assert.equal(f.win.isFullScreen(), true);
  const before = f.actions.length;
  f.workArea(taskbar);
  f.runTimers();
  assert.equal(f.win.isFullScreen(), false);
  assert.deepEqual(f.actions.slice(before), [['fullscreen', false], ['bounds', taskbar]]);
});

test('an old Escape cannot leave a fresh HTML fullscreen on the same tab', () => {
  const f = fixture(primary);
  f.mediaEnter();
  f.keyEscape();
  f.mediaLeave();
  f.mediaEnter();
  const before = f.actions.length;
  f.runNextTimer(350);
  assert.deepEqual(f.actions.slice(before), []);
  assert.deepEqual(f.chrome, [true, false, true]);
  assert.equal(f.st.htmlFullscreen, true);
  assert.equal(f.win.isFullScreen(), true);
});

test('a matching Escape still recovers a lost leave event and only one later window retry', () => {
  const f = fixture(primary);
  f.mediaEnter();
  f.keyEscape();
  f.keyEscape(); // ordinary distinct presses before the same fallback settles
  f.mediaEnter(); // duplicate report, not a fresh session
  f.win.rejectNextExit = true;
  f.runNextTimer(350);
  assert.deepEqual(f.chrome, [true, false]);
  assert.equal(f.st.htmlFullscreen, false);
  assert.equal(f.win.isFullScreen(), true);
  const before = f.actions.length;
  f.runNextTimer(350);
  assert.deepEqual(f.actions.slice(before), []);
  f.workArea(taskbar);
  f.runNextTimer(400);
  assert.deepEqual(f.actions.slice(before), [['fullscreen', false], ['bounds', taskbar]]);
  assert.equal(f.win.isFullScreen(), false);
  assert.deepEqual(f.actions.filter(([kind]) => kind === 'document-exit'), [['document-exit', 'video']]);
});

test('ordinary media leave and a different-tab fullscreen do not consume old Escape', () => {
  for (const next of [null, 'other']) {
    const f = fixture(primary);
    f.mediaEnter();
    f.keyEscape();
    f.mediaLeave();
    if (next) f.mediaEnter(next);
    const before = f.actions.length;
    f.runNextTimer(350);
    assert.deepEqual(f.actions.slice(before), []);
    assert.equal(f.win.isFullScreen(), Boolean(next));
    assert.equal(f.st.htmlFullscreenTab, next);
  }
});

'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { test } = require('node:test');
const { createReleaseNotice, releaseNotice, scheduleReleaseStartup } = require('../../code/src/main/whats-new');
const { findLaunchUrls } = require('../../code/src/main/defaultbrowser');

function testWindow() {
  const win = new EventEmitter();
  Object.assign(win, {
    closed: false, minimized: false, visible: true,
    isDestroyed() { return this.closed; },
    isMinimized() { return this.minimized; },
    isVisible() { return this.visible; },
  });
  return win;
}

const turn = () => new Promise(resolve => setImmediate(resolve));

test('release highlights are version-specific, use exact release branding, and never replay on downgrade', () => {
  const notice = releaseNotice('1.0.0');
  assert.equal(notice.title, 'What’s New');
  assert.equal(notice.message, 'What’s New in Dexerion S1.0.0');
  assert.match(notice.detail, /Dexi/);
  assert.deepEqual(notice.buttons, ['Got it']);
  assert.equal(notice.defaultId, 0);
  // Escape and native window-close take the same non-destructive path as Got it.
  assert.equal(notice.cancelId, 0);
  for (const version of ['1.0.0', '1.0.1', '1.0.10']) assert.equal(releaseNotice('1.0.0', version), null);
  assert.equal(releaseNotice('1.0.2', '1.0.10'), null);
  const newer = releaseNotice('1.0.10', '1.0.2');
  assert.equal(newer.message, 'What’s New in Dexerion S1.0.10');
  assert.doesNotMatch(newer.detail, /Dexi|Reading List/);
  for (const version of ['S1.0.0', '1.0', '1.0.0-beta', '1.0.01', '1.0.0\n', 1]) {
    assert.equal(releaseNotice(version, null), null);
  }
  assert.ok(releaseNotice('1.0.0', { bogus: 'stored value' }));
});

test('clean install, update, restart, and recovery use a persisted per-profile version high-water mark', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-whats-new-profile-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = require.resolve('../../code/src/main/profile');
  const requireFromSource = createRequire(file);
  const module = { exports: {} };
  new Function('require', 'module', '__dirname', fs.readFileSync(file, 'utf8'))(
    id => id === 'electron' ? { app: { getPath: () => root } } : requireFromSource(id), module, path.dirname(file));
  const { ProfileStore } = module.exports;
  const settings = path.join(root, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ autoUpdate: false, restoreSession: false, otherSetting: 'Keep me' }));
  const notifications = [];
  async function boot(version) {
    const profile = new ProfileStore();
    profile.load();
    const show = createReleaseNotice({
      version, readSeen: () => profile.data.settings.whatsNewSeenVersion,
      saveSeen: value => profile.saveSettingsPatch({ whatsNewSeenVersion: value }),
      async show(_win, payload) { notifications.push(payload.message); return { response: payload.cancelId }; },
    });
    return show(testWindow());
  }
  assert.equal(await boot('1.0.0'), true);
  assert.equal(await boot('1.0.0'), false);
  assert.equal(await boot('1.0.1'), true);
  assert.equal(await boot('1.0.1'), false);
  assert.equal(await boot('1.0.2'), true);
  assert.equal(await boot('1.0.0'), false);
  assert.equal(await boot('1.0.2'), false);
  assert.deepEqual(notifications, ['What’s New in Dexerion S1.0.0', 'What’s New in Dexerion S1.0.1', 'What’s New in Dexerion S1.0.2']);
  const saved = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.equal(saved.whatsNewSeenVersion, '1.0.2');
  assert.equal(saved.autoUpdate, false);
  assert.equal(saved.restoreSession, false);
  assert.equal(saved.otherSetting, 'Keep me');
  assert.equal(fs.existsSync(settings + '.tmp'), false);
});

test('concurrent shells show one native dialog and never regress a higher version while it is open', async () => {
  let resolve;
  let seen;
  let saves = 0;
  let dialogs = 0;
  const show = createReleaseNotice({
    version: '1.0.1', readSeen: () => seen, saveSeen: () => { saves++; return true; },
    show() {
      dialogs++;
      return new Promise(finish => { resolve = finish; });
    },
  });
  const first = show(testWindow());
  const second = show(testWindow());
  assert.equal(first, second);
  await turn();
  assert.equal(dialogs, 1);
  seen = '1.0.2';
  resolve({ response: 0 });
  assert.equal(await first, false);
  assert.equal(saves, 0);
});

test('an unshown or failed notice is not acknowledged, and the next process can retry a failed write', async () => {
  let attempt = 0;
  let saved = 0;
  const a = createReleaseNotice({
    version: '1.0.0', readSeen: () => undefined,
    saveSeen: () => { saved++; return false; },
    async show() { attempt++; return { response: 0 }; },
  });
  const win = testWindow();
  win.visible = false;
  assert.equal(await a(win), false);
  assert.equal(attempt, 0);
  win.visible = true;
  assert.equal(await a(win), false);
  assert.equal(await a(win), false);
  assert.equal(attempt, 1);
  assert.equal(saved, 1);
  const b = createReleaseNotice({
    version: '1.0.0', readSeen: () => undefined,
    saveSeen: () => { throw Error('must not write'); },
    async show() { throw Error('native presentation failed'); },
  });
  assert.equal(await b(win), false);
  const c = createReleaseNotice({
    version: '1.0.0', readSeen: () => undefined,
    saveSeen: () => { throw Error('must not write'); },
    async show() { return { response: 2 }; },
  });
  assert.equal(await c(win), false);
  const closed = createReleaseNotice({
    version: '1.0.0', readSeen: () => undefined,
    saveSeen: () => { saved++; return true; },
    async show() { win.closed = true; return { response: 0 }; },
  });
  assert.equal(await closed(win), false);
  assert.equal(saved, 1, 'closing the whole app does not acknowledge the modal');
});

test('an explicit local-file launch destination skips the notice without skipping the existing updater', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-whats-new-link-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const localPage = path.join(root, 'open destination.html');
  fs.writeFileSync(localPage, '<!doctype html><title>Launch fixture</title>');
  const urls = findLaunchUrls(['dexerion', '--user-data-dir=' + root, localPage]);
  assert.equal(urls.length, 1);
  assert.match(urls[0], /^file:.*open%20destination\.html$/);
  const events = [];
  const win = testWindow();
  scheduleReleaseStartup(win, {
    notice: () => { events.push('notice'); },
    hasLaunchTarget: () => urls.length > 0,
    check: () => { events.push('updater'); },
  });
  assert.deepEqual(events, []);
  await turn();
  assert.deepEqual(events, ['updater']);
});

test('a hidden launch waits for interactive focus and the updater never stacks over the popup', async () => {
  const events = [];
  const win = testWindow();
  win.minimized = true;
  let dismiss;
  scheduleReleaseStartup(win, {
    notice: () => {
      events.push('notice');
      return new Promise(finish => { dismiss = finish; });
    },
    hasLaunchTarget: () => false,
    check: () => { events.push('updater'); },
  });
  await turn();
  assert.deepEqual(events, []);
  win.minimized = false;
  win.emit('focus');
  assert.deepEqual(events, ['notice']);
  await turn();
  assert.deepEqual(events, ['notice']);
  dismiss();
  await turn();
  assert.deepEqual(events, ['notice', 'updater']);
  win.emit('focus');
  assert.deepEqual(events, ['notice', 'updater']);
});

test('a native dialog failure cannot suppress the independent startup update check', async () => {
  const events = [];
  const win = testWindow();
  scheduleReleaseStartup(win, {
    async notice() { throw Error('native dialog unavailable'); },
    hasLaunchTarget: () => false,
    check: () => { events.push('updater'); },
  });
  // Await both the scheduled run and the rejected dialog's continuation.
  await turn();
  await turn();
  assert.deepEqual(events, ['updater']);
});

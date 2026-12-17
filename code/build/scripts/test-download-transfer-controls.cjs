'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '../../code/src/main/browser.js'), 'utf8');
const start = source.indexOf("  ipcMain.handle('dex:download-cancel'");
const end = source.indexOf("  ipcMain.handle('dex:download-retry'", start);
assert.ok(start >= 0 && end > start);

function fixture({ recordState = 'progressing', nativeState = 'progressing', paused = false,
  active = true, resumable = false, live = true, completeOnPause = false } = {}) {
  const events = [];
  const handlers = new Map();
  const rec = { id: 'item', state: recordState, active, canResume: paused || resumable, bytesPerSecond: 10 };
  const event = { verifiedChrome: true };
  const native = {
    getState: () => nativeState,
    isPaused: () => paused,
    canResume: () => nativeState === 'progressing' ? paused : resumable,
    pause() {
      events.push('pause');
      if (completeOnPause) {
        items.delete(rec.id);
        Object.assign(rec, { state: 'completed', active: false, canResume: false });
      } else paused = true;
    },
    resume() {
      events.push('resume');
      paused = false;
      nativeState = 'progressing';
    },
    cancel() { events.push('cancel'); nativeState = 'cancelled'; },
  };
  const items = new Map(live ? [[rec.id, native]] : []);
  vm.runInNewContext(source.slice(start, end), {
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    needChrome(e) { if (e !== event) throw Error('not chrome'); },
    downloadItems: items, S: { downloads: [rec] },
    profile: { saveSoon() { events.push('save'); } }, notifyDownloads() { events.push('notify'); },
  });
  return { rec, native, events,
    act: (action, id = rec.id, e = event) => handlers.get('dex:download-' + action)(e, id),
  };
}

test('native Pause does not require native canResume, and reports actual resume eligibility', () => {
  const f = fixture();
  assert.equal(f.native.canResume(), false);
  assert.equal(f.act('resume'), false);
  assert.equal(f.act('pause'), true);
  assert.equal(f.native.isPaused(), true);
  assert.equal(f.rec.state, 'paused');
  assert.equal(f.rec.canResume, true);
  assert.equal(f.act('pause'), false);
  assert.equal(f.act('resume'), true);
  assert.equal(f.native.isPaused(), false);
  assert.equal(f.rec.state, 'progressing');
  assert.equal(f.rec.canResume, false);
  assert.deepEqual(f.events, ['pause', 'save', 'notify', 'resume', 'save', 'notify']);
});

test('Pause/Resume reject stale or terminal items, and preserve the existing Chrome gate', () => {
  for (const state of ['completed', 'cancelled', 'interrupted']) {
    const f = fixture({ nativeState: state, resumable: true });
    assert.equal(f.act('pause'), false);
    assert.equal(f.act('resume'), false);
    assert.deepEqual(f.events, []);
  }
  const stalePaused = fixture({ recordState: 'paused', nativeState: 'completed', resumable: true });
  assert.equal(stalePaused.act('resume'), false);
  for (const f of [fixture({ live: false }), fixture({ active: false }), fixture({ paused: true })]) {
    assert.equal(f.act('pause'), false);
    assert.deepEqual(f.events, []);
  }
  const f = fixture();
  assert.equal(f.act('pause', 'missing'), false);
  assert.throws(() => f.act('pause', 'item', {}), /not chrome/);
  assert.deepEqual(f.events, []);
});

test('interrupted Resume still uses native eligibility, and terminal state is not overwritten', () => {
  const interrupted = { nativeState: 'interrupted', recordState: 'interrupted' };
  assert.equal(fixture(interrupted).act('resume'), false);
  const resumable = fixture({ ...interrupted, resumable: true });
  assert.equal(resumable.act('resume'), true);
  assert.equal(resumable.rec.state, 'progressing');
  const terminal = fixture({ completeOnPause: true });
  assert.equal(terminal.act('pause'), false);
  assert.equal(terminal.rec.state, 'completed');
  assert.deepEqual(terminal.events, ['pause']);
  const cancelled = fixture({ recordState: 'paused', paused: true });
  assert.equal(cancelled.act('cancel'), true);
  assert.equal(cancelled.rec.state, 'cancelled');
  assert.equal(cancelled.rec.canResume, false);
  assert.equal(cancelled.act('resume'), false);
});

function downloadNotificationFixture(windows) {
  const start = source.indexOf('  function isDownloadsTab(tab)');
  const end = source.indexOf('  function showDownloads(', start);
  assert.ok(start >= 0 && end > start);
  return vm.runInNewContext(source.slice(start, end) + '\nnotifyDownloads;', { windows });
}

test('download changes update every open Downloads page without broadcasting to shell or other tabs', () => {
  const delivered = [];
  const endpoint = id => ({ send: channel => delivered.push([id, channel]) });
  const state = (scope, entries, dead = false) => ({
    win: { isDestroyed: () => dead, webContents: endpoint(scope + ':shell') },
    order: entries.map(([id]) => id),
    tabs: new Map(entries.map(([id, url]) => [id, {
      url,
      view: url ? { webContents: endpoint(id) } : null,
    }])),
  });
  const windows = new Map([
    ['default', state('default', [['primary', 'dexerion://downloads'], ['site', 'https://example.invalid'], ['sleeping', null]])],
    ['named', state('named', [['secondary', 'dexerion://downloads?filter=active']])],
    ['closed', state('closed', [['old-downloads', 'dexerion://downloads']], true)],
  ]);
  const notify = downloadNotificationFixture(windows);
  notify();
  assert.deepEqual(delivered, [
    ['primary', 'dex:downloads-updated'],
    ['secondary', 'dex:downloads-updated'],
  ]);
});

test('no open Downloads page receives nothing; a later view receives the next notification', () => {
  const delivered = [];
  const state = {
    win: { isDestroyed: () => false, webContents: { send: () => delivered.push('shell') } },
    order: ['downloads'],
    tabs: new Map([['downloads', { url: 'dexerion://downloads', view: null }]]),
  };
  const notify = downloadNotificationFixture(new Map([['main', state]]));
  notify();
  assert.deepEqual(delivered, []);
  state.tabs.get('downloads').view = { webContents: { send: channel => delivered.push(channel) } };
  notify();
  assert.deepEqual(delivered, ['dex:downloads-updated']);
});

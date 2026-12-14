'use strict';
// Run with node --test scripts/test-settings-history-clear.cjs from code/build.
// Set DEX_COMPARE_HISTORY_BASE=1 to also reproduce the old bug from local Git.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');
const app = path.resolve(__dirname, '../../code/src');
const base = 'da7f16f7f45e54bb98f009b3bc1289b308358e08';
const H = 'history.json', T = 'topsites.json';
const visits = [{ url: 'https://old.invalid/' }], sites = { 'old.invalid': 2 };
const old = [visits, sites], empty = [[], {}];

function section(text, start, end) {
  const a = text.indexOf(start), b = text.indexOf(end, a + 1);
  assert.ok(a >= 0 && b > a, start);
  return text.slice(a, b);
}

function fixture(t, shipped = false) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dex-clear-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = name => shipped
    ? execFileSync('git', ['show', base + ':code/code/src/' + name], { cwd: app, encoding: 'utf8' })
    : fs.readFileSync(path.join(app, name), 'utf8');
  const browser = source('main/browser.js'), settings = source('renderer/pages/settings.html');
  const B = (start, end) => section(browser, start, end);
  const calls = [], dialogs = [], replies = [], writes = [], files = new Map();
  const control = { confirm: () => ({ response: 1 }) };
  const fault = (stage, name) => {
    if (control.fail === stage + ':' + name) throw Object.assign(new Error('/private/old.invalid'), { code: 'EACCES' });
  };
  const io = {
    ...fs,
    readFileSync(file, ...args) {
      fault('read', path.basename(file));
      return fs.readFileSync(file, ...args);
    },
    openSync(file, ...args) {
      const fd = fs.openSync(file, ...args);
      files.set(fd, path.basename(file).split('.json')[0] + '.json');
      return fd;
    },
    fsyncSync(fd) { fault('flush', files.get(fd)); fs.fsyncSync(fd); },
    renameSync(from, to) {
      const name = path.basename(to);
      fault('replace', name);
      fs.renameSync(from, to);
      writes.push(name);
      control.afterRename?.(name);
    },
  };
  const file = path.join(app, 'main/profile.js'), mod = { exports: {} };
  vm.compileFunction(source('main/profile.js'), ['require', 'module'], { filename: file })(
    id => id === 'electron' ? { app: { getPath: () => root } } : id === 'fs' ? io : createRequire(file)(id), mod);
  const { ProfileStore } = mod.exports, profile = new ProfileStore();
  const fileOf = (name, id = 'a') => path.join(profile.accountDir(id), name);
  const put = (name, raw, id) => fs.writeFileSync(fileOf(name, id), raw);
  const raw = (name, id) => fs.readFileSync(fileOf(name, id), 'utf8');
  const S = { accounts: [{ id: 'a' }, { id: 'b' }], settings: {} };
  for (const { id } of S.accounts) {
    fs.mkdirSync(profile.accountDir(id), { recursive: true });
    put(H, JSON.stringify(visits), id);
    put(T, JSON.stringify(sites), id);
    put('chats.json', ' [ ] ', id);
  }
  const windows = new Map(), handlers = new Map(), timers = new Set();
  const env = {
    S, windows, profile, URL, tabReadDocumentEpoch: new WeakMap(),
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    showBrowserDialog(win, opts) { dialogs.push(opts); return control.confirm(); },
    setTimeout(fn, ms) { if (ms === 400) timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  };
  // Use actual registrations, sender checks, account cache and deferred writer.
  const api = vm.compileFunction([
    B('  const accountCache =', '  const cleanUaString'),
    B('  function addHistory(', '  function pushClosed('),
    B('  function chromeSender(', '  // Unlike generic internal-page'),
    B('  function Aof(', '  // The difficulty preference'),
    B("  ipcMain.handle('dex:confirm',", '  function closeAllCtx('),
    B("  ipcMain.handle('dex:history-clear',", '  // downloads'),
    'return {accData,saveAcc,addHistory,trackTopSite,watch(wc){',
    B("    wc.on('did-start-navigation', (_e, details,", '    const leaveOmnibox'),
    '}};',
  ].join('\n'), Object.keys(env))(...Object.values(env));
  function view(accountId) {
    const id = windows.size + 1, frame = { url: 'dexerion://settings/' };
    const wc = Object.assign(new EventEmitter(), {
      mainFrame: frame, getURL: () => frame.url, isDestroyed: () => false, isLoadingMainFrame: () => false,
    });
    api.watch(wc);
    const navigate = url => { wc.emit('did-start-navigation', {}, { isMainFrame: true }); frame.url = url; };
    navigate(frame.url);
    const st = { id, accountId, win: { webContents: { send() {} }, isDestroyed: () => false },
      tabs: new Map([[1, { view: { webContents: wc } }]]) };
    windows.set(id, st);
    const event = { sender: wc, senderFrame: frame };
    const request = (...args) => handlers.get('dex:history-clear')(event, ...args);
    const button = {}, saved = { classList: { add() {}, toggle(_, value) { saved.error = value; } } };
    const document = { getElementById: key => key === 'clear' ? button : saved };
    const invoke = async (name, ...args) => {
      calls.push(name);
      if (control.override) return control.override();
      const result = await handlers.get(name)(event, ...args);
      replies.push(result);
      return result;
    };
    const start = shipped ? "  document.getElementById('clear').onclick=" : '  const clearHistoryButton=';
    vm.compileFunction(section(settings, 'function toast(', 'function paintTheme(') +
      section(settings, start, '  async function loadLogins('),
    ['document', 'window', 'setTimeout', 'clearTimeout'])(document, { dexerion: { invoke } }, env.setTimeout, env.clearTimeout);
    return { st, wc, frame, event, request, navigate, click: () => button.onclick(), button, saved };
  }
  const state = data => [data.history, data.topSites];
  const data = api.accData('a');
  return { ...view('a'), view, windows, S, profile, data, calls, dialogs, replies, writes, control, timers,
    fileOf, put, raw, mem: () => state(data), restart: (id = 'a') => state(new ProfileStore().loadAccountData(id)),
    tick() { for (const fn of [...timers]) { timers.delete(fn); fn(); } },
    queue: scope => api.saveAcc('a', scope),
    nav(host) { const url = 'https://' + host + '.invalid/'; api.addHistory(1, { url }); api.trackTopSite(1, url); },
  };
}

if (process.env.DEX_COMPARE_HISTORY_BASE === '1') {
  for (const name of [H, T]) test('pinned baseline falsely says Saved before refused ' + name, async t => {
    const f = fixture(t, true);
    f.control.fail = 'replace:' + name;
    await f.click();
    assert.equal(f.saved.textContent, 'Saved');
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.mem(), empty);
    assert.deepEqual(f.restart(), old);
    f.tick();
    assert.deepEqual(f.restart(), name === H ? old : [[], sites]);
    assert.deepEqual(f.writes, name === H ? ['bookmarks.json'] : ['bookmarks.json', H]);
  });
}

test('Settings owns one fixed confirmation and only replaces the two selected account files', async t => {
  const f = fixture(t);
  const closed = ' [ ' + JSON.stringify(visits[0]) + ' ] ';
  f.put('closed-tabs.json', closed);
  f.control.afterRename = name => {
    assert.deepEqual(f.mem(), name === H ? old : [[], sites]);
    assert.equal(f.saved.textContent, undefined);
  };
  await f.click();
  assert.deepEqual(f.dialogs, [{ title: 'Confirm action', type: 'danger', message: 'Clear visited pages and Top Sites for this profile?',
    buttons: ['Cancel', 'Clear history'], cancelId: 0, defaultId: 0 }]);
  assert.deepEqual(f.calls, ['dex:history-clear']);
  assert.deepEqual(f.replies, ['cleared']);
  assert.deepEqual(f.writes, [H, T]);
  assert.equal(f.saved.textContent, 'Visited pages and Top Sites cleared for this profile.');
  assert.deepEqual(f.mem(), empty);
  assert.deepEqual(f.restart(), empty);
  assert.deepEqual(f.restart('b'), old);
  assert.equal(f.raw('closed-tabs.json'), closed);
  assert.equal(f.raw('chats.json'), ' [ ] ');
  assert.equal(f.timers.size, 0);
});

for (const stage of ['flush', 'replace']) for (const name of [H, T]) {
  test(stage + ' refusal on ' + name + ' preserves completed work and requires fresh consent', async t => {
    const f = fixture(t);
    f.control.fail = stage + ':' + name;
    await f.click();
    assert.deepEqual(f.writes, name === H ? [] : [H]);
    assert.deepEqual(f.replies, [name === H ? 'failed' : 'partial']);
    assert.deepEqual(f.mem(), name === H ? old : [[], sites]);
    assert.deepEqual(f.restart(), f.mem());
    assert.equal(f.saved.error, true);
    assert.doesNotMatch(f.saved.textContent, /private|invalid|Saved/);
    if (name === T) assert.match(f.saved.textContent, /Visited pages were cleared/);
    assert.equal(f.timers.size, 0);
    f.control.fail = null;
    await f.click();
    assert.equal(f.dialogs.length, 2);
    assert.deepEqual(f.restart(), empty);
    assert.equal(f.saved.textContent, 'Visited pages and Top Sites cleared for this profile.');
  });
}

test('fresh reader at interruption between replacements sees the split state', async t => {
  const f = fixture(t);
  let snapshot;
  f.control.afterRename = () => { snapshot = f.restart(); throw Error('simulated interruption'); };
  await f.click();
  assert.deepEqual(snapshot, [[], sites]);
  assert.deepEqual(f.writes, [H]);
  assert.notEqual(f.saved.textContent, 'Visited pages and Top Sites cleared for this profile.');
});

for (const name of [H, T]) for (const kind of ['syntax', 'shape', 'denied', 'dangling', 'missing']) {
  test('post-cache ' + name + ' ' + kind, async t => {
    const f = fixture(t);
    if (kind === 'syntax') f.put(name, '{');
    if (kind === 'shape') f.put(name, name === H ? '{}' : '[]');
    if (kind === 'denied') f.control.fail = 'read:' + name;
    if (kind === 'missing' || kind === 'dangling') fs.unlinkSync(f.fileOf(name));
    if (kind === 'dangling') fs.symlinkSync('missing-target', f.fileOf(name));
    const before = kind === 'missing' || kind === 'dangling' ? null : f.raw(name);
    await f.click();
    if (kind === 'missing') {
      assert.deepEqual(f.writes, [H, T]);
      assert.deepEqual(f.restart(), empty);
      return;
    }
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.replies, ['unreadable']);
    assert.deepEqual(f.mem(), old);
    if (kind === 'dangling') assert.equal(fs.readlinkSync(f.fileOf(name)), 'missing-target');
    else assert.equal(f.raw(name), before);
  });
}

for (const scope of ['navigation', 'full', 'mixed']) {
  test(scope + ' save reads live cache after success and preserves the first new visit', async t => {
    const f = fixture(t);
    f.nav('pending');
    f.data.bookmarks.roots.bar.push({ title: 'keep' });
    if (scope !== 'navigation') f.queue(scope === 'full' ? 'full' : 'bookmarks');
    await f.click();
    assert.deepEqual(f.writes, [H, T]);
    assert.equal(f.timers.size, 1);
    f.tick();
    assert.deepEqual(f.restart(), empty);
    if (scope !== 'navigation') assert.equal(JSON.parse(f.raw('bookmarks.json')).roots.bar[0].title, 'keep');
    f.nav('new');
    f.tick();
    assert.deepEqual(f.restart(), f.mem());
    assert.deepEqual(f.data.history.map(row => row.url), ['https://new.invalid/']);
    assert.deepEqual(f.data.topSites, { 'new.invalid': 1 });
  });

  test(scope + ' saves skip failed stores until repaired and reloaded', async t => {
    const f = fixture(t);
    f.nav('pending');
    f.data.bookmarks.roots.bar.push({ title: 'keep' });
    if (scope !== 'navigation') f.queue(scope === 'full' ? 'full' : 'bookmarks');
    const before = JSON.stringify(f.mem());
    f.put(H, '{');
    f.put(T, '[]');
    if (scope === 'full') f.control.confirm = () => { f.tick(); return { response: 1 }; };
    await f.click();
    f.tick();
    assert.equal(JSON.stringify(f.mem()), before);
    assert.equal(f.raw(H), '{');
    assert.equal(f.raw(T), '[]');
    assert.equal(f.writes.includes(H) || f.writes.includes(T), false);
    if (scope !== 'navigation') assert.equal(JSON.parse(f.raw('bookmarks.json')).roots.bar[0].title, 'keep');
    f.put(H, JSON.stringify(visits));
    f.put(T, JSON.stringify(sites));
    await f.click();
    assert.deepEqual(f.replies, ['unreadable', 'unreadable']);
    assert.deepEqual(f.restart(), old);
    Object.assign(f.data, f.profile.loadAccountData('a'));
    await f.click();
    assert.equal(f.replies.at(-1), 'cleared');
    assert.deepEqual(f.restart(), empty);
  });
}

test('only the unreadable sibling is protected during ordinary navigation saves', async t => {
  const f = fixture(t);
  f.control.fail = 'read:' + T;
  await f.click();
  f.control.fail = null;
  f.nav('new');
  f.tick();
  assert.deepEqual(f.writes, [H]);
  assert.deepEqual(f.restart(), [f.data.history, sites]);
});

test('double click and another window share one guard, another account remains independent', async t => {
  const f = fixture(t), peer = f.view('a'), other = f.view('b');
  const wait = Promise.withResolvers();
  f.control.confirm = () => wait.promise;
  const first = f.click();
  await f.click();
  assert.equal(f.button.disabled, true);
  assert.equal(await peer.request(), 'busy');
  assert.equal(f.dialogs.length, 1);
  f.control.confirm = () => ({ response: 1 });
  await other.click();
  assert.deepEqual(f.restart('b'), empty);
  assert.deepEqual(f.restart(), old);
  wait.resolve({ response: 1 });
  await first;
  assert.equal(f.button.disabled, false);
  assert.equal(f.dialogs.length, 2);
  assert.deepEqual(f.writes, [H, T, H, T]);
  f.nav('fresh');
  f.tick();
  f.control.confirm = () => ({ response: 0 });
  assert.equal(await peer.request(), 'cancelled');
  assert.equal(f.dialogs.length, 3);
  assert.equal(f.restart()[0][0].url, 'https://fresh.invalid/');
});

for (const [reason, change] of Object.entries({
  back: f => { f.navigate('dexerion://history/'); f.navigate('dexerion://settings/'); },
  reload: f => f.navigate(f.frame.url),
  frame: f => { f.wc.mainFrame = { url: f.frame.url }; },
  loading: f => { f.wc.isLoadingMainFrame = () => true; },
  tab: f => f.st.tabs.delete(1),
  window: f => f.windows.delete(1),
  destroyed: f => { f.st.win.isDestroyed = () => true; },
  account: f => f.S.accounts.shift(),
  replacement: f => { f.S.accounts[0] = { id: 'a' }; },
  switched: f => { f.st.accountId = 'b'; },
})) test('stale consent after ' + reason, async t => {
  const f = fixture(t);
  const wait = Promise.withResolvers();
  f.control.confirm = () => wait.promise;
  const click = f.click();
  change(f);
  wait.resolve({ response: 1 });
  await click;
  assert.deepEqual(f.replies, ['stale']);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.mem(), old);
  assert.equal(f.saved.error, true);
  assert.equal(f.profile.pendingSettingsHistoryClears.size, 0);
});

test('only trusted Settings can request confirmation, with no supplied fields', async t => {
  const f = fixture(t);
  assert.equal(await f.request({ accountId: 'b', confirmed: true, scope: 'full' }), 'failed');
  for (const key of ['private', 'preview']) {
    f.st[key] = true;
    assert.equal(await f.request(), 'stale');
    f.st[key] = false;
  }
  f.event.senderFrame = { url: f.frame.url };
  assert.equal(await f.request(), 'failed');
  f.event.senderFrame = f.frame;
  f.navigate('dexerion://settings/other');
  assert.equal(await f.request(), 'stale');
  assert.deepEqual(f.dialogs, []);
  assert.deepEqual(f.writes, []);
});

test('rejected dialog and cancellation release the guard without replay', async t => {
  const f = fixture(t);
  f.control.confirm = async () => { throw Error('/private/old.invalid'); };
  await f.click();
  assert.equal(f.saved.error, true);
  assert.doesNotMatch(f.saved.textContent, /private|invalid/);
  f.control.confirm = () => ({ response: 0 });
  await f.click();
  assert.deepEqual(f.replies, ['failed', 'cancelled']);
  assert.equal(f.dialogs.length, 2);
  assert.deepEqual(f.writes, []);
  assert.equal(f.profile.pendingSettingsHistoryClears.size, 0);
});

test('renderer rejects ambiguous, malformed and rejected IPC without leaking errors', async t => {
  const f = fixture(t);
  for (const reply of [true, false, {}, { ok: true }, ['cleared'], null, undefined, 'unexpected', 'busy', 'stale', Error('/private/old.invalid')]) {
    f.control.override = () => { if (reply instanceof Error) throw reply; return reply; };
    await f.click();
    assert.equal(f.saved.error, true);
    assert.doesNotMatch(f.saved.textContent, /private|invalid|Saved/);
    assert.equal(f.button.disabled, false);
  }
});

test('Dexi default remains best effort, individual Delete still requires flush', t => {
  const f = fixture(t);
  f.control.fail = 'flush:' + H;
  assert.equal(f.profile.deleteHistoryUrl('a', f.data, visits[0].url), false);
  assert.deepEqual(f.mem(), old);
  assert.deepEqual(f.profile.clearAccountHistory('a', f.data), { ok: true });
  assert.deepEqual(f.restart(), empty);
});

test('preflight observes corruption introduced while the confirmation is open', async t => {
  const f = fixture(t);
  f.control.confirm = () => { f.put(T, '{'); return { response: 1 }; };
  await f.click();
  assert.deepEqual(f.replies, ['unreadable']);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.mem(), old);
  assert.equal(f.raw(T), '{');
});

test('pending navigation after a partial clear cannot restore visits or silently finish the clear', async t => {
  const f = fixture(t);
  f.nav('pending');
  f.control.fail = 'replace:' + T;
  await f.click();
  assert.deepEqual(f.replies, ['partial']);
  assert.deepEqual(f.restart(), [[], sites]);
  f.control.fail = null;
  f.tick();
  assert.deepEqual(f.restart(), [[], { ...sites, 'pending.invalid': 1 }]);
  await f.click();
  assert.equal(f.dialogs.length, 2);
  assert.deepEqual(f.restart(), empty);
});

test('navigation during confirmation uses the current shared cache', async t => {
  const f = fixture(t);
  const wait = Promise.withResolvers();
  f.control.confirm = () => wait.promise;
  const click = f.click();
  f.nav('intervening');
  wait.resolve({ response: 1 });
  await click;
  f.tick();
  assert.deepEqual(f.mem(), empty);
  assert.deepEqual(f.restart(), empty);
});

for (const [name, value] of [[T, { 'old.invalid': '2' }], [H, [{ title: 'legacy' }, null]]]) {
  test('readable legacy ' + name + ' survives cancellation, saves and clears', async t => {
    const f = fixture(t);
    f.put(name, JSON.stringify(value));
    Object.assign(f.data, f.profile.loadAccountData('a'));
    assert.deepEqual(f.mem()[name === H ? 0 : 1], value);
    f.queue('navigation');
    f.control.confirm = () => { f.tick(); return { response: 0 }; };
    await f.click();
    assert.deepEqual(f.writes, [H, T]);
    assert.deepEqual(f.restart(), f.mem());
    f.control.confirm = () => ({ response: 1 });
    await f.click();
    assert.deepEqual(f.replies, ['cancelled', 'cleared']);
    assert.deepEqual(f.restart(), empty);
    f.nav('next');
    f.tick();
    assert.deepEqual(f.restart(), f.mem());
  });
}

test('cancel after queued full save protects malformed Top Sites and saves bookmarks', async t => {
  const f = fixture(t);
  f.data.bookmarks.roots.bar.push({ title: 'keep' });
  f.queue('full');
  f.control.confirm = () => { f.put(T, '{'); f.tick(); return { response: 0 }; };
  await f.click();
  assert.deepEqual(f.replies, ['cancelled']);
  assert.equal(f.saved.textContent, undefined);
  assert.equal(f.raw(T), '{');
  assert.deepEqual(f.mem(), old);
  assert.equal(JSON.parse(f.raw('bookmarks.json')).roots.bar[0].title, 'keep');
  assert.deepEqual(f.restart('b'), old);
});

function openHistory(f, account = 'a') {
  const v = f.view(account), sent = [];
  v.navigate('dexerion://history/?q=a#results');
  const tab = v.st.tabs.get(1);
  Object.assign(tab, { id: 1, url: v.frame.url });
  v.wc.isCrashed = v.frame.isDestroyed = () => false;
  v.frame.send = (...args) => sent.push(args);
  return { ...v, tab, sent };
}

for (const partial of [false, true]) test('Settings invalidates live account History only, partial=' + partial, async t => {
  const f = fixture(t);
  if (partial) f.control.fail = 'replace:' + T;
  const first = openHistory(f);
  first.frame.send = () => { throw Error('closed'); };
  const excluded = [openHistory(f, 'b')];
  for (const change of [
    v => v.st.private = true, v => v.st.preview = true, v => v.st.win.isDestroyed = () => true,
    v => v.tab.lazy = true, v => v.tab.sleeping = true, v => v.tab.loading = true,
    v => v.wc.isDestroyed = () => true, v => v.wc.isLoadingMainFrame = () => true,
    v => v.frame.detached = true, v => v.frame.isDestroyed = () => true,
    v => v.wc.getURL = () => 'dexerion://settings/', v => v.tab.url = 'dexerion://history/',
    v => v.tab.url = v.frame.url = 'dexerion://history/other',
    v => v.tab.url = v.frame.url = 'https://history.invalid/',
    v => v.wc.getURL = () => { v.navigate(v.frame.url); return v.frame.url; },
  ]) {
    const v = openHistory(f);
    change(v);
    excluded.push(v);
  }
  const live = openHistory(f), sibling = openHistory(f);
  sibling.st.tabs.delete(1);
  live.st.tabs.set(2, Object.assign(sibling.tab, { id: 2 }));
  const peer = openHistory(f);
  await f.click();
  assert.deepEqual(f.replies, [partial ? 'partial' : 'cleared']);
  for (const v of [live, sibling, peer]) assert.deepEqual(v.sent, [['dex:settings-history-cleared']]);
  for (const v of excluded) assert.deepEqual(v.sent, []);
});

test('no invalidation without a verified replacement', async t => {
  const f = fixture(t), v = openHistory(f);
  f.control.confirm = async () => {
    assert.equal(await f.request(), 'busy');
    return { response: 0 };
  };
  assert.equal(await f.request(), 'cancelled');
  f.control.confirm = () => ({ response: 1 });
  f.control.fail = 'replace:' + H;
  assert.equal(await f.request(), 'failed');
  f.put(T, '{');
  assert.equal(await f.request(), 'unreadable');
  f.profile.clearAccountHistory = () => ({});
  assert.equal(await f.request(), 'failed');
  assert.deepEqual(v.sent, []);
});

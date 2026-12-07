'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundledPreload } = require('./vendor-preload.cjs');
const file = path.join(__dirname, '../../code/preload.js');
const source = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, url, html = '', main = true, confirmedLocalPage = false) {
  const dom = new JSDOM(html, { url, runScripts:'outside-only', pretendToBeVisual:true });
  t.after(() => dom.window.close());
  const w = dom.window, exposed = {}, requestedModules = [], sent = [], invoked = [], listeners = new Map();
  w.process = { isMainFrame: main };
  w.require = name => {
    requestedModules.push(name);
    if (name !== 'electron') throw Error('Sandbox preload module not found');
    return {
      contextBridge:{ exposeInMainWorld(key, api) { exposed[key] = api; } },
      ipcRenderer:{
        sendSync(name) { assert.equal(name,'dex:local-ui-bridge'); return confirmedLocalPage; },
        on(name, fn) { listeners.set(name, fn); },
        send(name, data) { sent.push([name, data]); },
        async invoke(name, data) {
          invoked.push([name, data]);
          if (name === 'dex:reader-appearance-save') return { ...data, palette:'dark' };
          return null;
        },
      },
    };
  };
  w.eval(source);
  return { w, exposed, requestedModules, sent, invoked, listeners };
}

test('generated preload is deterministic and credential IPC works with only Electron builtin require', async t => {
  assert.equal(source, bundledPreload(file));
  const f = fixture(t, 'http://127.0.0.1:8451/login',
    '<form method="post"><input type="email" autocomplete="username"><input type="password" autocomplete="current-password"></form>');
  await settle();
  assert.deepEqual(f.requestedModules, ['electron']);
  assert.deepEqual(f.sent.map(([name, state]) => [name, { ...state }]),
    [['dex:credential-document-ready',{hasPasswordField:true,hasAlert:false}]]);
  assert.ok(f.listeners.has('dex:credential-choice-check'));
  assert.ok(f.listeners.has('dex:credential-choice-fill'));
  assert.deepEqual(Object.keys(f.exposed), []);
  assert.equal(f.invoked.length, 0);
  const form = f.w.document.querySelector('form');
  form.querySelector('[type=password]').value = 'not a real credential';
  form.dispatchEvent(new f.w.Event('submit',{ bubbles:true, cancelable:true }));
  assert.deepEqual(f.sent.map(a => a[0]), ['dex:credential-document-ready'], 'synthetic event cannot capture credentials');
});

test('only explicitly assigned application documents and internal main frames get the bridge', t => {
  const shell = 'file:///app/shell.html';
  for (const [url, main, confirmedLocalPage, trusted] of [
    [shell + '?skin=foo', true, true, true],
    [shell, true, false, false],
    ['file:///downloads/shell.html', true, false, false],
    [shell, false, true, false],
    ['dexerion://settings', true, false, true],
    ['dexerion://settings', false, false, false],
    ['https://example.test/', true, true, false],
  ]) assert.equal(Boolean(fixture(t, url, '', main, confirmedLocalPage).exposed.dexerion), trusted, url);
});

test('navigation and AI permission handlers check the registered top-level sender before side effects', () => {
  const browser = fs.readFileSync(path.join(__dirname, '../../code/src/main/browser.js'), 'utf8');
  const between = (start, end) => {
    const from = browser.indexOf(start), to = browser.indexOf(end, from + 1);
    assert.ok(from >= 0 && to > from, 'Expected the real browser handler source');
    return browser.slice(from, to);
  };
  const calls = [], handlers = new Map();
  const nativeShellUrl = 'file:///app/src/renderer/shell.html';
  const wc = url => ({
    mainFrame: {url},
    loadURL: url => { calls.push(['navigate', url]); return Promise.resolve(); },
  });
  const shell = wc(nativeShellUrl), page = wc('dexerion://newtab'),
    website = wc('https://fixture.example/'), localFile = wc('file:///fixture.html');
  const tabs = new Map([['internal', page], ['website', website], ['file', localFile]]
    .map(([id, webContents]) => [id, {view: {webContents}}]));
  const st = {win: {webContents: shell}, active: 'internal', tabs};
  const deps = {
    ipcMain: {handle: (name, fn) => handlers.set(name, fn)},
    windows: new Map([['fixture', st]]), nativeShellUrl,
    pageWithoutQuery: url => url.split(/[?#]/, 1)[0],
    snipState: new Map(), reportOverlayState: new Map(),
    siteOverlayState: new Map(), inspectorWindows: new Map(),
    closeAllCtx: () => calls.push(['dismiss']),
    senderTabId: e => [...tabs].find(([, t]) => t.view.webContents === e.sender)?.[0],
    resolveInput: input => input,
    permissions: {request: (actor, perm) => { calls.push(['permission', actor, perm]); return {granted:false}; }},
  };
  new Function(...Object.keys(deps), [
    between('  function chromeSender(e)', '  // Unlike generic internal-page handlers'),
    between("  ipcMain.handle('dex:navigate',", "  ipcMain.handle('dex:nav',"),
    between("  ipcMain.handle('dex:ai-request',", '  // The page and the three-dot menu'),
  ].join('\n'))(...Object.values(deps));

  const navigate = handlers.get('dex:navigate'), permission = handlers.get('dex:ai-request');
  const event = (sender, senderFrame = sender.mainFrame) => ({sender, senderFrame});
  for (const denied of [event(website), event(localFile), event(page, {url:'dexerion://settings'}),
    event(shell, {url:nativeShellUrl}), event(wc('dexerion://settings'))]) {
    assert.throws(() => navigate(denied, 'internal', 'https://fixture.example/'), /denied/);
    assert.throws(() => permission(denied, 'page.read'), /denied/);
  }
  assert.deepEqual(calls, []);
  navigate(event(shell), 'internal', 'https://fixture.example/explicit');
  navigate(event(page), null, 'https://fixture.example/own-page');
  assert.deepEqual(permission(event(shell), 'page.read'), {granted:false});
  assert.deepEqual(calls, [['dismiss'], ['navigate','https://fixture.example/explicit'],
    ['dismiss'], ['navigate','https://fixture.example/own-page'], ['permission','assist','page.read']]);
});

test('Google account linking sends the isolated report without a public bridge', async t => {
  const f = fixture(t, 'https://accounts.google.com/', '<a aria-label="Google Account: demo@example.test">Profile</a>');
  await settle();
  assert.deepEqual(Object.keys(f.exposed), []);
  assert.deepEqual(f.invoked.map(([name, data]) => [name, {...data}]),
    [['dex:google-detected', {email:'demo@example.test'}]]);
});

test('non-local HTTP, custom pages and subframes do not opt into credential handling', async t => {
  for (const [url, main] of [['http://not-secure.example/',true],['https://secure.example/',false],
    ['dexerion://accounts',true],['file:///shell.html',true]]) {
    const f = fixture(t,url,'<form><input type="password"></form>',main);
    await settle();
    assert.deepEqual(f.requestedModules,['electron']);
    assert.equal(f.sent.length, 0);
    assert.equal(f.listeners.has('dex:credential-choice-fill'),false);
  }
});

test('reader preferences still work from the bundled preload while the article stays scriptless', async t => {
  const f = fixture(t, 'dexerion://reader/fixture', '<fieldset id="reader-appearance" disabled>' +
    '<select id="reader-theme"><option value="system">System</option><option value="dark">Dark</option></select>' +
    '<select id="reader-size"><option value="medium">Medium</option></select>' +
    '<select id="reader-spacing"><option value="normal">Normal</option></select>' +
    '<select id="reader-width"><option value="medium">Default</option></select>' +
    '</fieldset><span id="reader-feedback"></span>');
  await settle();
  const doc = f.w.document;
  assert.deepEqual(f.requestedModules,['electron']);
  assert.equal(doc.querySelector('#reader-appearance').disabled,false);
  const theme = doc.querySelector('#reader-theme');
  theme.value = 'dark';
  theme.dispatchEvent(new f.w.Event('change'));
  await settle();
  assert.deepEqual(f.invoked.map(([name,prefs]) => [name,{ ...prefs }]), [['dex:reader-appearance-save',{theme:'dark'}]]);
  assert.equal(doc.documentElement.dataset.readerPalette,'dark');
  assert.equal(doc.querySelector('script'),null);
  assert.deepEqual(f.sent,[]);
});

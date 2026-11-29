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

function fixture(t, url, html = '', main = true) {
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
  assert.deepEqual(Object.keys(f.exposed), ['dexerion'], 'only the public bridge is exported');
  for (const channel of ['dex:credential-suggest','dex:credential-submission','dex:login-save']) {
    await assert.rejects(f.exposed.dexerion.invoke(channel, {}), /not available to this page/);
  }
  f.exposed.dexerion.on('dex:credential-choice-fill', () => assert.fail('private channel leaked'));
  assert.equal(f.invoked.length, 0);
  const form = f.w.document.querySelector('form');
  form.querySelector('[type=password]').value = 'not a real credential';
  form.dispatchEvent(new f.w.Event('submit',{ bubbles:true, cancelable:true }));
  assert.deepEqual(f.sent.map(a => a[0]), ['dex:credential-document-ready'], 'synthetic event cannot capture credentials');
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

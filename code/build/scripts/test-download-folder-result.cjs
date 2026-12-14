'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const source = file => fs.readFileSync(path.join(__dirname, '../../code/src', file), 'utf8');
const main = source('main/browser.js');
const html = source('renderer/pages/downloads.html');
const channel = 'dex:download-folder';
const settle = () => new Promise(resolve => setImmediate(resolve));

test('the caller gate precedes a single configured open and only an empty result succeeds', async () => {
  const calls = [];
  const caller = {};
  let handler, result;
  const start = main.indexOf("  ipcMain.handle('dex:download-folder'");
  const end = main.indexOf("  ipcMain.handle('dex:download-cancel'", start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(main.slice(start, end), {
    ipcMain: { handle(name, fn) { assert.equal(name, channel); handler = fn; } },
    needChrome(event) {
      calls.push('guard');
      if (event !== caller) throw Error('denied');
    },
    S: { settings: Object.freeze({ downloadDir: 'mock-configured-dir' }) },
    shell: { async openPath(...args) {
      calls.push(args);
      if (result instanceof Error) throw result;
      return result;
    } },
  });
  await assert.rejects(handler({}), /denied/);
  assert.deepEqual(calls.splice(0), ['guard']);
  for (result of ['', 'native error', ' ', undefined, Error('private path')]) {
    assert.equal(await handler(caller), result === '');
    assert.deepEqual(calls.splice(0), ['guard', ['mock-configured-dir']]);
  }
});

async function page(t, openFolder) {
  const { window } = new JSDOM(html, { runScripts: 'outside-only' });
  t.after(() => window.close());
  const doc = window.document;
  const calls = [];
  window.dexerion = {
    on() {},
    async invoke(name, ...args) {
      calls.push([name, ...args]);
      if (name === 'dex:downloads') return [{ id: 'row', fileName: 'sample', state: 'completed' }];
      if (name === channel) return openFolder();
      return false;
    },
  };
  window.eval(doc.querySelector('script:not([src])').textContent);
  await settle();
  return { window, doc, calls, button: doc.querySelector('#folder'), status: doc.querySelector('#folder-status') };
}

test('folder feedback is private, actionable and independent of row Open', async t => {
  const results = [false, Error('private/path'), true];
  const { doc, button, status, calls } = await page(t, () => {
    const result = results.shift();
    if (result instanceof Error) throw result;
    return result;
  });
  assert.equal(status.getAttribute('role'), 'status');
  assert.equal(button.getAttribute('aria-describedby'), status.id);
  assert.equal(status.textContent, '');
  button.click();
  await settle();
  const failure = status.textContent;
  assert.match(failure, /download folder.*Settings.*try again/i);
  doc.querySelector('.dl-open').click();
  await settle();
  const row = doc.querySelector('.dl-open-status');
  assert.match(row.textContent, /Could not open this download/);
  assert.equal(status.textContent, failure);
  button.click();
  await settle();
  assert.equal(status.textContent, failure);
  assert.doesNotMatch(doc.body.textContent, /private\/path/);
  button.click();
  await settle();
  assert.equal(status.textContent, '');
  assert.match(row.textContent, /Could not open this download/);
  assert.deepEqual(calls, [['dex:downloads'], [channel], ['dex:download-open', 'row'], [channel], [channel]]);
});

test('pending clicks coalesce and a cached page ignores late failure', async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const { window, button, status, calls } = await page(t, () => pending);
  button.click();
  button.click();
  assert.equal(button.getAttribute('aria-disabled'), 'true');
  assert.deepEqual(calls, [['dex:downloads'], [channel]]);
  for (const type of ['pagehide', 'pageshow']) {
    window.dispatchEvent(new window.PageTransitionEvent(type, { persisted: true }));
  }
  finish(false);
  await settle();
  assert.equal(status.textContent, '');
  assert.equal(button.hasAttribute('aria-disabled'), false);
  const repeat = new window.KeyboardEvent('keydown', { key: 'Enter', repeat: true, cancelable: true });
  assert.equal(button.dispatchEvent(repeat), false);
  button.click();
  await settle();
  assert.match(status.textContent, /download folder/);
  assert.deepEqual(calls, [['dex:downloads'], [channel], ['dex:downloads'], [channel]]);
});

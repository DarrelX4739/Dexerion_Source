'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { JSDOM } = require('jsdom');

const main = fs.readFileSync(path.resolve(__dirname, '../../code/src/main/browser.js'), 'utf8');
const html = fs.readFileSync(path.resolve(__dirname, '../../code/src/renderer/pages/newtab.html'), 'utf8');
function section(src, start, end) {
  const a = src.indexOf(start), b = src.indexOf(end, a + start.length);
  assert(a >= 0 && b > a);
  return src.slice(a, b);
}

test('task changes send a data-free signal to current normal New Tabs in the correct account only', () => {
  const sent = [];
  const tab = (name, url, current = url, destroyed = false) => ({ url, view: { webContents: {
    getURL: () => current, isDestroyed: () => destroyed, send: (...args) => sent.push([name, ...args]),
  } } });
  const win = (accountId, tabs, opts = {}) => ({ accountId, ...opts, tabs: new Map(tabs.map((tab, id) => [id, tab])),
    win: { isDestroyed: () => false, webContents: { send: () => {} } } });
  const url = 'dexerion://newtab';
  const windows = new Map([
    [1, win('primary', [tab('normal', url), tab('away', url, 'https://example.test/'),
      tab('destroyed', url, url, true), tab('web', 'https://example.test'), tab('similarly named', url + '-other')])],
    [2, win('other', [tab('other', url)])],
    [3, win('primary', [tab('private', url)], { private: true })],
    [4, win('primary', [tab('preview', url)], { preview: true })],
    [5, win('primary', [tab('second-window', url + '/#local')])],
  ]);
  const handler = runInNewContext(section(main, '  function broadcastTasks(', '  function addTask(') + '\nbroadcastTasks',
    { windows, tasksPublic: () => [{ title: 'Never broadcast it to page views' }] });
  handler('primary');
  assert.deepEqual(sent, [['normal', 'dex:tasks-changed'], ['second-window', 'dex:tasks-changed']]);
});

test('an open New Tab refreshes tasks, preserves expansion/focus, and ignores stale results', async t => {
  const dom = new JSDOM('<section id="tasks-sect"><h2 tabindex="-1">Tasks</h2><span id="tasks-n"></span></section><div id="tasks-nt"></div>',
    { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const { window: w } = dom;
  let changed;
  const req = [];
  w.dexerion = {
    on(name, cb) { assert.equal(name, 'dex:tasks-changed'); changed = cb; },
    invoke(name) {
      assert.equal(name, 'dex:tasks-list');
      return new Promise((resolve, reject) => req.push({ resolve, reject }));
    },
  };
  const task = (id, title) => ({ id, title, notes: 'Work to do', dueMs: 1900000000000, priority: 'high' });
  const a = task('a', 'First'), b = task('b', 'Second'), c = task('c', 'Third');
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const row = id => w.document.querySelector('[data-task-id="' + id + '"]');
  w.eval(section(html, '(async function tasksNt(){', '/* ================= Dexerion AI'));
  req.shift().resolve([a, b]);
  await settle();
  row('b').querySelector('.tk-exp').focus();
  row('b').querySelector('.tk-exp').click();

  const older = changed(), newer = changed();
  const oldReq = req.shift(), newReq = req.shift();
  newReq.resolve([b, a, c]);
  await newer;
  oldReq.resolve([a, b]);
  await older;
  assert.equal(w.document.querySelector('#tasks-n').textContent, '3');
  assert.ok(row('c'));
  assert.ok(row('b').classList.contains('expanded'));
  assert.equal(w.document.activeElement, row('b').querySelector('.tk-exp'));

  const failed = changed();
  req.shift().reject(Error('temporary'));
  await failed;
  assert.equal(w.document.activeElement, row('b').querySelector('.tk-exp'));
  const removed = changed();
  req.shift().resolve([a, c]);
  await removed;
  assert.equal(w.document.activeElement, row('a').querySelector('.tk-box'));
  const empty = changed();
  req.shift().resolve([]);
  await empty;
  assert.match(w.document.querySelector('#tasks-nt').textContent, /No open tasks/);
  assert.equal(w.document.activeElement, w.document.querySelector('#tasks-sect h2'));
});

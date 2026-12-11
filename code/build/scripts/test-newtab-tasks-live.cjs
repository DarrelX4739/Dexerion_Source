'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { JSDOM } = require('jsdom');

const main = fs.readFileSync(path.resolve(__dirname, '../../code/src/main/browser.js'), 'utf8');
const html = fs.readFileSync(path.resolve(__dirname, '../../code/src/renderer/pages/newtab.html'), 'utf8');
const tasks = require('../../code/src/main/tasks.js');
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
  const dom = new JSDOM(section(html, '<div id="tasks-panel">', '<script src="dexerion://assets/page-theme.js">'),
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


test('New Tab reports failed task completion and keeps the task and keyboard focus available for retry', async t => {
  const dom = new JSDOM(section(html, '<div id="tasks-panel">', '<script src="dexerion://assets/page-theme.js">'),
    { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const { window: w } = dom;
  const d = w.document;
  const st = { accountId: 'primary' };
  const A = { tasks: [tasks.makeTask({ title: 'Pack the kit', date: '2035-01-17', notes: 'Torch and batteries' })] };
  const handlers = new Map(), events = new Map(), writes = [];
  let writable = false;
  runInNewContext(
    section(main, '  function toggleTask(', '  function taskChanged(')
    + section(main, "  ipcMain.handle('dex:tasks-list'", "  ipcMain.handle('dex:tasks-delete'"), {
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
      needChrome: () => ({ st }), Aof: () => ({ st, A }), tasks,
      tasksPublic: () => tasks.sortTasks(A.tasks),
      taskChanged: () => events.get('dex:tasks-changed')(),
      profile: { saveTasks: (account, list) => { writes.push([account, list[0].done]); return writable; } },
    });
  w.dexerion = {
    on: (name, fn) => events.set(name, fn),
    invoke: async (name, ...args) => handlers.get(name)({}, ...args),
  };
  w.eval(section(html, '(async function tasksNt(){', '/* ================= Dexerion AI'));
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await settle();
  const completion = d.querySelector('.tk-box');
  const feedback = d.querySelector('#tasks-panel [role="alert"]');
  assert.ok(completion);
  assert.equal(feedback.textContent, '');
  completion.focus();
  completion.click();
  completion.click();
  await settle();
  assert.deepEqual(writes, [['primary', true]], 'repeated click while pending must not make a second write');
  assert.equal(A.tasks[0].done, false, 'a rejected write must not complete the task');
  assert.equal(d.querySelector('.tk-box'), completion, 'a failed write must not replace the row');
  assert.equal(d.activeElement, completion, 'the focused button stays available for retry');
  assert.match(feedback.textContent, /Could not mark this task done/);

  writable = true;
  completion.click();
  await settle();
  assert.deepEqual(writes, [['primary', true], ['primary', true]]);
  assert.equal(A.tasks[0].done, true);
  assert.equal(feedback.textContent, '');
  assert.match(d.querySelector('#tasks-nt').textContent, /No open tasks/);
  assert.equal(d.activeElement, d.querySelector('#tasks-sect h2'));
});

test('holding a completion key cannot mark the new focused task done', async t => {
  const dom = new JSDOM(section(html, '<div id="tasks-panel">', '<script src="dexerion://assets/page-theme.js">'),
    { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const { window: w } = dom;
  const d = w.document;
  const rows = ['First', 'Second', 'Third'].map((title, i) => ({
    id: String(i), title, notes: 'An owned fixture description', dueMs: 1900000000000, priority: 'normal', done: false,
  }));
  const completed = [];
  w.dexerion = {
    on() {},
    async invoke(name, id, done) {
      if (name === 'dex:tasks-list') return structuredClone(rows);
      assert.equal(name, 'dex:tasks-toggle');
      assert.equal(done, true);
      const row = rows.find(item => item.id === id);
      assert.ok(row && !row.done);
      row.done = true;
      completed.push(id);
    },
  };
  w.eval(section(html, '(async function tasksNt(){', '/* ================= Dexerion AI'));
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const allowed = (el, key, repeat = false) => el.dispatchEvent(
    new w.KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true }),
  );
  const enter = repeat => {
    const el = d.activeElement;
    if (allowed(el, 'Enter', repeat)) el.click(); // jsdom has no browser default button activation.
  };

  await settle();
  d.querySelector('.tk-box').focus();
  enter(false);
  await settle();
  assert.equal(d.activeElement.getAttribute('aria-label'), 'Mark done: Second');
  enter(true);
  enter(true);
  assert.equal(allowed(d.activeElement, ' ', true), false);
  assert.equal(allowed(d.activeElement, ' ', false), true);
  assert.equal(allowed(d.activeElement, 'Tab', true), true);
  assert.equal(allowed(d.activeElement.closest('.tk-todo').querySelector('.tk-exp'), 'Enter', true), true);
  await settle();
  assert.deepEqual(completed, ['0']);
  assert.equal(d.activeElement.getAttribute('aria-label'), 'Mark done: Second');
  enter(false);
  await settle();
  assert.deepEqual(completed, ['0', '1']);
  assert.equal(d.activeElement.getAttribute('aria-label'), 'Mark done: Third');
});

test('New Tab task fold follows the first three ranked rows through live Sizing, scroll and disclosure', async t => {
  const dom = new JSDOM(section(html, '<div id="tasks-panel">', '<script src="dexerion://assets/page-theme.js">'),
    { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window, d = w.document, box = d.getElementById('tasks-nt');
  const observers = new Set();
  let refit, height = 1, hidden = false;
  w.ResizeObserver = class {
    constructor(cb) { refit = cb; }
    observe(row) { observers.add(row); }
    disconnect() { observers.clear(); }
  };
  const start = 213.25, due = 1900000000000;
  box.getBoundingClientRect = () => ({ top: start });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const rowHeight = row => (row.classList.contains('expanded') ? 111.75 : 64.5) * height;
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    const children = [...box.children], index = children.indexOf(this);
    if (hidden || index < 0) return { height: 0, bottom: 0 };
    const end = children.slice(0, index + 1).reduce((sum, row) => sum + rowHeight(row), 0);
    return { height: rowHeight(this), bottom: start - box.scrollTop + end + index * 7 * height };
  };
  let list = [
    { id: 'later', dueMs: due + 86400000, priority: 'high' },
    { id: 'normal', dueMs: due, priority: 'medium' },
    { id: 'urgent-recent', dueMs: due, priority: 'high', createdAt: 2 },
    { id: 'checked', dueMs: due - 86400000, priority: 'high', done: true },
    { id: 'urgent-first', dueMs: due, priority: 'high', createdAt: 1 },
    { id: 'light', dueMs: due, priority: 'low' },
  ].map(row => ({ title: row.id, notes: 'Fixture notes', createdAt: 3, ...row }));
  let changed;
  w.dexerion = {
    on(name, cb) { assert.equal(name, 'dex:tasks-changed'); changed = cb; },
    async invoke(name) { assert.equal(name, 'dex:tasks-list'); return tasks.sortTasks(list); },
  };
  w.eval(section(html, '(async function tasksNt(){', '/* ================= Dexerion AI'));
  await tick();
  assert.deepEqual([...box.children].map(row => row.dataset.taskId),
    ['urgent-first', 'urgent-recent', 'normal', 'light', 'later']);
  assert.deepEqual([...observers].map(row => row.dataset.taskId), ['urgent-first', 'urgent-recent', 'normal']);
  const assertFold = () => {
    const visibleBottom = start - box.scrollTop + parseFloat(box.style.maxHeight);
    const thirdBottom = box.children[2].getBoundingClientRect().bottom;
    const fourth = box.children[3].getBoundingClientRect();
    assert.ok(visibleBottom >= thirdBottom && visibleBottom < fourth.bottom - fourth.height);
  };
  assertFold();
  const minimum = parseFloat(box.style.maxHeight);
  height = 1.32;
  refit();
  assertFold();
  assert.ok(parseFloat(box.style.maxHeight) > minimum);
  box.scrollTop = 36;
  const scrolled = box.style.maxHeight;
  refit();
  assert.equal(box.style.maxHeight, scrolled);
  box.children[1].querySelector('.tk-exp').click();
  refit();
  assertFold();
  assert.ok(parseFloat(box.style.maxHeight) > parseFloat(scrolled));
  const expanded = box.style.maxHeight;
  hidden = true;
  refit();
  assert.equal(box.style.maxHeight, expanded);
  hidden = false;
  height = .8;
  refit();
  assertFold();
  assert.ok(parseFloat(box.style.maxHeight) < parseFloat(expanded));
  list = list.filter(row => row.id !== 'light' && row.id !== 'later');
  await changed();
  assert.equal(box.children.length, 3);
  assert.equal(box.style.maxHeight, '');
  assert.equal(observers.size, 0);
});

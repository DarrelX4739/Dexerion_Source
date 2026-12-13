'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const source = readFileSync(path.resolve(__dirname, '../../code/src/main/browser.js'), 'utf8');
function section(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert(a >= 0 && b > a);
  return source.slice(a, b);
}
const local = new Function('Aof', section('  function buildSuggestLocal(', '  async function buildSuggest(') +
  'return buildSuggestLocal;')(A => ({ A }));
const row = n => ({ title: 'Result ' + n, url: 'https://test.invalid/' + n });

test('local suggestions preserve search, history and bookmark precedence across roots and caps', () => {
  const A = { history: [1, 1, 2, 3, 4, 5].map(row),
    bookmarks: { roots: { bar: [row(2)], other: [], mobile: [row(6), row(7)] } } };
  assert.deepEqual(local(A, '  '), []);
  const expected = [{ label: 'ReSuLt', sub: 'Search', icon: '⌕', kind: 'search', phrase: 'ReSuLt' },
    ...[1, 2, 3, 4, 6].map(n => ({ label: row(n).title, sub: row(n).url,
      icon: n === 6 ? '★' : '◷', kind: 'goto', url: row(n).url }))];
  for (const cap of [1, 2, 4, 5, 6, 10]) {
    assert.deepEqual(local(A, ' ReSuLt ', cap), expected.slice(0, cap));
  }
});

test('only the newest 500 history entries qualify, with URL fallback and sparse bookmark roots', () => {
  const history = Array.from({ length: 501 }, (_, i) => row(i));
  const A = { history, bookmarks: { roots: { bar: [, { url: 'https://test.invalid/500' }] } } };
  assert.equal(local(A, '499')[1].icon, '◷');
  const matches = local(A, '500');
  assert.equal(matches.length, 2);
  assert.equal(matches[1].icon, '★');
  assert.equal(matches[1].label, row(500).url);
});

test('stop reading bookmarks when the result list fills', () => {
  const bar = [row(1)];
  Object.defineProperty(bar, 1, { get() { throw Error('unneeded bookmark read'); } });
  assert.equal(local({ history: [], bookmarks: { roots: { bar } } }, 'result', 2).length, 2);
});

test('missing tab views default to false, while live history and partial native errors are preserved', () => {
  const project = new Function('visibleIds', 'st', 'return ' +
    section('visibleIds.map(id => {', 'groups: [...st.groups.values()]').trim().replace(/,$/, ''));
  const tabs = new Map([[1, { view: null, sleeping: true }], [2, { pinned: true, lazy: true }],
    [3, { view: {} }], [4, { view: { webContents: { navigationHistory: {
      canGoBack: () => true, canGoForward() { throw Error('destroyed'); },
    } } } }]]);
  const flags = () => project([...tabs.keys()], { tabs }).map(t => [t.canBack, t.canForward]);
  assert.deepEqual(flags(), [[false, false], [false, false], [false, false], [true, false]]);
  tabs.get(1).view = { webContents: { navigationHistory: { canGoBack: () => true, canGoForward: () => true } } };
  assert.deepEqual(flags()[0], [true, true]);
});

test('navigation skips unchanged metadata, preserving stop and lazy wake', () => {
  const wc = new (require('node:events').EventEmitter)();
  const tab = { title: 'first', loading: false, view: { webContents: wc } };
  const patches = [];
  let timers = 0;
  wc.getURL = () => 'https://test.invalid/';
  const bind = new Function('wc', 'windows', 'tabPatch', 'armWatchdog', `
    const winId = 1, tabId = 2;
    let loadTimer = null;
    ${section("wc.on('did-start-loading'", "wc.on('did-fail-load'")}
  `);
  bind(wc, new Map([[1, { tabs: new Map([[2, tab]]) }]]), (_w, _t, patch) => { patches.push(patch); Object.assign(tab, patch); }, () => ++timers);
  wc.emit('did-start-loading');
  assert.equal(patches.length, 1);
  assert.equal(timers, 1);
  wc.emit('page-title-updated', {}, 'first');
  wc.emit('page-favicon-updated', {}, []);
  assert.equal(patches.length, 1);
  wc.emit('page-title-updated', {}, 'updated');
  wc.emit('page-favicon-updated', {}, ['icon']);
  wc.emit('page-favicon-updated', {}, ['icon']);
  assert.equal(patches.length, 3);
  wc.emit('did-stop-loading');
  assert.equal(tab.loading, false);
  tab.loading = true; // Lazy wake has set the flag but hasn't pushed it to the shell.
  wc.emit('did-start-loading');
  assert.equal(patches.length, 5);
  assert.equal(timers, 2);
  assert.deepEqual(patches.at(-1), { loading: true });
});

test('shell renders once and notifies the sidebar from one bridge subscription', () => {
  const shell = readFileSync(path.resolve(__dirname, '../../code/src/renderer/shell.js'), 'utf8');
  const start = shell.indexOf('const shellStateObservers');
  const end = shell.indexOf("window.dexerion.invoke('dex:release-info'", start);
  assert(start > 0 && end > start);
  const listeners = [], calls = [];
  const observe = new Function('window', 'render', 'let S; ' + shell.slice(start, end) + 'return onShellState;')({
    dexerion: { on(channel, fn) { assert.equal(channel, 'dex:state'); listeners.push(fn); } },
  }, s => calls.push(['render', s.active]));
  const sidebar = readFileSync(path.resolve(__dirname, '../../code/src/renderer/ai-sidebar.js'), 'utf8');
  const begin = sidebar.indexOf('function pageSourceIdentity(');
  const finish = sidebar.indexOf("window.dexerion.on('dex:site-nav'", begin);
  assert(begin > 0 && finish > begin);
  const attach = new Function('onShellState', 'accountChanged', 'refreshPageStrip', `
    let pageIdentity = '';
    const panel = { hidden: false }, pagePrefs = { usePage: true };
    ${sidebar.slice(begin, finish)}
  `);
  attach(observe, id => calls.push(['sidebar', id]), () => calls.push(['refresh']));
  assert.equal(listeners.length, 1);
  const send = title => listeners[0]({ active: 3, account: { id: 'work' }, aiOpen: true,
    tabs: [{ id: 3, url: 'https://test.invalid/', title }] });
  send('Initial');
  send('Initial');
  send('Updated');
  assert.deepEqual(calls, [
    ['render', 3], ['sidebar', 'work'], ['refresh'],
    ['render', 3], ['sidebar', 'work'],
    ['render', 3], ['sidebar', 'work'], ['refresh'],
  ]);
});

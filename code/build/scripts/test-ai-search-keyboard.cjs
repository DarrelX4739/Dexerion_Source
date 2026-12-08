'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const source = path.resolve(__dirname, '../../code');
const read = file => fs.readFileSync(path.join(source, file), 'utf8');

async function eventually(check) {
  const deadline = Date.now() + 2000;
  while (!check()) {
    if (Date.now() >= deadline) assert.fail('Search keyboard fixture did not settle');
    await delay(10);
  }
}

const defaultSuggestions = ['first Search suggestion', 'second Search suggestion'];

async function fixture(t, lookup = () => defaultSuggestions) {
  const { window } = new JSDOM(read('src/renderer/shell.html'), { runScripts: 'outside-only' });
  t.after(() => window.close());
  const { document } = window;
  window.ResizeObserver = class { observe() {} disconnect() {} };
  const calls = [], navigations = [];
  const chat = { id: 'test', messages: [] };
  window.dexerion = {
    on() {},
    async invoke(name, value) {
      calls.push([name, value]);
      if (name === 'dex:ai-status') return { hasKey: true };
      if (name === 'dex:aisearch-suggest') return lookup(value);
      if (name === 'dex:ai-chat-create') return chat;
      if (name === 'dex:ai-chat-append') { chat.messages.push(value.message); return chat; }
      if (name === 'dex:ai-search-run') return { ok: false, error: 'Offline fixture' };
      return true;
    },
  };
  window.eval(read('assets/search-suggestions.js'));
  window.eval(read('src/renderer/ai-search.js'));
  const composer = document.querySelector('#ais-input');
  const address = document.querySelector('#omnibox');
  const suggestions = document.querySelector('#ais-suggest');
  const panel = document.querySelector('#ais');
  window.DexerionSuggestions.attach(address, document.querySelector('#address-suggestions'), {
    onPick: (item, value, tab) => navigations.push({ item, value, tab }),
    getTarget: () => 'test-tab',
  });
  window.dexAiSearch.open({ suggestions: true, navigationSession: 1 });
  await eventually(() => document.activeElement === composer && !document.querySelector('#ais-form').hidden);
  const edit = value => {
    composer.value = value;
    composer.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  edit('keep this Search draft');
  await eventually(() => !suggestions.hidden && suggestions.querySelectorAll('[role=option]').length === 2);
  const key = (el, name, extras = {}) => el.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: name, bubbles: true, cancelable: true, ...extras,
  }));
  return { address, composer, suggestions, panel, calls, navigations, key, edit, search: window.dexAiSearch };
}

test('address Enter navigates once without sending the selected AI Search suggestion', async t => {
  const f = await fixture(t);
  f.address.focus();
  f.address.value = 'http://127.0.0.1/fixture';
  f.key(f.address, 'Enter');
  assert.deepEqual(f.navigations, [{ item: undefined, value: 'http://127.0.0.1/fixture', tab: 'test-tab' }]);
  assert.equal(f.composer.value, 'keep this Search draft');
  assert.equal(f.calls.some(([name]) => name === 'dex:ai-chat-create' || name === 'dex:ai-search-run'), false);
});

test('only the Search composer moves suggestions or submits; Escape remains two-stage', async t => {
  const f = await fixture(t);
  const selected = () => f.suggestions.querySelector('[aria-selected=true]')?.textContent;
  f.address.focus();
  f.key(f.address, 'ArrowDown');
  assert.equal(selected(), 'first Search suggestion');
  f.composer.focus();
  f.key(f.composer, 'ArrowDown');
  assert.equal(selected(), 'second Search suggestion');
  f.key(f.composer, 'Enter', { shiftKey: true });
  assert.equal(f.composer.value, 'keep this Search draft');
  assert.equal(f.calls.some(([name]) => name === 'dex:ai-chat-create'), false);
  f.key(f.composer, 'Escape');
  assert.equal(f.suggestions.hidden, true);
  assert.equal(f.panel.hidden, false);
  f.key(f.composer, 'Escape');
  assert.equal(f.panel.hidden, true);
  assert.equal(f.calls.filter(([name]) => name === 'dex:aisearch-close').length, 1);
});

test('composer Enter sends the selected Search suggestion once', async t => {
  const f = await fixture(t);
  f.key(f.composer, 'ArrowDown');
  assert.equal(f.key(f.composer, 'Enter', { repeat: true }), false);
  assert.equal(f.composer.value, 'keep this Search draft');
  assert.equal(f.suggestions.querySelector('[aria-selected=true]')?.textContent, 'second Search suggestion');
  assert.equal(f.calls.some(([name]) => name === 'dex:ai-chat-create'), false);
  f.key(f.composer, 'Enter');
  await eventually(() => f.calls.some(([name]) => name === 'dex:ai-search-run'));
  const run = f.calls.filter(([name]) => name === 'dex:ai-search-run');
  assert.equal(run.length, 1);
  assert.equal(run[0][1].query, 'second Search suggestion');
  assert.deepEqual(f.navigations, []);
});

test('held launcher Enter cannot send a retained Chat draft after reopening', async t => {
  const f = await fixture(t);
  const document = f.panel.ownerDocument;
  const window = document.defaultView;
  const mode = f.panel.querySelector('.ais-mode[data-mode="chat"]');
  mode.click();
  f.edit('retained unsent draft');
  f.key(f.composer, 'Escape');
  assert.equal(f.panel.hidden, true);

  const launcher = document.createElement('button');
  document.body.appendChild(launcher);
  launcher.onclick = () => f.search.open({ navigationSession: 2 });
  launcher.focus();
  if (f.key(launcher, 'Enter')) launcher.click(); // jsdom does not activate buttons on keydown.
  await eventually(() => document.activeElement === f.composer);
  assert.equal(mode.getAttribute('aria-selected'), 'true');
  for (let i = 0; i < 3; i++) assert.equal(f.key(f.composer, 'Enter', { repeat: true }), false);
  assert.equal(f.composer.value, 'retained unsent draft');
  const sendChannels = new Set(['dex:ai-chat-create', 'dex:ai-chat-append', 'dex:ai-send']);
  assert.equal(f.calls.some(([name]) => sendChannels.has(name)), false);

  f.composer.dispatchEvent(new window.KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
  assert.equal(f.key(f.composer, 'Enter', { shiftKey: true, repeat: true }), true);
  assert.equal(f.key(f.composer, 'Enter', { isComposing: true }), true);
  assert.equal(f.calls.some(([name]) => sendChannels.has(name)), false);
  f.key(f.composer, 'Enter');
  await eventually(() => f.calls.some(([name]) => name === 'dex:ai-send'));
  assert.deepEqual(f.calls.filter(([name]) => name === 'dex:ai-send')
    .map(([, run]) => run.messages[0].text), ['retained unsent draft']);
  assert.equal(f.composer.value, '');
});

test('editing before a new lookup cannot submit the previous Search suggestion', async t => {
  const f = await fixture(t);
  f.edit('the updated search');
  f.key(f.composer, 'Enter');
  await eventually(() => f.calls.some(([name]) => name === 'dex:ai-search-run'));
  assert.deepEqual(f.calls.filter(([name]) => name === 'dex:ai-search-run').map(([, run]) => run.query),
    ['the updated search']);
});

test('a late lookup cannot reopen suggestions dismissed by Escape', async t => {
  let release;
  const f = await fixture(t, value => value === 'pending Search' ?
    new Promise(resolve => { release = resolve; }) : defaultSuggestions);
  f.edit('pending Search');
  await eventually(() => Boolean(release));
  f.key(f.composer, 'Escape');
  // If Escape closed the panel (there was no visible list), reopen with the
  // same draft. Otherwise leave it open to check that the dismissal sticks.
  if (f.panel.hidden) f.search.open({ suggestions: true });
  assert.equal(f.composer.value, 'pending Search');
  assert.equal(f.suggestions.hidden, true);
  release(['late suggestion from before Escape']);
  await delay(0);
  assert.equal(f.panel.hidden, false);
  assert.equal(f.suggestions.hidden, true);
});

test('only a matching accepted navigation dismisses Search, keeping the draft', async t => {
  const f = await fixture(t);
  f.address.focus();
  for (const session of [undefined, null, 0, 2]) f.search.dismissAcceptedNavigation(session);
  assert.equal(f.panel.hidden, false);
  assert.equal(f.search.navigationSession(), 1);
  f.search.dismissAcceptedNavigation(1);
  assert.equal(f.panel.hidden, true);
  assert.equal(f.search.navigationSession(), null);
  assert.equal(f.composer.value, 'keep this Search draft');
  assert.equal(f.calls.filter(([name]) => name === 'dex:aisearch-close').length, 0);
  f.search.open({ suggestions: true, navigationSession: 2 });
  f.search.dismissAcceptedNavigation(1);
  assert.equal(f.panel.hidden, false);
  f.key(f.composer, 'Escape');
  assert.equal(f.panel.hidden, true);
  assert.equal(f.calls.filter(([name]) => name === 'dex:aisearch-close').length, 1);
});

test('new chat does not steal keyboard focus from the next Close button', async t => {
  const f = await fixture(t);
  const newChat = f.panel.querySelector('#ais-new');
  const close = f.panel.querySelector('#ais-close');
  newChat.focus();
  newChat.click();
  assert.equal(f.composer.value, '');
  close.focus();
  await delay(70);
  assert.equal(f.panel.ownerDocument.activeElement, close);
  assert.equal(f.calls.some(([name]) => name === 'dex:aisearch-close'), false);
  close.click();
  assert.equal(f.panel.hidden, true);
  assert.equal(f.calls.filter(([name]) => name === 'dex:aisearch-close').length, 1);
});

test('a new focus choice is not reversed even when it returns to the old origin', async t => {
  const f = await fixture(t);
  const mode = f.panel.querySelector('.ais-mode[data-mode="chat"]');
  mode.focus();
  mode.click();
  f.address.focus();
  mode.focus();
  await delay(70);
  assert.equal(f.panel.ownerDocument.activeElement, mode);
  assert.equal(mode.getAttribute('aria-selected'), 'true');
  assert.equal(f.composer.value, 'keep this Search draft');
});

test('ordinary reopen, mode change and new chat retain one composer transfer', async t => {
  const f = await fixture(t);
  const newChat = f.panel.querySelector('#ais-new');
  const mode = f.panel.querySelector('.ais-mode[data-mode="chat"]');
  const focus = f.composer.focus.bind(f.composer);
  let transfers = 0;
  f.composer.focus = () => { transfers++; focus(); };
  mode.focus();
  mode.click(); // Queue for old open.
  f.search.close(false);
  f.address.focus();
  f.search.open({ navigationSession: 2 });
  await eventually(() => f.panel.ownerDocument.activeElement === f.composer);
  await delay(55);
  assert.equal(transfers, 1, 'closed request did not focus a new session');
  assert.equal(f.composer.value, 'keep this Search draft');

  mode.focus();
  mode.click();
  await eventually(() => transfers === 2);
  assert.equal(f.panel.ownerDocument.activeElement, f.composer);
  assert.equal(mode.getAttribute('aria-selected'), 'true');

  newChat.focus();
  newChat.click();
  await eventually(() => transfers === 3);
  await delay(55);
  assert.equal(transfers, 3, 'the New chat transfer was not queued twice');
  assert.equal(f.composer.value, '');
  assert.equal(f.panel.ownerDocument.activeElement, f.composer);
  assert.equal(f.panel.querySelector('.ais-mode[data-mode="search"]').getAttribute('aria-selected'), 'true');
});

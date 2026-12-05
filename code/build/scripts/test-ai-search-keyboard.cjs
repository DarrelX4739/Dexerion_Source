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

async function fixture(t) {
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
      if (name === 'dex:aisearch-suggest') return ['first Search suggestion', 'second Search suggestion'];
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
  window.dexAiSearch.open({ suggestions: true });
  await eventually(() => document.activeElement === composer && !document.querySelector('#ais-form').hidden);
  composer.value = 'keep this Search draft';
  composer.dispatchEvent(new window.Event('input', { bubbles: true }));
  await eventually(() => !suggestions.hidden && suggestions.querySelectorAll('[role=option]').length === 2);
  const key = (el, name, extras = {}) => el.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: name, bubbles: true, cancelable: true, ...extras,
  }));
  return { address, composer, suggestions, panel, calls, navigations, key };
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
  f.key(f.composer, 'Enter');
  await eventually(() => f.calls.some(([name]) => name === 'dex:ai-search-run'));
  const run = f.calls.filter(([name]) => name === 'dex:ai-search-run');
  assert.equal(run.length, 1);
  assert.equal(run[0][1].query, 'second Search suggestion');
  assert.deepEqual(f.navigations, []);
});

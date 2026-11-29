'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { findTabs } = require('../../code/src/renderer/tab-finder');
const tabs = [
  { id: 'a', title: 'Docs', url: 'https://www.example.test/guide' },
  { id: 'b', title: 'Docs', url: 'https://wiki.test/guide', groupId: 'g', sleeping: true },
  { id: 'c', title: 'Field catalogue', url: 'https://docs.test/archives', groupId: 'g' },
  { id: 'd', title: 'New Tab', url: 'dexerion://newtab' },
];
const groups = [{ id: 'g', name: 'Field work' }];
test('blank query puts active first, then preserves window order', () => {
  assert.deepEqual(findTabs(tabs, groups, 'b', '').matches.map(t=>t.id), ['b','a','c','d']);
});
test('matching uses multiple terms across group, title, host and URL', () => {
  assert.deepEqual(findTabs(tabs, groups, 'c', 'FIELD guide Wiki').matches.map(t=>t.id), ['b']);
  assert.deepEqual(findTabs(tabs, groups, 'c', 'EXAMPLE.TEST').matches.map(t=>t.id), ['a']);
  assert.deepEqual(findTabs(tabs, groups, 'c', 'new dexerion').matches.map(t=>t.id), ['d']);
});
test('exact titles outrank domain prefixes without collapsing duplicates', () => {
  assert.deepEqual(findTabs(tabs, groups, 'c', 'Docs').matches.map(t=>t.id), ['a','b','c']);
});
test('count is uncapped while rendered matches are capped, and no query wakes a tab', () => {
  const result = findTabs(Object.freeze(tabs), groups, 'c', 'guide', 1);
  assert.equal(result.count, 2);
  assert.equal(result.matches.length, 1);
  assert.equal(tabs[1].sleeping, true);
  const sleeping = findTabs(Object.freeze(tabs),groups,'c','wiki');
  assert.equal(sleeping.matches[0].id,'b');
  assert.equal(sleeping.matches[0].sleeping,true);
  assert.deepEqual(findTabs(tabs, groups, 'c', 'no such page'), {matches:[], count:0});
});
const {findCommands} = require('../../code/src/renderer/tab-finder');
test('command lookup is a separate allowlisted index with real commands and aliases', () => {
  const all = findCommands('');
  assert(all.length >= 16);
  assert.equal(new Set(all.map(c=>c.id)).size, all.length);
  assert.deepEqual(findCommands('omnibox').map(c=>c.id), ['focus-url']);
  assert.equal(findCommands('open downloads')[0].id, 'downloads');
  assert.deepEqual(findCommands('javascript:alert(1)'), []);
  assert.deepEqual(findCommands('delete all downloads'), []);
  assert.equal(findCommands('new tab')[0].chord, 'T');
  assert(all.every(c=>typeof c.title==='string'&&c.group));
});
test('default commands follow a stable intent grouping and exact results outrank aliases', () => {
  const runs = findCommands('').filter((c,i,a)=>!i||a[i-1].group!==c.group).map(c=>c.group);
  assert.deepEqual(runs,['Tabs & windows','Browse','Library','Browser','Dexi']);
  assert.equal(findCommands('open settings')[0].id,'settings');
  assert.deepEqual(findCommands(' CLOSED   RESTORE ').map(c=>c.id),['reopen-tab','recently-closed']);
});
test('typed desktop chords find exact commands in text or platform notation', () => {
  assert.deepEqual(findCommands('Control + Shift + T').map(c=>c.id), ['reopen-tab']);
  assert.deepEqual(findCommands('⌘⇧K').map(c=>c.id), ['find-tab']);
  assert.deepEqual(findCommands('Ctrl L').map(c=>c.id), ['focus-url']);
  assert.deepEqual(findCommands('Ctrl Shift Delete'), []);
});

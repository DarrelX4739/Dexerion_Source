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
  assert.deepEqual(findTabs(tabs, groups, 'c', 'no such page'), {matches:[], count:0});
});

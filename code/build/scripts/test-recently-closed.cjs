'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  MAX_CLOSED_TABS, VISIBLE_AGE_MS, normaliseClosedTabs, appendClosedTab,
  recentWebTabs, removeClosedWebTab,
} = require('../../code/src/main/recently-closed.js');

const now = Date.UTC(2026, 10, 29, 9);
const web = (path, title = 'Field notes') => ({ url: 'https://example.test/' + path, title });

test('V09: existing explicitly closed web rows are visible in their original newest-first order', () => {
  const stored = [web('a'), { url: 'dexerion://history', title: 'History' }, web('b')];
  const { entries, changed } = normaliseClosedTabs(stored);
  assert.equal(changed, true);
  assert.deepEqual(recentWebTabs(entries, now).map(x => x.url), [web('b').url, web('a').url]);
  assert.equal(entries[0].closedAt, null);
  assert.equal(entries[1].url, 'dexerion://history');
  assert.equal(stored[0].id, undefined);
});

test('V09: IDs persist across JSON reload; two identical closures remain distinct', () => {
  let entries = appendClosedTab([], web('same'), now);
  entries = appendClosedTab(entries, web('same'), now - 100); // recording order beats clock skew
  assert.notEqual(entries[0].id, entries[1].id);
  assert.equal(recentWebTabs(entries, now)[0].id, entries[1].id);
  const migrated = normaliseClosedTabs(JSON.parse(JSON.stringify(entries)));
  assert.deepEqual(migrated, { entries, changed: false });
});

test('V09: selecting a nonlatest exact ID consumes only that closure', () => {
  let entries = appendClosedTab([], web('identical'), now);
  entries = appendClosedTab(entries, web('identical'), now);
  entries = appendClosedTab(entries, web('latest'), now);
  const original = structuredClone(entries);
  const lookup = removeClosedWebTab(entries, entries[0].id, now);
  assert.equal(lookup.entry.id, entries[0].id);
  assert.deepEqual(lookup.entries, entries.slice(1));
  assert.deepEqual(entries, original);
  assert.equal(removeClosedWebTab(lookup.entries, entries[0].id, now).entry, null);
});

test('V09: legacy stack retains LIFO, valid nonweb entries and its per-account cap', () => {
  let a = [], b = [];
  for (let i = 0; i < MAX_CLOSED_TABS + 5; i++) a = appendClosedTab(a, web(String(i)), now);
  b = appendClosedTab(b, web('private-account'), now);
  assert.equal(a.length, MAX_CLOSED_TABS);
  assert.equal(a[0].url, web('5').url);
  const tagged = appendClosedTab(a, { url: 'dexerion://history', title: 'History' }, now);
  assert.equal(tagged.at(-1).url, 'dexerion://history');
  assert.equal(recentWebTabs(tagged, now)[0].url, a.at(-1).url);
  assert.equal(removeClosedWebTab(tagged, b[0].id, now).entry, null);
  assert.deepEqual(recentWebTabs(b, now).map(x => x.url), [web('private-account').url]);
});

test('V10: expired entries cannot become a selection, and legacy records lack a fake date', () => {
  let entries = normaliseClosedTabs([web('legacy')]).entries;
  entries = appendClosedTab(entries, web('expired'), now - VISIBLE_AGE_MS - 1);
  entries = appendClosedTab(entries, web('boundary'), now - VISIBLE_AGE_MS);
  assert.deepEqual(recentWebTabs(entries, now).map(x => x.url), [web('boundary').url, web('legacy').url]);
  assert.equal(removeClosedWebTab(entries, entries[1].id, now).entry, null);
  assert.equal(entries.length, 3);
});

test('V10: malformed profile data and valid nonweb records stay out of the page and it rejects stale IDs', () => {
  for (const value of [null, {}, 'not a stack']) assert.deepEqual(normaliseClosedTabs(value), { entries: [], changed: true });
  const items = normaliseClosedTabs([
    null, { url: [] }, { url: 'not a navigable URL' }, { url: 'https:example.test/ambiguity' },
    { url: 'javascript:alert(1)' }, { url: 'data:text/html,test' }, { url: 'dexerion://newtab' },
    { url: 'dexerion://welcome?variant=1' }, { url: 'file:///home/example/document' },
    { url: 'https://user:pass@example.test/path' }, web('valid'),
  ]).entries;
  assert.deepEqual(items.map(x => x.url), [
    'file:///home/example/document', 'https://user:pass@example.test/path', web('valid').url,
  ]);
  assert.deepEqual(recentWebTabs(items, now).map(x => x.url), [web('valid').url]);
  for (const id of [null, [], { id: items[2].id }, ['a'], items[0].id, items[1].id]) {
    assert.equal(removeClosedWebTab(items, id, now).entry, null);
  }
});

test('V10: duplicated corrupted IDs invalidate every ambiguous reference, then safely migrate', () => {
  const one = appendClosedTab([], web('one'), now)[0];
  const colliding = [one, { ...one, ...web('two') }];
  assert.deepEqual(recentWebTabs(colliding, now), []);
  assert.equal(removeClosedWebTab(colliding, one.id, now).entry, null);
  const migrated = normaliseClosedTabs(colliding).entries;
  assert.equal(migrated.length, 2);
  assert.notEqual(migrated[0].id, migrated[1].id);
  assert.ok(migrated.every(x => x.id !== one.id));
  assert.equal(removeClosedWebTab(migrated, one.id, now).entry, null);
});

test('keeps the exact long legacy and newly closed URL ahead of older records', () => {
  const old = web('older');
  const long = web('article#' + 'section-'.repeat(1025) + 'target');
  assert.ok(long.url.length > 8192);
  const original = normaliseClosedTabs([old, long]).entries;
  const migrated = normaliseClosedTabs(JSON.parse(JSON.stringify(original)));
  assert.equal(migrated.changed, false);
  assert.deepEqual(migrated.entries.map(row => row.url), [old.url, long.url]);
  assert.equal(recentWebTabs(migrated.entries, now)[0].url, long.url);
  const selected = removeClosedWebTab(migrated.entries, migrated.entries[1].id, now);
  assert.equal(selected.entry.url, long.url);
  assert.deepEqual(selected.entries.map(row => row.url), [old.url]);

  const savedAt = appendClosedTab(normaliseClosedTabs([old]).entries, long, now);
  assert.equal(savedAt.at(-1).url, long.url);
  assert.equal(normaliseClosedTabs(savedAt).entries.at(-1).url, long.url);
});

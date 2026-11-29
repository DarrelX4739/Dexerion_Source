'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { keywordName, validateKeywordRule, readKeywordRules, changeKeywordRules, resolveKeywordInput, MAX_RULES,
  isKeywordDraft, createAddressShortcuts } =
  require('../../code/src/main/search-keywords');
const search = (target, keyword = 'find') => ({ keyword, kind: 'search', target });
const open = (target, keyword = 'docs') => ({ keyword, kind: 'open', target });

test('normalizes one ASCII word and only accepts a fixed secure destination with one whole query value', () => {
  assert.equal(keywordName(' FiNd-42 '), 'find-42');
  for (const bad of ['wiki.org', '!docs', '1local', 'a\nb', 'a'.repeat(25), 'ＤＯＣＳ', 'Key']) assert.equal(keywordName(bad), null);
  const template = 'https://EXAMPLE.net:443/search?q=%s&sort=alpha';
  assert.deepEqual(validateKeywordRule(search(template)), search('https://example.net/search?q=%s&sort=alpha'));
  assert.deepEqual(validateKeywordRule(search('http://127.0.0.1:9000/x?q=%s')), search('http://127.0.0.1:9000/x?q=%s'));
  assert.deepEqual(validateKeywordRule(open('https://example.net/docs#intro')), open('https://example.net/docs#intro'));
  for (const unsafe of ['javascript:alert(%s)', 'http://example.net/?q=%s', 'https://user:pass@example.net/?q=%s',
    'https://%s.example.net/', 'https://example.net:%s/?q=1', 'https://example.net/%s', 'https://example.net/?%s=1',
    'https://example.net/?q=pre%s', 'https://example.net/?q=%s&term=%s', 'https://example.net/?q=%s&q=fixed',
    'https://example.net/?q=%s&%71=fixed', 'https://example.net/#q=%s', 'https://example.net/?q=%s#x',
    'https://example.net\\@elsewhere.test/?q=%s', 'https:///example.net/?q=%s', 'https://*/?q=%s',
    'https://example.net/?q=%25s', 'https://example.net/?q=%s\n']) {
    assert.equal(validateKeywordRule(search(unsafe)), null, unsafe);
  }
  assert.equal(validateKeywordRule(open(template)), null);
});

test('only a complete explicit command resolves and user input cannot change scheme, origin or query structure', () => {
  const rules = readKeywordRules([search('https://example.net/find?q=%s&mode=fixed'), open('https://example.net/docs#intro')]);
  for (const input of ['find query', 'docs', 'example.net', 'https://example.net/!docs', '!find', '!find\tquery',
    '!docs query', '!finding query', '!find-x query', '!FINDORQUERY abc']) {
    assert.equal(resolveKeywordInput(input, rules), null, input);
  }
  const query = 'cats &q=other #new ?redirect=https://elsewhere.test/%s 🐇';
  const result = resolveKeywordInput(' !FiNd  ' + query + ' ', rules);
  const url = new URL(result.url);
  assert.equal(url.host, 'example.net');
  assert.equal(url.origin, 'https://example.net');
  assert.deepEqual([...url.searchParams], [['q', query], ['mode', 'fixed']]);
  assert.equal(url.hash, '');
  assert.equal(resolveKeywordInput('!DoCs', rules).url, 'https://example.net/docs#intro');
  assert.match(resolveKeywordInput('!find ' + 'x'.repeat(2048), rules).error, /too long/);
  assert.match(resolveKeywordInput('!find \ud800', rules).error, /characters/);
  assert.equal(resolveKeywordInput('!find word', new Map()), null);
});

test('add, replace and remove are bounded, detect case-insensitive duplicates, and never mutate the old rules', () => {
  const none = new Map();
  const alpha = changeKeywordRules(none, { action: 'save', previous: null, ...open('https://example.net/docs') });
  assert.equal(none.size, 0);
  assert.equal(alpha.size, 1);
  assert.throws(() => changeKeywordRules(alpha, { action: 'save', previous: null, ...open('https://example.net/b', 'DOCS') }), /already in use/);
  const renamed = changeKeywordRules(alpha, { action: 'save', previous: 'docs', ...open('https://example.net/b', 'lab') });
  assert.deepEqual([...renamed.keys()], ['lab']);
  assert.deepEqual([...alpha.keys()], ['docs']);
  assert.equal(changeKeywordRules(renamed, { action: 'remove', keyword: 'Lab' }).size, 0);
  assert.throws(() => changeKeywordRules(renamed, { action: 'remove', keyword: 'none' }), /no longer exists/);
  const max = readKeywordRules(Array.from({ length: MAX_RULES + 2 }, (_, i) => open('https://example.net/', 'test' + i)));
  assert.equal(max.size, MAX_RULES);
  assert.throws(() => changeKeywordRules(max, { action: 'save', previous: null, ...open('https://example.net/') }), /up to/);
});

test('explicit drafts are recognized before hitting autocomplete, without loading any profile', () => {
  for (const value of ['!', ' !fi', '!lookup ', '!unknown local text']) assert.equal(isKeywordDraft(value), true);
  for (const value of [null, {}, 'search !docs', 'www.example.net/!', 'https://example.net/!docs']) {
    assert.equal(isKeywordDraft(value), false);
  }
  const disabled = createAddressShortcuts({
    loadAccountKeywords: () => assert.fail('ordinary or protected inputs must not read the profile'),
  }, { accountExists: id => id === 'default', onChange: () => {} });
  assert.equal(disabled.resolve({accountId:'default'}, 'ordinary address'), null);
  assert.equal(disabled.resolve({accountId:'default',private:true}, '!docs'), null);
  assert.equal(disabled.resolve({accountId:'default',preview:true}, '!docs'), null);
  assert.equal(disabled.resolve({accountId:'removed'}, '!docs'), null);
  assert.throws(() => disabled.manage({accountId:'default',private:true}), /regular profile/);
});

test('only successful profile writes advance revisions, expose a new rule or invalidate suggestions', () => {
  const first = {accountId:'default'}, second = {accountId:'second'};
  const calls = [], changes = [];
  const store = new Map(), allowed = new Set(['default','second']);
  let canWrite = true;
  const shortcuts = createAddressShortcuts({
    loadAccountKeywords(id) { calls.push(id); return store.get(id); },
    saveAccountKeywords(id, value) { if (!canWrite) return false; store.set(id, structuredClone(value)); return true; },
  }, { accountExists: id => allowed.has(id), onChange: id => changes.push(id) });
  assert.deepEqual(shortcuts.manage(first), []);
  assert.equal(store.size, 0);
  const save = (target, previous = null) => ({action:'save',previous,...open(target)});
  shortcuts.manage(first, save('https://example.net/docs'));
  const firstRevision = shortcuts.resolve(first,'!docs');
  assert.equal(firstRevision.revision, 1);
  assert.deepEqual(shortcuts.manage(second), []);
  assert.equal(shortcuts.resolve(second,'!docs'), null);
  canWrite = false;
  assert.throws(() => shortcuts.manage(first, save('https://example.net/new', 'docs')), /Could not save/);
  assert.deepEqual(shortcuts.resolve(first,'!docs'), firstRevision);
  assert.deepEqual(changes,['default']);
  canWrite = true;
  shortcuts.manage(first, save('https://example.net/new', 'docs'));
  assert.equal(shortcuts.resolve(first,'!docs').revision, 2);
  assert.equal(shortcuts.resolve(first,'!docs').url, 'https://example.net/new');
  shortcuts.removeAccount('default');
  allowed.delete('default');
  assert.equal(shortcuts.resolve(first,'!docs'), null);
  assert.deepEqual(calls,['default','second']);
  assert.deepEqual(changes,['default','default']);
});

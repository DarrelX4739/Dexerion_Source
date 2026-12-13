'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');

// Exercise the actual local builder without starting Electron or a provider.
const source = readFileSync(require.resolve('../../code/src/main/browser.js'), 'utf8');
const start = source.indexOf('function buildSuggestLocal(');
const end = source.indexOf('async function enrichSuggestions(', start);
assert.ok(start >= 0 && end > start);
const build = new Function('Aof', source.slice(start, end) + '\nreturn buildSuggestLocal;')(A => ({ A }));

const query = 'NeEdLe';
const search = { label: query, sub: 'Search', icon: '⌕', kind: 'search', phrase: query };
const entry = n => ({ title: 'needle ' + n, url: 'https://fixture.invalid/' + n });
const row = ({ title, url }, icon) => ({ label: title || url, sub: url, icon, kind: 'goto', url });
const history = [1, 2, 3, 4, 5].map(entry);
const recent = history.map(h => row(h, '◷'));
const early = entry('early');
const late = { title: '', url: 'https://fixture.invalid/NEEDLE' };

function fixture(size, matches) {
  let reads = 0;
  const rows = Array.from({ length: size }, (_, i) => ({ title: 'other', url: 'https://fixture.invalid/' + i }));
  if (matches) {
    rows[0] = history[0];
    rows[1] = early;
    rows[size - 1] = late;
  }
  function counted(array) {
    return new Proxy(array, {
      get(target, key) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return target[key];
      },
    });
  }
  const roots = { bar: counted(rows.slice(0, 2)), other: counted(rows.slice(2, -1)), imported: counted(rows.slice(-1)) };
  return { bookmarks: { roots }, reads: () => reads };
}

for (const size of [250, 5000, 10000]) {
  test('New Tab skips all bookmark positions when full, size ' + size, () => {
    const data = fixture(size, true);
    assert.deepEqual(build({ ...data, history: history.slice(0, 3) }, '  NeEdLe ', 4), [search, ...recent.slice(0, 3)]);
    assert.equal(data.reads(), 0);
  });

  test('New Tab below cap preserves duplicate filtering, order and custom roots, size ' + size, () => {
    const data = fixture(size, true);
    assert.deepEqual(build({ ...data, history: [history[0], history[0]] }, query, 4),
      [search, recent[0], row(early, '★'), row(late, '★')]);
    assert.equal(data.reads(), size);
    const miss = fixture(size, false);
    assert.deepEqual(build({ ...miss, history: [] }, query, 4), [search]);
    assert.equal(miss.reads(), size);
  });

  test('Address bar retains the sixth row and full flatten, size ' + size, () => {
    const data = fixture(size, true);
    assert.deepEqual(build({ ...data, history }, query, 10), [search, ...recent.slice(0, 4), row(early, '★')]);
    assert.equal(data.reads(), size);
  });
}

test('Empty input and full small caps never access roots', () => {
  const account = { history, get bookmarks() { assert.fail('unexpected bookmark access'); } };
  assert.deepEqual(build(account, '  ', 4), []);
  for (const cap of [1, 2, 3, 4, 5])
    assert.deepEqual(build(account, query, cap), [search, ...recent.slice(0, cap - 1)]);
});

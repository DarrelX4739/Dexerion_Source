'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {rank, ignoresKey} = require('../../code/src/renderer/command-search');

const rows = Object.freeze([
  { key:'a', title:'Documentation', domain:'docs.example', meta:'Engineering · https://docs.example/guide' },
  { key:'b', title:'Docs', domain:'memo.example', meta:'Other window · https://memo.example/docs' },
  { key:'c', title:'Docs', domain:'wiki.example', meta:'Research · https://wiki.example/start' },
  { key:'d', title:'Manage extensions', aliases:'add on' },
]);
test('exact title outranks prefix while tied duplicates stay separate and stable', () => {
  assert.deepEqual(rank(rows, 'ＤＯＣＳ').map(x => x.key), ['b','c','a']);
  assert.deepEqual(rank(rows, '').map(x => x.key), ['a','b','c','d']);
});
test('queries span workspace and host fields without constructing a command', () => {
  assert.deepEqual(rank(rows, '  research   wiki ').map(x => x.key), ['c']);
  assert.deepEqual(rank(rows, 'add on').map(x => x.key), ['d']);
  assert.deepEqual(rank(rows, 'javascript:alert(1)'), []);
  assert.equal(rank(rows, 'docs', 1).length, 1);
});
test('IME events can never dispatch Enter or arrow navigation before composition finishes', () => {
  assert.equal(ignoresKey({key:'Enter', isComposing:true}, false), true);
  assert.equal(ignoresKey({key:'Enter', keyCode:229}, false), true);
  assert.equal(ignoresKey({key:'ArrowDown'}, true), true);
  assert.equal(ignoresKey({key:'Enter'}, false), false);
});

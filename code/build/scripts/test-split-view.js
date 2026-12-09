'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { splitRects, readyToSplit, createTabBoundsWriter } = require('../../code/src/main/split-view');

test('split panes fill the native page area without spilling into chrome or each other', () => {
  const area = { x: 224, y: 104, width: 815, height: 610 };
  const [left, right] = splitRects(area);
  assert.deepEqual(left, { x: 224, y: 104, width: 404, height: 610 });
  assert.deepEqual(right, { x: 634, y: 104, width: 405, height: 610 });
  assert.equal(right.x + right.width, area.x + area.width);
  assert.equal(splitRects({ ...area, width: 505 }), null);
  assert.equal(splitRects({ ...area, height: 0 }), null);
});

test('only existing usable tab contents can be included in split view', () => {
  const view = { webContents: { isDestroyed: () => false, getURL: () => 'https://example.com' } };
  assert.equal(readyToSplit({ view }), true);
  for (const state of ['sleeping', 'lazy', 'loading', 'failure']) assert.equal(readyToSplit({ view, [state]: true }), false);
  assert.equal(readyToSplit({ view: null }), false);
  assert.equal(readyToSplit({ view: { webContents: { ...view.webContents, getURL: () => '' } } }), false);
  assert.equal(readyToSplit({ view: { webContents: { ...view.webContents, isDestroyed: () => true } } }), false);
});


test('tab bounds writes preserve every distinct frame, skip only exact repeats, and never share native view identity', () => {
  const write = createTabBoundsWriter(), applied = [];
  const a = { setBounds(rect) { applied.push(['A', { ...rect }]); } };
  const b = { setBounds(rect) { applied.push(['B', { ...rect }]); } };
  const inactive = { x: 0, y: 40, width: 0, height: 0 };
  const active = { x: 54, y: 40, width: 700, height: 490 };
  assert.equal(write(a, inactive), true);
  assert.equal(write(b, inactive), true);
  assert.equal(write(b, { ...inactive }), false);
  assert.equal(write(a, active), true);
  assert.equal(write(a, { ...active }), false);
  assert.equal(write(a, { ...active, width: 740 }), true);
  assert.equal(write(b, { ...inactive, y: 0 }), true);
  assert.equal(write(a, inactive), true);
  assert.deepEqual(applied, [
    ['A', inactive], ['B', inactive], ['A', active],
    ['A', { ...active, width: 740 }], ['B', { ...inactive, y: 0 }], ['A', inactive],
  ]);
});

test('native bounds failures are retried and client rectangles are snapshotted by value', () => {
  const write = createTabBoundsWriter();
  let attempts = 0;
  const owner = { setBounds() { if (++attempts === 1) throw new Error('native view temporarily unavailable'); } };
  const bounds = { x: 0, y: 0, width: 500, height: 115 };
  assert.throws(() => write(owner, bounds), /temporarily unavailable/);
  assert.equal(write(owner, bounds), true);
  bounds.x = 1;
  assert.equal(write(owner, bounds), true);
  assert.equal(write(owner, { ...bounds }), false);
  assert.equal(attempts, 3);
});

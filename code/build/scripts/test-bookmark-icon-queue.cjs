'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { setImmediate: turn } = require('node:timers/promises');
const { runInNewContext } = require('node:vm');
const { createBookmarkIconQueue } = require('../../code/src/main/bookmark-icon-queue');

test('a 120-icon backfill peaks at four; a new explicit star starts in the reserved fifth slot', async () => {
  const enqueue = createBookmarkIconQueue();
  const unfinished = new Map(), launched = [];
  let peak = 0;
  const run = label => () => new Promise(resolve => {
    launched.push(label);
    unfinished.set(label, resolve);
    peak = Math.max(peak, unfinished.size);
  });
  for (let i = 0; i < 120; i++) enqueue('saved:' + i, run(i));
  await turn();
  assert.deepEqual(launched, [0, 1, 2, 3]);
  assert.equal(enqueue('saved:52', run('explicit-existing-key'), true), true);
  assert.equal(enqueue('saved:52', run('duplicate'), true), false);
  assert.equal(enqueue('saved:116', run('duplicate-bg')), false);
  await turn();
  assert.equal(launched.at(-1), 'explicit-existing-key');
  assert.equal(peak, 5);
  let steps = 0;
  while (unfinished.size && steps++ < 40) {
    const batch = [...unfinished.values()];
    unfinished.clear();
    batch.forEach(resolve => resolve());
    await turn();
  }
  assert.equal(launched.length, 120);
  assert.equal(new Set(launched).size, 120);
  assert.equal(launched.includes(52), false);
  assert.equal(launched.includes('duplicate'), false);
  assert.equal(peak, 5);
});

test('failed workers release their slots and do not strand backfilled icons', async () => {
  const enqueue = createBookmarkIconQueue(), ran = [];
  for (let i = 0; i < 12; i++) enqueue(i, () => {
    ran.push(i);
    if (i === 0) throw Error('fetch failed');
    if (i === 2) return Promise.reject(Error('response failed'));
  });
  await turn();
  assert.deepEqual(ran, [...Array(12).keys()]);
});

test('resolver skips queued icons after their bookmark or account is removed', async () => {
  const file = path.resolve(__dirname, '../../code/src/main/browser.js');
  const source = fs.readFileSync(file, 'utf8');
  const start = source.indexOf('  function resolveBookmarkFavicon(');
  const end = source.indexOf('  function notifyNewTabBookmarkIcons(', start);
  assert(start >= 0 && end > start);
  const jobs = new Map(), network = [], saves = [];
  const roots = { bar: [{ url: 'https://site.test/one' }, { url: 'https://site.test/two' }, { url: 'https://site.test/three' }] };
  const profile = { bookmarks: { roots } };
  let live = true;
  const resolve = runInNewContext(source.slice(start, end) + '\nresolveBookmarkFavicon', {
    URL, faviconNoIcon: new Set(), queueBookmarkIcon: (key, run) => jobs.set(key, run),
    getAccountMeta: () => live, accData: () => profile,
    faviconDataUrl: async url => { if (url) network.push(url); return url ? 'data:image/gif;base64,QQ==' : ''; },
    patchBookmarkFavicon: () => true, saveAcc: (id, scope) => saves.push([id, scope]),
    pushStateForAccount() {}, notifyNewTabBookmarkIcons() {},
  });
  for (const { url } of roots.bar) resolve('one', url, '');
  roots.bar.shift();
  const [removed, retained, gone] = [...jobs.values()];
  await removed();
  await retained();
  live = false;
  await gone();
  assert.deepEqual(network, ['https://site.test/favicon.ico']);
  assert.deepEqual(saves, [['one', 'bookmarks']]);
});

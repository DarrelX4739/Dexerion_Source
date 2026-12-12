'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const file = path.resolve(__dirname, '../../code/src/main/browser.js');
const source = readFileSync(file, 'utf8');
const start = source.indexOf('  const FAVICON_MAX_BYTES = ');
const faviconStart = source.indexOf('  function faviconDataUrl(', start);
const end = source.indexOf('  function patchBookmarkFavicon', faviconStart);
assert(start >= 0 && faviconStart > start && end > faviconStart);
const limit = 256 * 1024;

function favicon(fetch) {
  return runInNewContext(source.slice(start, end) + '\nfaviconDataUrl', {
    net: { fetch }, AbortSignal, Buffer, Set,
  });
}

function makeResponse({ type = 'image/png', size, chunks = [], status = 200 } = {}) {
  const events = { pulls: 0, aborted: 0 };
  const body = new ReadableStream({
    pull(controller) {
      const i = events.pulls++;
      if (i < chunks.length) controller.enqueue(chunks[i]);
      else controller.close();
    },
    cancel() { events.aborted++; },
  }, { highWaterMark: 0 });
  const headers = { 'Content-Type': type };
  if (size !== undefined) headers['Content-Length'] = String(size);
  return { res: new Response(body, { headers, status }), events };
}

test('small image and exact-limit image stream into inline bookmark icons', async () => {
  for (const length of [7, limit]) {
    const bytes = Buffer.alloc(length, 3);
    const stream = makeResponse({ size: length, chunks: [bytes.subarray(0, 2), bytes.subarray(2)] });
    assert.equal(await favicon(async () => stream.res)('https://bookmarks.test/icon.png'),
      'data:image/png;base64,' + bytes.toString('base64'));
    assert.equal(stream.events.aborted, 0);
  }
});

test('rejects a known oversized or wrong-type favicon without consuming its body', async () => {
  for (const args of [{ size: limit + 1 }, { type: 'text/plain' }, { status: 404 }]) {
    const stream = makeResponse({ ...args, chunks: [Buffer.alloc(7)] });
    assert.equal(await favicon(async () => stream.res)('https://bookmarks.test/icon.png'), '');
    assert.deepEqual(stream.events, { pulls: 0, aborted: 1 });
  }
});

test('cancels an oversized image even when length is missing or understated', async () => {
  for (const size of [undefined, 2]) {
    const stream = makeResponse({ size, chunks: [Buffer.alloc(limit), Buffer.alloc(1), Buffer.alloc(1)] });
    assert.equal(await favicon(async () => stream.res)('https://bookmarks.test/icon.png'), '');
    assert.deepEqual(stream.events, { pulls: 2, aborted: 1 });
  }
});

test('preserves inline and non-HTTP handling and tolerates fetch failure', async () => {
  let calls = 0;
  const read = favicon(async () => { calls++; throw Error('offline'); });
  assert.equal(await read('data:image/png;base64,QQ=='), 'data:image/png;base64,QQ==');
  assert.equal(await read('file:///icon.png'), '');
  assert.equal(await read('https://bookmarks.test/icon.png'), '');
  assert.equal(calls, 1);
});

test('completed icons invalidate only live, normal New Tabs of the owning account, without sending payloads', () => {
  const start = source.indexOf('  function notifyNewTabBookmarkIcons(');
  const end = source.indexOf('  function publishBookmarks(', start);
  assert(start >= 0 && end > start);
  const seen = [], url = 'dexerion://newtab';
  const tab = (label, current = url, destroyed = false) => ({ url, view: { webContents: {
    getURL: () => current, isDestroyed: () => destroyed, send: (...args) => seen.push([label, ...args]),
  } } });
  const win = (accountId, entries, opts = {}) => ({ accountId, ...opts,
    win: { isDestroyed: () => false }, tabs: new Map(entries.map((entry, i) => [i, entry])),
  });
  const windows = new Map([
    [1, win('a', [tab('valid'), tab('navigated', 'https://example.test'), tab('gone', url, true)])],
    [2, win('a', [tab('private')], { private: true })],
    [3, win('a', [tab('preview')], { preview: true })],
    [4, win('b', [tab('other-account')])],
  ]);
  const notify = runInNewContext(source.slice(start, end) + '\nnotifyNewTabBookmarkIcons', { windows });
  notify('a');
  assert.deepEqual(seen, [['valid', 'dex:bookmark-icons-changed']]);
});

test('reading newly completed icons does not restart backfill', () => {
  const start = source.indexOf("  ipcMain.handle('dex:bookmark-favicons',");
  const end = source.indexOf('\n  });', start);
  assert(start >= 0 && end > start);
  const a = 'https://fixture.test/with', b = 'https://fixture.test/without';
  const icon = 'data:image/png;base64,QQ==';
  const calls = [];
  let handler;
  runInNewContext(source.slice(start, end + 6), {
    ipcMain: { handle: (_name, callback) => { handler = callback; } },
    Aof: () => ({ st: { accountId: 'a' }, A: { bookmarks: { roots: { other: [{ url: a, favicon: icon }, { url: b }] } } } }),
    resolveBookmarkFavicon: (...args) => calls.push(args),
  });
  assert.equal(handler({}, false)[a], icon);
  assert.deepEqual(calls, []);
  assert.equal(handler({})[a], icon);
  assert.deepEqual(calls, [['a', b, '']]);
});

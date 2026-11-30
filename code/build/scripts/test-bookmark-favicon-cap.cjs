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

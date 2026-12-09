'use strict';
// Same worker script and full result cloning for named baseline and Rust arms.
const assert = require('node:assert/strict');
const { parentPort, workerData } = require('node:worker_threads');
const { performance } = require('node:perf_hooks');
const { parseBookmarkFile } = require('./bookmark-boundary.cjs');

assert.ok(parentPort);
assert.ok(workerData.arm === 'js' || workerData.arm === 'rust');
const runtime = workerData.arm === 'rust'
  ? require('./bookmark-wasm-runtime.cjs').openRuntime(workerData.payload, workerData.sha256)
  : null;
let last = 0;
parentPort.on('message', ({ id, input }) => {
  try {
    assert.ok(Number.isSafeInteger(id) && id > last && typeof input === 'string');
    last = id;
    const begin = performance.now();
    const reply = runtime ? runtime.parse(input) : { route: 'js', result: parseBookmarkFile(input) };
    const parseMs = performance.now() - begin;
    const { heapUsed } = process.memoryUsage();
    parentPort.postMessage({ id, ...reply, parseMs, heapUsed, wasmLinearBytes: runtime ? runtime.heapBytes() : 0 });
  } catch (error) {
    parentPort.postMessage({ id, failure: error.name });
  }
});
parentPort.postMessage({ ready: true, wasmBytes: runtime ? runtime.bytes : 0 });

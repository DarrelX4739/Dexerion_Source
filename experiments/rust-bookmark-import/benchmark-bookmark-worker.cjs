'use strict';
// Matched, synthetic Node harness; the shipping browser is not started.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { writeFileSync } = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { setTimeout: pause, setImmediate: immediate } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');
const { parseBookmarkFile, TARGET_BLOB } = require('./bookmark-boundary.cjs');
const threadPath = path.join(__dirname, 'bookmark-bench-worker.cjs');
const header = '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<DL><p><DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Toolbar</H3><DL><p>\n';
const footer = '</DL><p>\n</DL><p>\n';
const families = ['ordinary', 'noisy'];
const sizes = [500, 5000, 20000];
const orders = [
  ['main', 'js', 'rust'], ['rust', 'js', 'main'], ['js', 'main', 'rust'],
  ['rust', 'main', 'js'], ['js', 'rust', 'main'], ['main', 'rust', 'js'],
];
const warmBlocks = 24, coldBlocks = 12;
const stockChecksum = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stats = input => {
  const a = [...input].sort((x, y) => x - y);
  assert.ok(a.length);
  const q = quantile => a[Math.ceil(a.length * quantile) - 1];
  return { p50: q(0.5), p95: q(0.95), max: a.at(-1) };
};

function fixture(family, count) {
  let result = header;
  for (let i = 0; i < count; i++) {
    if (family === 'ordinary') {
      result += '<DT><A HREF="https://fixture.example/p/' + i + '?x=1&amp;y=2" ADD_DATE="1700000000">Research ' + i + ' &amp; notes</A>\n';
      continue;
    }
    const part = i % 32;
    if (part === 0) result += '<DT><H3>资料 Café 🚀</H3><DL>';
    if (part === 30) result += '<template><svg></template><a href=x>ignore</a></svg></template>';
    if (part === 19) result += '<script><!-- </scriptx> --></SCRIPT\u00A0>';
    if (part === 7) result += '<a href="&nbsp;">discard</a>';
    const key = i % 9 ? i : Math.floor(i / 9);
    result += '<DT><A TITLE="x>y" HREF="https://fixture.example/p/' + key + '?x=1&amp;y=2" HREF=ignore>' +
      '研究 ' + i + ' Unicode İ café 🚀 <b>section</b> &#x41; &amp; ' +
      'notes-pattern and several more title words '.repeat(part % 7) + '</A>\n';
    if (part === 31 || i === count - 1) result += '</DL>';
  }
  return result + footer;
}

function nextMessage(w) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail(Error('fixture worker request timeout')), 30_000);
    function clear() {
      clearTimeout(timer);
      w.off('message', answer);
      w.off('error', fail);
      w.off('exit', exited);
    }
    function answer(msg) { clear(); resolve(msg); }
    function fail(err) { clear(); reject(err); }
    function exited(code) { fail(Error('fixture worker exited with code ' + code)); }
    w.once('message', answer);
    w.once('error', fail);
    w.once('exit', exited);
  });
}
async function open(arm, config) {
  const t = performance.now();
  const w = new Worker(threadPath, { workerData: { arm, ...config } });
  try {
    const first = await nextMessage(w);
    assert.equal(first.ready, true);
    if (arm === 'rust') assert.ok(first.wasmBytes > 0);
    else assert.equal(first.wasmBytes, 0);
    return { w, readyMs: performance.now() - t, wasmBytes: first.wasmBytes };
  } catch (error) {
    await w.terminate();
    throw error;
  }
}
let sequence = 0;
async function call(w, input, expectedRoute) {
  const id = ++sequence;
  const delivery = nextMessage(w);
  w.postMessage({ id, input });
  const reply = await delivery;
  assert.equal(reply.id, id, 'wrong request');
  assert.equal(reply.failure, undefined, 'worker errored');
  assert.equal(reply.route, expectedRoute, 'unexpected fallback or route');
  return reply;
}
function direct(input) {
  const t = performance.now();
  const result = parseBookmarkFile(input);
  return { route: 'main', result, parseMs: performance.now() - t,
    heapUsed: process.memoryUsage().heapUsed, wasmLinearBytes: 0 };
}
async function measure(f) {
  await pause(6);
  let prev = performance.now(), largestGapMs = 0, peakSampledRss = process.memoryUsage.rss();
  const startingRss = peakSampledRss;
  const timer = setInterval(() => {
    const t = performance.now();
    largestGapMs = Math.max(largestGapMs, t - prev);
    prev = t;
    peakSampledRss = Math.max(peakSampledRss, process.memoryUsage.rss());
  }, 2);
  const start = performance.now(), cpu = process.cpuUsage();
  const first = immediate().then(() => performance.now() - start);
  try {
    const reply = await f();
    const wallMs = performance.now() - start;
    const costs = process.cpuUsage(cpu);
    const firstImmediateMs = await first;
    await immediate();
    largestGapMs = Math.max(largestGapMs, performance.now() - prev);
    peakSampledRss = Math.max(peakSampledRss, process.memoryUsage.rss());
    return { ...reply, wallMs, largestGapMs, firstImmediateMs, cpuUs: costs.user + costs.system,
      startingRss, peakSampledRss, deltaSampledRss: peakSampledRss - startingRss };
  } finally {
    clearInterval(timer);
  }
}

async function selfTest() {
  const { w } = await open('js', {});
  try {
    let compared = 0;
    for (const family of families) for (const rows of [1, 500, 5000]) {
      const input = fixture(family, rows);
      const expected = parseBookmarkFile(input);
      assert.ok(expected && expected.links.length >= rows);
      const result = await measure(() => call(w, input, 'js'));
      assert.deepEqual(result.result, expected);
      assert.ok(result.wallMs >= result.parseMs && result.largestGapMs >= 0 && result.cpuUs >= 0);
      compared++;
    }
    console.log('Validated ' + compared + ' full-object stock JS worker fixture results; no Rust or performance qualification.');
  } finally { await w.terminate(); }
}
async function run(payload, sha256, out) {
  assert.ok(payload && /^[a-f0-9]{64}$/u.test(sha256) && out,
    'use: benchmark-bookmark-worker.cjs compiled.wasm trusted_sha256 report.json');
  const config = { payload: path.resolve(payload), sha256 };
  const inputs = families.flatMap(family => sizes.map(rows => {
    const input = fixture(family, rows), stock = parseBookmarkFile(input);
    assert.ok(stock);
    return { family, rows, input, golden: stockChecksum(stock),
      inputUtf8Bytes: Buffer.byteLength(input), inputUtf16Units: input.length, decodedLinks: stock.links.length,
      warm: [], cold: [] };
  }));
  const coldBoth = ['js', 'rust'];
  const sampleFields = ['wallMs', 'parseMs', 'largestGapMs', 'firstImmediateMs', 'cpuUs',
    'heapUsed', 'startingRss', 'peakSampledRss', 'deltaSampledRss', 'wasmLinearBytes'];
  const summarize = rows => Object.fromEntries(sampleFields.map(f => [f, stats(rows.map(r => r[f]))]));
  function validate(x, reply) {
    const { result, id, ...numbers } = reply;
    assert.equal(stockChecksum(result), x.golden, 'materialized packet differs from old JS');
    return numbers;
  }

  // Fresh workers for each cold arm. This includes file read/hash/compile in
  // Rust, worker startup/copies, processing and first full cloned object.
  for (let block = 0; block < coldBlocks; block++) {
    for (let i = 0; i < inputs.length; i++) {
      const cell = (i + block) % inputs.length;
      const x = inputs[cell];
      const order = (block + cell) % 2 ? coldBoth : [...coldBoth].reverse();
      const row = { order };
      for (const arm of order) {
        let lane;
        try {
          const reply = await measure(async () => {
            lane = await open(arm, config);
            return { ...await call(lane.w, x.input, arm), readyMs: lane.readyMs };
          });
          row[arm] = validate(x, reply);
        } finally {
          if (lane) await lane.w.terminate();
        }
      }
      x.cold.push(row);
    }
  }

  const lanes = {};
  let wasmBytes;
  try {
    for (const arm of coldBoth) lanes[arm] = await open(arm, config);
    wasmBytes = lanes.rust.wasmBytes;
    for (const x of inputs) {
      for (let i = 0; i < 4; i++) {
        validate(x, direct(x.input));
        for (const arm of coldBoth) validate(x, await call(lanes[arm].w, x.input, arm));
      }
    }
    // No overlapping request/arm. Balance all arm orderings in every cell.
    for (let block = 0; block < warmBlocks; block++) {
      for (let i = 0; i < inputs.length; i++) {
        const cell = (i + block) % inputs.length;
        const x = inputs[cell];
        const order = orders[(block + cell) % orders.length];
        const row = { order };
        for (const arm of order) {
          const reply = await measure(() => arm === 'main' ? direct(x.input) : call(lanes[arm].w, x.input, arm));
          row[arm] = validate(x, reply);
        }
        x.warm.push(row);
      }
    }
  } finally {
    for (const { w } of Object.values(lanes)) await w.terminate();
  }
  for (const workload of inputs) {
    for (const armOrder of orders) {
      const name = armOrder.join(',');
      assert.equal(workload.warm.filter(row => row.order.join(',') === name).length, warmBlocks / orders.length);
    }
    assert.equal(workload.cold.filter(row => row.order[0] === 'rust').length, coldBlocks / 2);
  }
  const report = {
    schema: 1, node: process.version, platform: process.platform, arch: process.arch, payloadSha256: sha256,
    parserGitBlob: TARGET_BLOB, wasmBytes, attemptedFallbacks: 0,
    scope: 'synthetic Node full clone/result; no Electron, profile, UI, browser or merge test',
    memoryScope: 'rss is process-wide sampled, not actual peak nor per-worker RSS; heapUsed is sampled selected lane; Wasm linear size is not RSS',
    coldScope: 'fresh worker/instance and JS load or Wasm read+digest+compile; no OS cache drop, no machine-cold claim',
    workloads: inputs.map(({ input, warm, cold, ...x }) => ({
      ...x,
      warmBlocks: warm.length, coldBlocks: cold.length,
      warm: Object.fromEntries(orders[0].map(arm => [arm, summarize(warm.map(row => row[arm]))])),
      cold: Object.fromEntries(coldBoth.map(arm => [arm, {
        ...summarize(cold.map(row => row[arm])), readyMs: stats(cold.map(row => row[arm].readyMs)),
      }])),
      pairedWarmRustVsJsWallMs: stats(warm.map(row => row.rust.wallMs - row.js.wallMs)),
      pairedColdRustVsJsWallMs: stats(cold.map(row => row.rust.wallMs - row.js.wallMs)),
      raw: { warm, cold },
    })),
  };
  writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  console.log('Measured fully materialized Rust Wasm, stock JS worker and stock main on ' + inputs.length + ' synthetic workload cells.');
}

const [payload, digest, out] = process.argv.slice(2);
(payload === '--self-test' ? selfTest() : run(payload, digest, out)).catch(error => {
  console.error(error);
  process.exitCode = 1;
});

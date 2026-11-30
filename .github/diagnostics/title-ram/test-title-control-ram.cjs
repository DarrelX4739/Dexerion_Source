'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fourArmOrder, workloadUrls } = require('../../../code/build/scripts/measure-sample-guard.cjs');
const { fixtureBody, sampleArm, verifyWorkload, summarize, ARMS, TRIALS, MIB } = require('./title-control-ram.cjs');

test('title-only arms reuse the canonical literal, nine origins and canvas routes', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../../code/build/scripts/measure-protocol.js'), 'utf8');
  const canonical = fixtureBody(source, 'ANIMATED_HTML');
  assert.match(canonical, /width="960" height="640"/);
  assert.match(canonical, /new URLSearchParams\(location.search\).get\('title'\) !== 'fixed'/);
  assert.match(canonical, /if \(dynamicTitle && f % 30 === 0\) document.title =/);
  assert.match(fixtureBody(source, 'STATIC_HTML'), /Idle page/);
  const make = fixedTitle => workloadUrls('http://127.0.0.1:1234', { foreground: 'animated', backgroundTabs: 8, fixedTitle }, true);
  const dynamic = make(false);
  assert.equal(new Set(dynamic.map(x => new URL(x).origin)).size, 9);
  assert.deepEqual(make(true).map(u => u.replace('&title=fixed', '')), dynamic);
  assert.throws(() => fixtureBody(source + '\nconst ANIMATED_HTML = `<!doctype html>`;', 'ANIMATED_HTML'), /unique plain literal/);
  assert.throws(() => fixtureBody('const ANIMATED_HTML = `<!doctype html>${something}`;', 'ANIMATED_HTML'), /unique plain literal/);
});
const t0 = '2026-11-30T01:02:03.0000000Z';
const renderer = (pid, privateWsBytes) => ({ pid, privateWsBytes, startedUtc: t0, cmdline: '--type=renderer' });
const shell = { pid: 2, frameId: 'frame', loaderId: 'loader', isolate: 'isolate' };
const snapshot = () => [{ pid: 1, startedUtc: t0, privateWsBytes: 12 }, renderer(2, 22), renderer(3, 8)];
const measure = (treeA, treeB, identityB = shell) => sampleArm({ treeA, treeB, identityA: shell, identityB, shellRequired: true });

test('whole-tree accounting includes the real shell exactly once; generation is checked at both endpoints', () => {
  const a = snapshot(), b = snapshot();
  b[1].privateWsBytes += 5;
  assert.deepEqual(measure(a, b), {
    wholeTreeBytes: { A: 42, B: 47 }, shell: { pid: 2, startedUtc: t0, A: 22, B: 27 }, processCount: 3,
  });
  assert.throws(() => measure(a, b, { ...shell, loaderId: 'replacement' }), /frame, loader or isolate changed/);
  assert.throws(() => measure(a, b, { ...shell, pid: 3 }), /frame, loader or isolate changed/);
  assert.throws(() => measure(a, b.map(p => ({ ...p, startedUtc: '2026-11-30T04:05:06.0000000Z' }))), /generations changed/);
});
test('fails if shell is not an owned renderer, process churn occurs, or native counters are missing', () => {
  const a = snapshot(), b = snapshot();
  for (const lost of [null, -2, undefined]) assert.throws(() => measure(a,
    b.map(p => p.pid === 3 ? { ...p, privateWsBytes: lost } : p)), /missing private resident/);
  assert.throws(() => measure(a, b.map(p => p.pid === 2 ? { ...p, cmdline: '--type=utility' } : p)), /not a measured owned renderer/);
  assert.throws(() => measure(a, b.map(p => p.pid === 2 ? { ...p, cmdline: '--type=renderer "--no-sandbox"' } : p)), /non-native process/);
  assert.throws(() => measure(a, b.slice(0, 2)), /generations changed/);
  const edge = sampleArm({ treeA: a, treeB: b, shellRequired: false });
  assert.equal(edge.shell, null);
});

const urls = workloadUrls('http://127.0.0.1:1234', { foreground: 'animated', backgroundTabs: 8 }, true);
const before = { frames: 60, clockMs: 1000, timeOrigin: 100000, width: 1100, height: 600, scale: 1,
  title: 'Measure probe frame 60', visible: true, fixedCanvas: true, tabs: urls, targets: urls, url: urls[0] };
const after = { ...before, frames: 992, title: 'Measure probe frame 990', clockMs: 16500 };
test('proves matched viewport and advancing dynamic title without mutating canvas', () => {
  assert.equal(verifyWorkload(before, after, urls, 'dynamic', 15500).fixtureTabs, 9);
  assert.throws(() => verifyWorkload(before, { ...after, title: before.title }, urls, 'dynamic', 15500), /actual painted frames/);
  assert.throws(() => verifyWorkload(before, { ...after, scale: 1.5 }, urls, 'dynamic', 15500), /viewport changed/);
  assert.throws(() => verifyWorkload(before, { ...after, targets: urls.slice(1) }, urls, 'dynamic', 15500), /exact nine tabs/);
  assert.throws(() => verifyWorkload(before, after, urls, 'dynamic', 14900), /unexpected interval/);
  const title = 'Dexerion measure probe - animated';
  assert(verifyWorkload({ ...before, title }, { ...after, title }, urls, 'fixed', 15500).fps >= 30);
  assert.throws(() => verifyWorkload({ ...before, title }, after, urls, 'fixed', 15500), /fixed title changed/);
});

const rounds = (anchor, treeGain = 4) => Array.from({ length: TRIALS }, (_, i) => ({ trial: i + 1,
  arms: fourArmOrder(ARMS, i + 1, anchor).map(arm => {
    const active = arm.title === 'dynamic' ? 1 : 0;
    const dex = arm.browser === 'dexerion';
    const absolute = (100 + i + active * (dex ? treeGain : 1)) * MIB;
    const working = (30 + active * 2) * MIB;
    return { ...arm, version: dex ? 'Chrome/44' : 'Edge/44',
      memory: { wholeTreeBytes: { A: absolute - MIB, B: absolute }, shell: dex ? { A: working, B: working } : null },
      workload: { viewport: dex ? [1100, 600, 1] : [1200, 600, 1], fps: 60, wallMs: 15500 },
    };
  }),
}));
test('four-arm balance and paired summary separate shell and tree, Edge is a control only', () => {
  for (let anchor = 0; anchor < ARMS.length; anchor++) {
    const input = rounds(anchor);
    for (let pos = 0; pos < ARMS.length; pos++) assert.equal(new Set(input.map(row =>
      row.arms[pos].browser + '/' + row.arms[pos].title)).size, 4);
    const r = summarize(input, anchor);
    assert.equal(r.complete, true);
    assert.equal(r.pairedRounds, 4);
    assert.equal(r.results.dexerion.shell.B.pairedMedianDeltaMiB, 2);
    assert.equal(r.results.dexerion.wholeTree.B.pairedMedianDeltaMiB, 4);
    assert.equal(r.results.edge.wholeTree.B.pairedMedianDeltaMiB, 1);
    assert.equal(r.results.dexerionMinusEdgeTitleDeltaB.pairedMedianMiB, 3);
    assert.equal(r.results.investigateTitleOnlyCandidate, true);
  }
  assert.equal(summarize(rounds(0, 2), 0).results.investigateTitleOnlyCandidate, false);
});
test('no partial extrapolation with an invalid, out-of-order, unmatched, or cross-version arm', () => {
  const cases = [
    rows => { rows[1].arms[1].error = 'native check'; },
    rows => { rows[0].arms.reverse(); },
    rows => { rows[2].arms[0].workload.fps = 40; },
    rows => { rows[3].arms.filter(a => a.browser === 'edge').forEach(a => a.version = 'Edge/45'); },
    rows => { rows[1].arms[2].workload.viewport[2] = 2; },
  ];
  for (const corrupt of cases) {
    const rows = rounds(1);
    corrupt(rows);
    const r = summarize(rows, 1);
    assert.equal(r.complete, false);
    assert.equal(r.results, null);
    assert.ok(r.invalid.length);
  }
});

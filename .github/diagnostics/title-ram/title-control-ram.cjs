'use strict';

const assert = require('node:assert/strict');
const { fourArmOrder, foregroundSample, matchesInventory } = require('../../../code/build/scripts/measure-sample-guard.cjs');

const BROWSERS = ['edge', 'dexerion'];
const ARMS = BROWSERS.flatMap(browser => ['dynamic', 'fixed'].map(title => ({ browser, title })));
const TRIALS = 4;
const SETTLE_MS = 39000;
const SAMPLE_MS = 15000;
const MIB = 1048576;
const FIXED_TITLE = 'Dexerion measure probe - animated';
const UNSAFE_SWITCH = /(?:^|[\s"])--(?:no-sandbox|disable-web-security|disable-site-isolation-trials|disable-gpu)(?=[=\s"]|$)/i;
const birth = p => typeof p?.startedUtc === 'string' && p.startedUtc.endsWith('Z') && Number.isFinite(Date.parse(p.startedUtc));
const positive = n => Number.isSafeInteger(n) && n > 0;

// Read the canonical literal without running or duplicating the normal
// benchmark. Refuse interpolation/escaped source rather than serving a
// different fixture if its representation changes.
function fixtureBody(source, name) {
  assert(['STATIC_HTML', 'ANIMATED_HTML'].includes(name), 'unknown canonical fixture');
  const hits = [...source.matchAll(new RegExp('^const ' + name + ' = `([^`]*?)`;', 'gm'))];
  assert(hits.length === 1 && hits[0][1].startsWith('<!doctype html>') &&
    !hits[0][1].includes('${') && !hits[0][1].includes('\\'), 'canonical fixture is not a unique plain literal');
  return hits[0][1];
}

function sampleArm({ treeA, treeB, identityA, identityB, shellRequired }) {
  function indexed(rows) {
    assert(Array.isArray(rows) && rows.length >= 2, 'process tree missing');
    const index = new Map(rows.map(p => [p.pid, p]));
    assert(index.size === rows.length && rows.every(p => positive(p.pid) && birth(p) &&
      Number.isSafeInteger(p.privateWsBytes) && p.privateWsBytes >= 0 &&
      !UNSAFE_SWITCH.test(p.cmdline || '')), 'non-native process, missing birth, or missing private resident counter');
    return index;
  }
  const a = indexed(treeA), b = indexed(treeB);
  assert(a.size === b.size && [...a].every(([pid, p]) => b.get(pid)?.startedUtc === p.startedUtc),
    'owned process generations changed between endpoints');
  const total = xs => [...xs.values()].reduce((n, p) => n + p.privateWsBytes, 0);
  const wholeTreeBytes = { A: total(a), B: total(b) };
  assert(positive(wholeTreeBytes.A) && positive(wholeTreeBytes.B), 'invalid whole-tree private resident sum');
  let shell = null;
  if (shellRequired) {
    assert(positive(identityA?.pid) && ['pid', 'frameId', 'loaderId', 'isolate'].every(k =>
      identityA[k] && identityA[k] === identityB?.[k]), 'exact shell PID, frame, loader or isolate changed');
    const p = a.get(identityA.pid), q = b.get(identityA.pid);
    assert([p, q].every(x => x && /(?:^|\s)--type=renderer(?=[\s"]|$)/.test(x.cmdline || '') &&
      positive(x.privateWsBytes)), 'exact shell not a measured owned renderer at both endpoints');
    shell = { pid: p.pid, startedUtc: p.startedUtc, A: p.privateWsBytes, B: q.privateWsBytes };
  } else {
    assert(!identityA && !identityB, 'unexpected shell claim for Edge');
  }
  return { wholeTreeBytes, shell, processCount: a.size };
}

function verifyWorkload(before, after, urls, mode, wallMs) {
  for (const f of [before, after]) {
    assert(matchesInventory(f.tabs, urls) && matchesInventory(f.targets, urls) && f.url === urls[0] &&
      f.fixedCanvas && f.visible && Number.isInteger(f.width) && f.width >= 928 && Number.isInteger(f.height) &&
      f.height >= 592 && Number.isFinite(f.scale) && f.scale > 0, 'foreground, exact nine tabs, canvas or targets changed');
  }
  assert(Number.isFinite(wallMs) && wallMs >= SAMPLE_MS && wallMs <= SAMPLE_MS + 6500, 'unexpected interval between native snapshots');
  for (const k of ['width', 'height', 'scale']) assert.equal(before[k], after[k], 'viewport changed within arm');
  const { fps } = foregroundSample(before, after, wallMs / 1000, true);
  assert(fps >= 30, 'foreground FPS below 30');
  if (mode === 'fixed') {
    assert(before.title === FIXED_TITLE && after.title === FIXED_TITLE, 'fixed title changed');
  } else {
    assert.equal(mode, 'dynamic');
    const frame = v => Number(/^Measure probe frame ([0-9]+)$/.exec(v.title)?.[1]);
    assert([before, after].every(v => positive(frame(v)) && v.frames >= frame(v) && v.frames - frame(v) < 30)
      && frame(after) > frame(before), 'dynamic title did not track actual painted frames');
  }
  return { fps, viewport: [before.width, before.height, before.scale], wallMs,
    initialTitle: before.title, finalTitle: after.title, fixtureTabs: urls.length };
}

function pairedCompatible(fixed, dynamic) {
  assert(fixed.version && fixed.version === dynamic.version &&
    JSON.stringify(fixed.workload.viewport) === JSON.stringify(dynamic.workload.viewport) &&
    Math.abs(fixed.workload.fps - dynamic.workload.fps) <= Math.max(3, fixed.workload.fps * 0.05) &&
    Math.abs(fixed.workload.wallMs - dynamic.workload.wallMs) <= 1800,
  'paired browser version, viewport/DPR, frames or sample timing differed');
}

const median = xs => {
  assert(xs.length > 0);
  const a = xs.slice().sort((x, y) => x - y);
  return (a[Math.floor((a.length - 1) / 2)] + a[Math.ceil((a.length - 1) / 2)]) / 2;
};
const units = bytes => Math.round(bytes / MIB * 100) / 100;
const rnd = n => Math.round(n * 100) / 100;
function deltaStats(samples) {
  const deltas = samples.map(([fixed, dynamic]) => dynamic - fixed);
  const pct = samples.map(([fixed, dynamic]) => 100 * (dynamic / fixed - 1));
  return {
    pairs: samples.length, fixedMedianMiB: units(median(samples.map(x => x[0]))),
    dynamicMedianMiB: units(median(samples.map(x => x[1]))), pairedMedianDeltaMiB: units(median(deltas)),
    pairedRangeMiB: [units(Math.min(...deltas)), units(Math.max(...deltas))],
    pairedMedianDeltaPct: rnd(median(pct)), rawPairedDeltaBytes: deltas,
  };
}

function summarize(trials, anchor) {
  assert(Number.isInteger(anchor) && anchor >= 0 && anchor < ARMS.length, 'invalid order anchor');
  const verified = [];
  const invalid = [];
  const versions = Object.fromEntries(BROWSERS.map(k => [k, new Set()]));
  for (let i = 1; i <= TRIALS; i++) {
    const t = trials[i - 1];
    try {
      assert(t?.trial === i, 'missing trial');
      const order = fourArmOrder(ARMS, i, anchor);
      assert.deepEqual(t.arms.map(({ browser, title }) => ({ browser, title })), order, 'unbalanced arm order');
      const pair = {};
      for (const browser of BROWSERS) {
        const get = title => t.arms.find(a => a.browser === browser && a.title === title);
        const fixed = get('fixed'), dynamic = get('dynamic');
        assert(fixed?.memory && dynamic?.memory && !fixed.error && !dynamic.error, browser + ' arm missing or invalid');
        pairedCompatible(fixed, dynamic);
        const memory = [fixed.memory, dynamic.memory];
        const whole = phase => memory.map(x => x.wholeTreeBytes?.[phase]);
        const shell = phase => memory.map(x => x.shell?.[phase]);
        for (const phase of ['A', 'B']) {
          assert(whole(phase).every(positive), 'missing whole-tree metric');
          assert(browser !== 'dexerion' || shell(phase).every((m, n) => positive(m) && m <= whole(phase)[n]),
            'missing Dexerion shell metric');
        }
        pair[browser] = { whole: { A: whole('A'), B: whole('B') },
          shell: browser === 'dexerion' ? { A: shell('A'), B: shell('B') } : null };
        versions[browser].add(fixed.version);
      }
      assert.equal(t.arms.every(a => a.workload.viewport[2] === t.arms[0].workload.viewport[2]), true, 'DPR differs across browser controls');
      verified.push(pair);
    } catch (e) { invalid.push({ trial: i, reason: String(e.message).split('\n')[0] }); }
  }
  for (const browser of BROWSERS) {
    if (versions[browser].size > 1) invalid.push({ trial: null, reason: browser + ' version changed between trials' });
  }
  if (invalid.length) return { complete: false, pairedRounds: verified.length, invalid, results: null };
  const byPhase = (browser, metric) => Object.fromEntries(['A', 'B'].map(phase => [phase,
    deltaStats(verified.map(pair => pair[browser][metric][phase]))]));
  const dexerion = { wholeTree: byPhase('dexerion', 'whole'), shell: byPhase('dexerion', 'shell') };
  const edge = { wholeTree: byPhase('edge', 'whole') };
  const differences = dexerion.wholeTree.B.rawPairedDeltaBytes.map((n, i) => n - edge.wholeTree.B.rawPairedDeltaBytes[i]);
  const signal = dexerion.wholeTree.B.rawPairedDeltaBytes.every(n => n > 0) &&
    median(dexerion.wholeTree.B.rawPairedDeltaBytes) >= 3 * MIB &&
    median(dexerion.wholeTree.A.rawPairedDeltaBytes) > 0 &&
    median(dexerion.shell.B.rawPairedDeltaBytes) > 0;
  return { complete: true, pairedRounds: verified.length, invalid, results: { dexerion, edge,
    dexerionMinusEdgeTitleDeltaB: { pairedMedianMiB: units(median(differences)),
      pairedRangeMiB: [units(Math.min(...differences)), units(Math.max(...differences))] },
    investigateTitleOnlyCandidate: signal,
  } };
}

module.exports = { BROWSERS, ARMS, TRIALS, SETTLE_MS, SAMPLE_MS, MIB, UNSAFE_SWITCH, fixtureBody,
  sampleArm, verifyWorkload, summarize };

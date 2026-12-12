'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { NtExecutable, NtExecutableResource } = require('resedit');
const { calculateCheckSumForPE } = require('pe-library');
const { ORIGINAL, PATCHED, SHELL_FILE, ARM_NAMES, digest, payload, validatePayload, checkOwnedRoot,
  compareArchiveRows, comparableWindowsExe } = require('./packaged-pair.cjs');
const { roundOrder, summarizePairs } = require('./measure-app-ram.cjs');
const tools = { NtExecutable, NtExecutableResource, calculateCheckSumForPE };

test('reviewed patch admits only the exact shell path and original/candidate blobs', () => {
  const text = payload();
  validatePayload(text);
  assert.throws(() => validatePayload(text.replace(ORIGINAL, PATCHED)), /before\/after/);
  assert.throws(() => validatePayload(text + '\ndiff --git a/release.yml b/release.yml'), /non-shell/);
  assert.throws(() => validatePayload(text.replaceAll(SHELL_FILE, 'code/code/main.js')), /non-shell/);
  const root = path.join(os.tmpdir(), 'dex-title-rail-ab');
  checkOwnedRoot(root, os.tmpdir());
  assert.throws(() => checkOwnedRoot(path.join(root, 'nested'), os.tmpdir()), /dedicated hosted/);
});
function asarRows(shellHash, version = 'one') {
  return new Map([
    ['src/renderer/shell.html', { type: 'file', sha256: 'html', unpacked: false, executable: false }],
    ['src/renderer/shell.js', { type: 'file', sha256: shellHash, unpacked: false, executable: false }],
    ['package.json', { type: 'file', sha256: version, unpacked: false, executable: false }],
  ]);
}
test('package parity rejects extra entries, packaging metadata, or any non-shell source difference', () => {
  compareArchiveRows(asarRows('old'), asarRows('new'));
  assert.throws(() => compareArchiveRows(asarRows('old'), asarRows('new', 'two')), /unrelated packaged app entry/);
  const newRows = asarRows('new');
  newRows.set('unexpected-test-fixture', { type: 'file', sha256: 'new', unpacked: false });
  assert.throws(() => compareArchiveRows(asarRows('old'), newRows), /file sets differ/);
  assert.throws(() => compareArchiveRows(asarRows('old'), asarRows('old')), /payload is absent, unchanged/);
  const leaked = asarRows('old');
  leaked.set('.github/diagnostics/title-rail-app-ab/measure-app-ram.cjs', { type: 'file', sha256: 'tool' });
  assert.throws(() => compareArchiveRows(leaked, leaked), /diagnostic fixture appeared/);
});
function winPE(header, marker = 'unrelated runtime', checksummed = true) {
  const exe = NtExecutable.createEmpty(true, false);
  const res = NtExecutableResource.from(exe);
  res.entries.push({ type: 'INTEGRITY', id: 'ELECTRONASAR', lang: 1033, codepage: 1200,
    bin: Buffer.from(JSON.stringify([{ file: 'resources\\app.asar', alg: 'SHA256', value: digest(header) }])) });
  res.entries.push({ type: 'OTHER', id: 'FIXED', lang: 1033, codepage: 1200, bin: Buffer.from(marker) });
  res.outputResource(exe);
  const bytes = exe.generate();
  if (checksummed) calculateCheckSumForPE(bytes, true);
  return Buffer.from(bytes);
}
test('real PE parsing normalizes only each verified ASAR hash and derived checksum in memory', () => {
  const a = winPE('header A'), b = winPE('header B');
  const rawBefore = [digest(a), digest(b)];
  assert.notEqual(...rawBefore);
  assert.deepEqual(comparableWindowsExe(a, 'header A', tools), comparableWindowsExe(b, 'header B', tools));
  assert.deepEqual([digest(a), digest(b)], rawBefore, 'input bytes must not change');
  assert.throws(() => comparableWindowsExe(b, 'header A', tools), /disagrees with its own ASAR header/);
  assert.notDeepEqual(comparableWindowsExe(a, 'header A', tools),
    comparableWindowsExe(winPE('header B', 'different runtime'), 'header B', tools));
  assert.notDeepEqual(comparableWindowsExe(a, 'header A', tools),
    comparableWindowsExe(winPE('header A', undefined, false), 'header A', tools));
  const corrupt = Buffer.from(a);
  corrupt[corrupt.length - 1] ^= 1;
  assert.throws(() => comparableWindowsExe(corrupt, 'header A', tools), /PE checksum is invalid/);
});
const MIB = 2 ** 20;
function four(anchor, diff = 5) {
  return Array.from({ length: 4 }, (_, i) => ({
    trial: i + 1, arms: roundOrder(i + 1, anchor).map(arm => {
      const base = (arm === 'baseline' ? 200 + diff : 200) + i;
      return { arm, version: 'Chrome/150', workload: { viewport: [1100, 640, 1], fps: 60, wallMs: 15500, fixtureTabs: 9 },
        memory: { wholeTreeBytes: { A: (base - 2) * MIB, B: base * MIB },
          shell: { A: (arm === 'baseline' ? 45 : 40) * MIB, B: (arm === 'baseline' ? 46 : 41) * MIB } } };
    }),
  }));
}
test('app-vs-app compares exact 4 pairs in alternating order and reports paired savings in the right direction', () => {
  for (const anchor of [0, 1]) {
    const rows = four(anchor);
    assert.deepEqual(rows.slice(0, 2).map(r => r.arms[0].arm), [ARM_NAMES[anchor], ARM_NAMES[1 - anchor]]);
    const r = summarizePairs(rows, anchor);
    assert(r.complete);
    assert.equal(r.results.wholeTree.B.pairedMedianSavingMiB, 5);
    assert.equal(r.results.shell.B.pairedMedianSavingMiB, 5);
    assert.equal(r.results.investigateMaterialSaving, true);
  }
  assert.equal(summarizePairs(four(0, 2), 0).results.investigateMaterialSaving, false);
  assert.equal(summarizePairs(four(0, -2), 0).results.wholeTree.B.pairedMedianSavingMiB, -2);
});
test('noise, incomplete paired rounds, version drift, and non-equivalent work never lead to an aggregate', () => {
  const breaks = [
    r => r.pop(),
    r => r[1].arms.reverse(),
    r => { r[1].arms[0].error = 'process churn'; },
    r => { r[0].arms[0].workload.viewport[2] = 1.25; },
    r => { r[3].arms[0].workload.fps = 50; },
    r => { r[2].arms[0].workload.wallMs = 19000; },
    r => { r[2].arms[1].memory.shell.B = null; },
    r => { r[3].arms.forEach(x => { x.version = 'Chrome/151'; }); },
  ];
  for (const breakOne of breaks) {
    const rows = four(1);
    breakOne(rows);
    const r = summarizePairs(rows, 1);
    assert.equal(r.complete, false);
    assert.equal(r.results, null);
    assert(r.invalid.length);
  }
});

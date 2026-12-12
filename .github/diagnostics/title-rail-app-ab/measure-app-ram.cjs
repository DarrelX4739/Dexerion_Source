'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomInt } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { fileURLToPath } = require('node:url');
const build = path.resolve(__dirname, '../../../code/build/scripts');
const { openNative, pagesIn, isShellUrl, waitFor } = require(path.join(build, 'measure-native-browser.cjs'));
const { verifiedNativeTree, workloadUrls, matchesInventory } = require(path.join(build, 'measure-sample-guard.cjs'));
const { traceShellIdentity } = require('../title-ram/measure-title-control-ram.cjs');
const { TRIALS, SETTLE_MS, SAMPLE_MS, MIB, UNSAFE_SWITCH, fixtureBody,
  sampleArm, verifyWorkload } = require('../title-ram/title-control-ram.cjs');
const { ARM_NAMES, digest, checkOwnedRoot, requireHosted, verifySources, verifyPackages } = require('./packaged-pair.cjs');

const DEADLINE_MS = 22 * 60 * 1000;
const errorText = err => String(err?.message || err).split('\n')[0].slice(0, 175);
function roundOrder(trial, anchor) {
  assert(Number.isSafeInteger(trial) && trial >= 1 && trial <= TRIALS && [0, 1].includes(anchor));
  return ((trial - 1 + anchor) % 2) === 0 ? [...ARM_NAMES] : [...ARM_NAMES].reverse();
}
const validBytes = n => Number.isSafeInteger(n) && n > 0;
function compatible(baseline, candidate) {
  assert(baseline?.memory && candidate?.memory && !baseline.error && !candidate.error, 'one app arm missing or invalid');
  const a = baseline.workload, b = candidate.workload;
  assert(baseline.version && baseline.version === candidate.version &&
    Array.isArray(a?.viewport) && JSON.stringify(a.viewport) === JSON.stringify(b?.viewport) &&
    a.fixtureTabs === 9 && b.fixtureTabs === 9 &&
    a.fps >= 30 && b.fps >= 30 &&
    Math.abs(a.fps - b.fps) <= Math.max(3, a.fps * 0.05) &&
    Math.abs(a.wallMs - b.wallMs) <= 1800, 'app version, viewport/DPR, painted frames or sample timing changed');
  for (const row of [baseline, candidate]) {
    for (const p of ['A', 'B']) {
      assert(validBytes(row.memory.shell?.[p]) && validBytes(row.memory.wholeTreeBytes?.[p]) &&
        row.memory.shell[p] <= row.memory.wholeTreeBytes[p], 'shell or whole-tree private resident reading missing');
    }
  }
}
const median = values => {
  const s = values.slice().sort((a, b) => a - b);
  return (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2;
};
const mib = raw => Math.round(raw / MIB * 100) / 100;
function summarizePairs(trials, anchor) {
  assert(Array.isArray(trials) && trials.length <= TRIALS, 'wrong number of pairs');
  const accepted = [], invalid = [], versions = new Set();
  for (let i = 1; i <= TRIALS; i++) {
    const trial = trials[i - 1];
    try {
      assert(trial?.trial === i, 'missing exact pair');
      assert.deepEqual(trial.arms.map(row => row.arm), roundOrder(i, anchor), 'not the planned balanced order');
      const baseline = trial.arms.find(row => row.arm === 'baseline');
      const candidate = trial.arms.find(row => row.arm === 'candidate');
      compatible(baseline, candidate);
      versions.add(baseline.version);
      accepted.push({ baseline, candidate });
    } catch (e) { invalid.push({ trial: i, reason: errorText(e) }); }
  }
  if (versions.size > 1) invalid.push({ trial: null, reason: 'CDP version changed across trials' });
  if (invalid.length) return { complete: false, pairedRounds: accepted.length, invalid, results: null };
  const measured = (metric, phase) => accepted.map(({ baseline, candidate }) =>
    [baseline.memory[metric][phase], candidate.memory[metric][phase]]);
  const stats = rows => {
    const bytes = rows.map(([a, b]) => a - b);
    return { baselineMedianMiB: mib(median(rows.map(x => x[0]))), candidateMedianMiB: mib(median(rows.map(x => x[1]))),
      pairedMedianSavingMiB: mib(median(bytes)), pairedRangeMiB: [mib(Math.min(...bytes)), mib(Math.max(...bytes))],
      pairedMedianSavingPct: Math.round(median(rows.map(([a, b]) => 1 - b / a)) * 10000) / 100,
      rawPairedSavingBytes: bytes };
  };
  const [wholeTree, shell] = ['wholeTreeBytes', 'shell'].map(metric => Object.fromEntries(
    ['A', 'B'].map(phase => [phase, stats(measured(metric, phase))])));
  const material = wholeTree.B.rawPairedSavingBytes.every(delta => delta > 0) &&
    median(wholeTree.B.rawPairedSavingBytes) >= 3 * MIB && median(wholeTree.A.rawPairedSavingBytes) > 0 &&
    median(shell.B.rawPairedSavingBytes) > 0;
  return { complete: true, pairedRounds: accepted.length, invalid,
    results: { wholeTree, shell, investigateMaterialSaving: material, cdpProduct: [...versions][0] } };
}

const powerShell = (name, ...args) => JSON.parse(execFileSync('powershell.exe',
  ['-NoProfile', '-File', path.join(build, name), ...args],
  { encoding: 'utf8', timeout: 27000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }).trim());
function readOwnedSnapshot(session) {
  const record = powerShell('measure-tree-snapshot.ps1', '-IncludePrivateWorkingSet');
  const tree = verifiedNativeTree(record.processes, session.processId, p =>
    p.name?.toLowerCase() === 'dexerion.exe' && p.cmdline?.toLowerCase().includes(session.profileDir.toLowerCase()) &&
    !UNSAFE_SWITCH.test(p.cmdline));
  assert(!tree.staleParentReferences && !tree.unknownParentReferences, 'uncertain creation-scoped tree membership');
  return { rows: tree.rows, capturedAt: record.capturedAt };
}
function fingerprint() {
  const { osBuild, powerPlanGuid, onAc } = powerShell('measure-env.ps1');
  assert(osBuild && powerPlanGuid && typeof onAc === 'boolean', 'required Windows runner fingerprint missing');
  return { osBuild, powerPlanGuid, onAc, logicalCores: os.cpus().length, memoryBytes: os.totalmem() };
}

async function openApp(item, { chromium, urls, seedDir, prime = false }) {
  const session = await openNative('dexerion', { chromium, executable: item.exe, cwd: item.dir, packaged: true,
    seedDir, preserveProfile: prime });
  try {
    const shell = await waitFor(() => {
      const matches = pagesIn(session.browser).filter(page => isShellUrl(page.url()));
      assert(matches.length <= 1, 'expected one exact packaged shell');
      return matches[0];
    }, 'app shell');
    const shellUrl = new URL(shell.url());
    assert(!shellUrl.hash && !shellUrl.search && path.relative(item.shell, fileURLToPath(shellUrl)) === '',
      'not the exact packaged shell file');
    const state = () => shell.evaluate(() => window.dexerion?.invoke('dex:get-state'));
    const boot = await waitFor(async () => {
      const s = await state();
      return s?.active && s.tabs?.some(t => t.id === s.active && !t.loading) && s.active;
    }, 'native boot tab');
    await shell.evaluate(async id => {
      const ui = window.dexerion;
      for (const t of (await ui.invoke('dex:get-state')).tabs) if (t.id !== id) await ui.invoke('dex:close-tab', t.id);
      await ui.invoke('dex:activate-tab', id);
    }, boot);
    await shell.evaluate(([id, address]) => window.dexerion.invoke('dex:navigate', id, address), [boot, urls[0]]);
    for (const u of urls.slice(1)) await shell.evaluate(url => window.dexerion.invoke('dex:new-tab', url, true), u);
    async function inventory() {
      const [s, { targetInfos }] = await Promise.all([state(), session.devtools.send('Target.getTargets')]);
      const tabs = s?.active === boot && s.tabs.every(t => !t.loading) ? s.tabs.map(t => t.url) : null;
      const targets = targetInfos.filter(t => t.type === 'page' && urls.includes(t.url)).map(t => t.url);
      return matchesInventory(tabs, urls) && matchesInventory(targets, urls) ? { tabs, targets } : null;
    }
    await waitFor(inventory, 'exact nine-site app inventory');
    const front = await waitFor(() => pagesIn(session.browser).find(page => page.url() === urls[0]), 'foreground fixture');
    const foreground = () => front.evaluate(() => {
      const c = document.getElementById('c'), r = c?.getBoundingClientRect();
      return { url: location.href, title: document.title, visible: document.visibilityState === 'visible',
        width: innerWidth, height: innerHeight, scale: devicePixelRatio, frames: window.__dexMeasureFrames,
        clockMs: performance.now(), timeOrigin: performance.timeOrigin, fixedCanvas: Boolean(
          r && c.width === 960 && c.height === 640 && r.left === 0 && r.top === 0 &&
          r.width === 928 && r.height === 592 && r.right <= innerWidth && r.bottom <= innerHeight) };
    });
    await waitFor(async () => (await foreground()).visible, 'visible fixture foreground');
    const { product: version } = await session.devtools.send('Browser.getVersion');
    assert(version, 'missing CDP browser product');
    return { ...session, shell, version, proof: async () => {
      const [tabs, canvas] = await Promise.all([inventory(), foreground()]);
      assert(tabs, 'loaded tab inventory or active fixture changed');
      return { ...tabs, ...canvas };
    } };
  } catch (e) { await session.close(false); throw e; }
}

async function sampleApp(item, options, deadline) {
  const session = await openApp(item, options);
  try {
    const identityA = await traceShellIdentity(session.shell, item.shell);
    assert(identityA.pid !== session.processId, 'shell mapped to the root process');
    await sleep(SETTLE_MS);
    const proofA = await session.proof();
    let a, b;
    try { a = readOwnedSnapshot(session); } catch (e) { throw new Error('native snapshot A: ' + errorText(e)); }
    await sleep(SAMPLE_MS); // No trace, CDP polling, or JS heap activity during the timed window.
    try { b = readOwnedSnapshot(session); } catch (e) { throw new Error('native snapshot B: ' + errorText(e)); }
    const proofB = await session.proof();
    const identityB = await traceShellIdentity(session.shell, item.shell);
    assert(Date.now() <= deadline, 'app A/B diagnostic deadline exceeded');
    const memory = sampleArm({ treeA: a.rows, treeB: b.rows, identityA, identityB, shellRequired: true });
    const workload = verifyWorkload(proofA, proofB, options.urls, 'dynamic',
      Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
    return { version: session.version, workload, memory };
  } finally { await session.close(false); }
}
async function main() {
  const sourceSha = requireHosted();
  const [root, output, extra] = process.argv.slice(2);
  assert(root && output && !extra && path.isAbsolute(output));
  checkOwnedRoot(root);
  const sources = verifySources({ root, sourceSha });
  const { byArm, provenance, requireBuild } = verifyPackages(root, sources);
  const { chromium } = requireBuild('@playwright/test');
  const source = fs.readFileSync(path.join(build, 'measure-protocol.js'), 'utf8');
  const html = { static: fixtureBody(source, 'STATIC_HTML'), animated: fixtureBody(source, 'ANIMATED_HTML') };
  const anchor = randomInt(2), deadline = Date.now() + DEADLINE_MS;
  const temps = new Set();
  let routes = new Map();
  const server = http.createServer((req, res) => {
    const kind = routes.get(req.headers.host + req.url);
    if (req.method !== 'GET' || !kind) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html[kind]);
  });
  const evidence = { provenance, anchor, trials: [], fatal: null, config: {
    sameSource: true, sameHost: true, dynamicVsDynamic: true, distinctLoopbackTabs: 9, trials: TRIALS,
    settleMs: SETTLE_MS, sampleMs: SAMPLE_MS, samplerWarmupSnapshots: 2, animatedSha256: digest(html.animated), staticSha256: digest(html.static),
  }, limitations: [
    'Exploratory app-vs-app only. Both exact unpacked packages come from one Windows Beta checkout, with one reviewed renderer-file difference. No Edge/GPU/power/20% claim.',
    'Same nine dynamic-title canvas fixtures under one on-runner host and one primed disposable profile cloned per arm. Not a population estimate or an idle/other workload result.',
    'Win32 WorkingSetPrivate samples are private resident bytes, not total working set or commit. The traced shell is a subset of its tree. Two endpoint snapshots cannot track processes born and gone within the interval.',
    'Native process setup and exact shell attribution are verified before a common settle and after sample B; no in-window browser tracing or polling.',
    'Warm the Windows private resident sampler on the unmeasured seed session to avoid penalizing the first arm with provider initialization. No warmup reading contributes to scores.',
  ] };
  try {
    const running = once(server, 'listening');
    server.listen(0, '127.0.0.1');
    await running;
    const base = 'http://127.0.0.1:' + server.address().port;
    const priming = workloadUrls(base, { foreground: 'static', backgroundTabs: 0 }, true);
    const urls = workloadUrls(base, { foreground: 'animated', backgroundTabs: 8 }, true);
    routes = new Map([...priming, ...urls].map(raw => {
      const u = new URL(raw);
      return [u.host + u.pathname + u.search, u.pathname.slice(1)];
    }));
    evidence.hostBefore = fingerprint();
    const preseed = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-title-rail-seed-'));
    temps.add(preseed);
    fs.writeFileSync(path.join(preseed, 'settings.json'), JSON.stringify({ whatsNewSeenVersion: provenance.version }), { flag: 'wx' });
    const seed = await openApp(byArm.baseline, { chromium, urls: priming, seedDir: preseed, prime: true });
    temps.add(seed.profileDir);
    try {
      await sleep(4000);
      evidence.samplerWarmup = [];
      for (let i = 0; i < evidence.config.samplerWarmupSnapshots; i++) {
        const start = Date.now(), snapshot = readOwnedSnapshot(seed);
        assert(snapshot.rows.some(row => Number.isSafeInteger(row.privateWsBytes) && row.privateWsBytes > 0),
          'private resident counter not available on this runner');
        evidence.samplerWarmup.push({ elapsedMs: Date.now() - start });
        await sleep(500);
      }
    } finally {
      assert((await seed.close(true)).kept, 'common synthetic profile did not close cleanly');
    }

    for (let i = 1; i <= TRIALS; i++) {
      const pair = { trial: i, arms: [] };
      evidence.trials.push(pair);
      for (const arm of roundOrder(i, anchor)) {
        const row = { arm };
        pair.arms.push(row);
        try {
          assert(deadline - Date.now() >= SETTLE_MS + SAMPLE_MS, 'insufficient remaining diagnostic budget');
          Object.assign(row, await sampleApp(byArm[arm], { chromium, urls, seedDir: seed.profileDir }, deadline));
        } catch (e) { row.error = errorText(e); console.warn('Pair ' + i + ' ' + arm + ': ' + row.error); }
        await sleep(1200);
      }
    }
    evidence.hostAfter = fingerprint();
    assert.deepEqual(evidence.hostAfter, evidence.hostBefore, 'runner fingerprint changed across the measurement');
  } catch (e) {
    evidence.fatal = errorText(e);
    console.error('App A/B: ' + evidence.fatal);
  } finally {
    for (const dir of temps) {
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {}
    }
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
  evidence.analysis = summarizePairs(evidence.trials, anchor);
  if (evidence.fatal) Object.assign(evidence.analysis, { complete: false, results: null });
  fs.writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
  console.log('Dynamic-title app-vs-app private resident diagnostic:', JSON.stringify(evidence.analysis));
  if (!evidence.analysis.complete) process.exitCode = 1;
}
if (require.main === module) main().catch(e => { console.error(errorText(e)); process.exitCode = 1; });
module.exports = { roundOrder, summarizePairs };

'use strict';

// An exploratory isolated Beta-only title A/B. This does not replace or grade
// the current Edge CPU/RAM benchmark, and does not modify either browser.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomInt } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { fileURLToPath } = require('node:url');
const { createRequire } = require('node:module');
const build = path.resolve(__dirname, '../../../code/build');
const buildScripts = path.join(build, 'scripts');
const requireBuild = createRequire(path.join(build, 'package.json'));
const { openNative, edgeExecutable, pagesIn, isShellUrl, waitFor } = require(path.join(buildScripts, 'measure-native-browser.cjs'));
const { fourArmOrder, verifiedNativeTree, workloadUrls, matchesInventory } = require(path.join(buildScripts, 'measure-sample-guard.cjs'));
const { verifiedFramePid } = require(path.join(buildScripts, 'read-site-memory-diagnostic.cjs'));
const { BROWSERS, ARMS, TRIALS, SETTLE_MS, SAMPLE_MS, UNSAFE_SWITCH, fixtureBody,
  sampleArm, verifyWorkload, summarize } = require('./title-control-ram.cjs');

const DEADLINE_MS = 24 * 60 * 1000;
const FRAME_CATEGORY = 'disabled-by-default-devtools.timeline';
const digest = data => createHash('sha256').update(data).digest('hex');
const message = err => String(err?.message || err).split('\n')[0].slice(0, 190);
const limit = (p, ms, label) => Promise.race([p,
  sleep(ms, null, { ref: false }).then(() => { throw new Error(label + ' timed out'); })]);
function shellPath(url, expected) {
  const u = new URL(url);
  assert(isShellUrl(url) && !u.search && !u.hash && path.relative(expected, fileURLToPath(u)) === '',
    'not the exact packaged shell file');
}

async function traceShellIdentity(page, expectedPath) {
  const cdp = await page.context().newCDPSession(page);
  let resolve;
  const complete = new Promise(r => { resolve = r; });
  const events = [];
  let received = 0, frameEvents = 0;
  const onData = ({ value }) => {
    received += value.length;
    for (const event of value) if (event.name === 'TracingStartedInBrowser') {
      frameEvents++;
      if (frameEvents <= 16) events.push(event);
    }
  };
  cdp.on('Tracing.dataCollected', onData);
  cdp.once('Tracing.tracingComplete', resolve);
  const identify = async () => {
    const [{ frameTree }, { id: isolate }] = await Promise.all([
      cdp.send('Page.getFrameTree'), cdp.send('Runtime.getIsolateId'),
    ]);
    const frame = frameTree.frame;
    shellPath(frame.url, expectedPath);
    assert(frame.id && frame.loaderId && isolate && !frameTree.childFrames?.length, 'ambiguous shell document or isolate');
    return { frame, isolate, key: { frameId: frame.id, loaderId: frame.loaderId, isolate } };
  };
  try {
    const before = await limit(identify(), 8000, 'shell identity');
    await limit(cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: {
      recordMode: 'recordUntilFull', includedCategories: [FRAME_CATEGORY], excludedCategories: ['*'],
    } }), 8000, 'shell frame trace start');
    await limit(cdp.send('Tracing.end'), 8000, 'shell frame trace stop');
    const done = await limit(complete, 12000, 'shell frame trace flush');
    assert(done.dataLossOccurred === false && received <= 40000 && frameEvents <= 16, 'shell frame trace incomplete or too large');
    const after = await limit(identify(), 8000, 'shell identity after trace');
    assert.deepEqual(after.key, before.key, 'shell changed during frame trace');
    return { ...before.key, pid: verifiedFramePid(events, before.frame) };
  } finally {
    cdp.off('Tracing.dataCollected', onData);
    cdp.off('Tracing.tracingComplete', resolve);
    await cdp.detach().catch(() => {});
  }
}

function powerShell(file, args = []) {
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-File', path.join(buildScripts, file), ...args],
    { encoding: 'utf8', timeout: 27000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }).trim());
}
function attributedSnapshot(session, kind) {
  const sample = powerShell('measure-tree-snapshot.ps1', ['-IncludePrivateWorkingSet']);
  const image = kind === 'dexerion' ? 'dexerion.exe' : 'msedge.exe';
  const tree = verifiedNativeTree(sample.processes, session.processId, proc =>
    String(proc.name).toLowerCase() === image &&
    proc.cmdline?.toLowerCase().includes(session.profileDir.toLowerCase()) &&
    !UNSAFE_SWITCH.test(proc.cmdline));
  assert(!tree.staleParentReferences && !tree.unknownParentReferences, 'uncertain creation-scoped tree membership');
  return { rows: tree.rows, capturedAt: sample.capturedAt };
}
function fingerprint() {
  const { osBuild, powerPlanGuid, onAc, edgeVersion } = powerShell('measure-env.ps1');
  assert(osBuild && powerPlanGuid && typeof onAc === 'boolean' && edgeVersion && edgeVersion !== 'unknown',
    'required Windows runner fingerprint missing');
  return { osBuild, powerPlanGuid, onAc, edgeVersion };
}

async function prepare(kind, exe, { chromium, urls, seedDir, prime, exactShell }) {
  const dex = kind === 'dexerion';
  const session = await openNative(kind, { chromium, executable: exe, cwd: path.dirname(exe),
    packaged: dex, seedDir, preserveProfile: prime });
  try {
    let shell, front, tabs;
    if (dex) {
      shell = await waitFor(() => {
        const candidates = pagesIn(session.browser).filter(p => isShellUrl(p.url()));
        assert(candidates.length <= 1, 'multiple Dexerion pack shells');
        return candidates[0];
      }, 'packaged shell');
      shellPath(shell.url(), exactShell);
      const state = () => shell.evaluate(() => window.dexerion?.invoke('dex:get-state'));
      const boot = await waitFor(async () => {
        const st = await state();
        return st?.active && st.tabs?.some(t => t.id === st.active && !t.loading) && st.active;
      }, 'Dexerion boot tab');
      // Clone one seeded post-onboarding profile per arm. Keep only this
      // fixture's original boot tab, using the stock normal UI IPC.
      await shell.evaluate(async (id) => {
        const ui = window.dexerion;
        const st = await ui.invoke('dex:get-state');
        for (const tab of st.tabs) if (tab.id !== id) await ui.invoke('dex:close-tab', tab.id);
        await ui.invoke('dex:activate-tab', id);
      }, boot);
      await shell.evaluate(([id, url]) => window.dexerion.invoke('dex:navigate', id, url), [boot, urls[0]]);
      for (const url of urls.slice(1)) await shell.evaluate(u => window.dexerion.invoke('dex:new-tab', u, true), url);
      tabs = async () => {
        const st = await state();
        return st.active === boot && st.tabs.every(t => !t.loading) ? st.tabs.map(t => t.url) : null;
      };
    } else {
      const ctx = session.browser.contexts()[0];
      front = ctx.pages()[0] || await ctx.newPage();
      await front.goto(urls[0], { waitUntil: 'load' });
      for (const url of urls.slice(1)) await (await ctx.newPage()).goto(url, { waitUntil: 'load' });
      await front.bringToFront();
      tabs = () => ctx.pages().map(p => p.url());
    }
    const targets = async () => {
      const { targetInfos } = await session.devtools.send('Target.getTargets');
      return targetInfos.filter(t => t.type === 'page' && urls.includes(t.url)).map(t => t.url);
    };
    await waitFor(async () => matchesInventory(await tabs(), urls) &&
      matchesInventory(await targets(), urls), 'exact browser fixture inventory');
    front ??= await waitFor(() => pagesIn(session.browser).find(p => p.url() === urls[0]), 'foreground fixture');
    const foreground = () => front.evaluate(() => {
      const c = document.getElementById('c'), r = c?.getBoundingClientRect();
      return { url: location.href, title: document.title, visible: document.visibilityState === 'visible',
        frames: window.__dexMeasureFrames, clockMs: performance.now(), timeOrigin: performance.timeOrigin,
        width: innerWidth, height: innerHeight, scale: devicePixelRatio, fixedCanvas: Boolean(
          r && c.width === 960 && c.height === 640 && r.left === 0 && r.top === 0 &&
          r.width === 928 && r.height === 592 && r.right <= innerWidth && r.bottom <= innerHeight) };
    });
    await waitFor(async () => (await foreground()).visible, 'visible foreground');
    const { product: version } = await session.devtools.send('Browser.getVersion');
    assert(version, 'missing browser version');
    return { ...session, version, shell, proof: async () => {
      const [state, inventory, inspected] = await Promise.all([tabs(), targets(), foreground()]);
      return { tabs: state, targets: inventory, ...inspected };
    } };
  } catch (e) { await session.close(false); throw e; }
}

async function runArm(kind, title, exe, options, end) {
  const session = await prepare(kind, exe, options);
  try {
    const identityA = session.shell ? await traceShellIdentity(session.shell, options.exactShell) : null;
    await sleep(SETTLE_MS);
    const proofA = await session.proof();
    const a = attributedSnapshot(session, kind);
    // No trace, heap dump, browser polling, network automation, or GPU
    // collector between Windows snapshots. The fixture alone keeps painting.
    await sleep(SAMPLE_MS);
    const b = attributedSnapshot(session, kind);
    const proofB = await session.proof();
    const identityB = session.shell ? await traceShellIdentity(session.shell, options.exactShell) : null;
    assert(Date.now() <= end, 'title diagnostic deadline exceeded');
    assert(!identityA || identityA.pid !== session.processId, 'shell is not the native root');
    const memory = sampleArm({ treeA: a.rows, treeB: b.rows, identityA, identityB, shellRequired: kind === 'dexerion' });
    const workload = verifyWorkload(proofA, proofB, options.urls, title, Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
    return { version: session.version, workload, memory };
  } finally { await session.close(false); }
}

async function main() {
  assert(process.platform === 'win32' && process.env.RUNNER_OS === 'Windows' &&
    process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_REF === 'refs/heads/beta' &&
    process.env.MEASURE_TITLE_CONTROL === '1' && process.env.MEASURE_CURRENT_CPU_RAM !== '1' &&
    !process.env.DEX_BUILD_DIR && /^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA || ''),
  'independent title diagnostic runs only for hosted Windows Beta');
  const [dex, output, ...rest] = process.argv.slice(2);
  assert(dex && output && !rest.length && path.isAbsolute(dex) && path.isAbsolute(output) &&
    path.basename(dex).toLowerCase() === 'dexerion.exe', 'expected exact unpacked executable and new JSON path');
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), process.env.GITHUB_SHA);
  const asar = path.join(path.dirname(dex), 'resources', 'app.asar');
  const shell = path.join(asar, 'src', 'renderer', 'shell.html');
  const { version } = JSON.parse(requireBuild('@electron/asar').extractFile(asar, 'package.json').toString());
  assert(/^\d+\.\d+\.\d+$/.test(version), 'missing package version for disposable acknowledged notice');
  const { chromium } = requireBuild('@playwright/test');
  const browsers = { dexerion: dex, edge: edgeExecutable() };
  const canonical = fs.readFileSync(path.join(buildScripts, 'measure-protocol.js'), 'utf8');
  const html = { static: fixtureBody(canonical, 'STATIC_HTML'), animated: fixtureBody(canonical, 'ANIMATED_HTML') };
  const end = Date.now() + DEADLINE_MS;
  const anchor = randomInt(ARMS.length);
  const seeds = new Map();
  const preseed = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-title-ram-preseed-'));
  const erase = dir => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  let routes = new Map();
  const server = http.createServer((req, res) => {
    const mode = routes.get(req.headers.host + req.url);
    if (req.method !== 'GET' || !mode) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html[mode]);
  });
  const evidence = { sourceSha: process.env.GITHUB_SHA, ref: process.env.GITHUB_REF,
    archiveSha256: digest(fs.readFileSync(asar)), dexerionExeSha256: digest(fs.readFileSync(dex)), packageVersion: version,
    fixturesSha256: Object.fromEntries(Object.entries(html).map(([k, v]) => [k, digest(v)])),
    anchor, config: { trials: TRIALS, settleMs: SETTLE_MS, sampleMs: SAMPLE_MS, fixtureTabs: 9,
      quietMeasurementInterval: true, noInstallNoPublish: true },
    trials: [], fatal: null, limitations: [
      'One exact packaged Beta and stock Edge on one hosted Windows VM, loaded from matched per-browser disposable seeds. Nine animated loopback tabs; identical HTML and canvas, with one title-control query flag.',
      'Private resident working set is Win32 WorkingSetPrivate (bytes, converted to MiB), not commit, total working set, graphics memory, or RAM saved by a product optimization. Shell is included in its whole-tree total, not additive.',
      'Dynamic minus fixed is descriptive for this workload. Edge title cost is a parallel control, not a different candidate build or a product claim. No CPU/GPU/power inference or 20% release claim. Four balanced rounds are not a population confidence interval.',
      'Trace brackets the interval: exact shell frame, loader, isolate and PID rechecked; owned process-tree PID/creation timestamps verified at both endpoints. Sampling is not continuous and cannot observe processes born and exited between those endpoints.',
      'Uses per-browser warmed throwaway seeds; the Dexerion seed already acknowledges the exact bundled Windows What’s New prompt so neither title arm measures a modal.',
    ] };
  try {
    const starting = once(server, 'listening');
    server.listen(0, '127.0.0.1');
    await starting;
    const base = 'http://127.0.0.1:' + server.address().port;
    const priming = workloadUrls(base, { foreground: 'static', backgroundTabs: 0 }, true);
    const urls = Object.fromEntries(['fixed', 'dynamic'].map(title => [title, workloadUrls(base,
      { foreground: 'animated', backgroundTabs: 8, fixedTitle: title === 'fixed' }, true)]));
    routes = new Map([...priming, ...urls.fixed, ...urls.dynamic].map(raw => {
      const u = new URL(raw);
      return [u.host + u.pathname + u.search, u.pathname.slice(1)];
    }));
    const options = { chromium, exactShell: shell };
    evidence.hostBefore = fingerprint();
    // This file exists only in an owned empty temporary seed; never touch a
    // real user profile, and carry all other shipped preferences unchanged.
    fs.writeFileSync(path.join(preseed, 'settings.json'), JSON.stringify({ whatsNewSeenVersion: version }), { flag: 'wx' });
    for (const browser of BROWSERS) {
      const fresh = await prepare(browser, browsers[browser], { ...options, urls: priming, prime: true,
        seedDir: browser === 'dexerion' ? preseed : undefined });
      await sleep(4000);
      const { kept } = await fresh.close(true);
      assert(kept, 'synthetic browser seed failed to close cleanly');
      seeds.set(browser, fresh.profileDir);
    }
    for (let i = 1; i <= TRIALS; i++) {
      const trial = { trial: i, arms: [] };
      evidence.trials.push(trial);
      for (const arm of fourArmOrder(ARMS, i, anchor)) {
        const row = { ...arm };
        trial.arms.push(row);
        try {
          assert(end - Date.now() >= SETTLE_MS + SAMPLE_MS, 'insufficient remaining diagnostic budget');
          Object.assign(row, await runArm(arm.browser, arm.title, browsers[arm.browser],
            { ...options, urls: urls[arm.title], seedDir: seeds.get(arm.browser), prime: false }, end));
        } catch (e) {
          row.error = message(e);
          console.warn('Trial ' + i + ' ' + arm.browser + '/' + arm.title + ': ' + row.error);
        }
        await sleep(1200);
      }
    }
    evidence.hostAfter = fingerprint();
    assert.deepEqual(evidence.hostAfter, evidence.hostBefore, 'runner fingerprint changed across the diagnostic');
  } catch (e) {
    evidence.fatal = message(e);
    console.error('Title-control diagnostic: ' + evidence.fatal);
  } finally {
    for (const dir of [preseed, ...seeds.values()]) {
      try { erase(dir); } catch {}
    }
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
  evidence.analysis = summarize(evidence.trials, anchor);
  if (evidence.fatal) Object.assign(evidence.analysis, { complete: false, results: null });
  fs.writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
  console.log('Title-only private resident diagnostic:', JSON.stringify(evidence.analysis));
  if (!evidence.analysis.complete) process.exitCode = 1;
}
if (require.main === module) main().catch(e => { console.error(message(e)); process.exitCode = 1; });
module.exports = { traceShellIdentity };

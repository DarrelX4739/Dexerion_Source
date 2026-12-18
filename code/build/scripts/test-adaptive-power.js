'use strict';
// Unit gates for the Adaptive GPU / adaptive power policy. Pure logic only.
const assert = require('node:assert/strict');
const ap = require('../../code/src/main/adaptive-power');
const budgets = require('../../code/src/main/debloat-budgets');

let checks = 0;
const check = (name, fn) => { fn(); checks += 1; console.log('PASS ' + name); };

check('all explicit modes persist; legacy values still migrate to Adaptive', () => {
  assert.deepEqual([...ap.GPU_MODES], ['adaptive', 'hardware', 'software']);
  for (const mode of ap.GPU_MODES) {
    assert.deepEqual(ap.migrateGpuMode(mode), { value: mode, changed: false });
    assert.equal(ap.graphicsMenuChoice('graphics-' + mode), mode);
  }
  for (const action of [null, 'graphics', 'graphics-back', 'graphics-force', '__proto__', {}])
    assert.equal(ap.graphicsMenuChoice(action), null);
  // Every earlier picker value (and junk) maps to Adaptive with a write.
  for (const old of [...ap.LEGACY_GPU_MODES, '', null, undefined, 'nonsense']) {
    assert.equal(ap.migrateGpuMode(old).value, 'adaptive');
    assert.equal(ap.migrateGpuMode(old).changed, true);
  }
  assert.equal(ap.normalizeGpuMode('off'), 'adaptive');
  assert.equal(ap.normalizeGpuMode('cap10'), 'adaptive');
  assert.equal(ap.normalizeGpuMode('balanced'), 'adaptive');
});

check('Adaptive leaves hardware available without forcing GPU raster or buffers', () => {
  const plan = ap.startupGpuPlan({ mode: 'adaptive', onBattery: false, freeMemMB: 8192 });
  assert.equal(plan.disableGpu, false);
  assert.equal(plan.gpuRasterization, false);
  assert.equal(plan.zeroCopy, false);
  assert.equal(plan.gpuMemoryMB, 512);
  assert.equal(plan.tier, 'balanced');
  // Conservative tier: raster stays CPU-side, smaller GPU memory budget.
  const battery = ap.startupGpuPlan({ mode: 'adaptive', onBattery: true, freeMemMB: 8192 });
  assert.equal(battery.disableGpu, false);
  assert.equal(battery.gpuRasterization, false);
  assert.equal(battery.gpuMemoryMB, 256);
  assert.equal(battery.tier, 'minimal');
  assert.equal(ap.startupGpuPlan({ mode: 'adaptive', freeMemMB: 512 }).gpuMemoryMB, 256);
});

check('manual preference wins except for the explicit test seam', () => {
  const hw = ap.startupGpuPlan({ mode: 'hardware', onBattery: true, freeMemMB: 512 });
  assert.equal(hw.disableGpu, false);
  assert.equal(hw.gpuRasterization, true);
  assert.equal(hw.zeroCopy, true);
  assert.equal(hw.gpuMemoryMB, 512);
  const sw = ap.startupGpuPlan({ mode: 'software' });
  assert.equal(sw.disableGpu, true);
  assert.equal(sw.gpuRasterization, false);
  assert.equal(sw.gpuMemoryMB, 0);
  const test = ap.startupGpuPlan({ mode: 'hardware', override: 'off' });
  assert.equal(test.mode, 'software');
  assert.equal(test.override, 'off');
  assert.equal(ap.startupGpuPlan({ override: 'balanced' }).mode, 'adaptive');
});

check('idle, minimized and locked windows suspend GPU demand', () => {
  const now = 1000000;
  assert.equal(ap.decideGpuTier({ minimized: true }, 'accelerated', now, { tierSince: now }), 'suspended');
  assert.equal(ap.decideGpuTier({ locked: true }, 'accelerated', now, { tierSince: now }), 'suspended');
  assert.equal(ap.decideGpuTier({ idleMs: ap.SUSPEND_IDLE_MS + 1 }, 'balanced', now, { tierSince: 0 }), 'suspended');
  assert.equal(ap.decideGpuTier({ idleMs: ap.SUSPEND_IDLE_MS + 1, video: true }, 'balanced', now, { tierSince: 0 }), 'accelerated');
});

check('real GPU work upgrades immediately; downgrades use hysteresis', () => {
  const now = 1000000;
  assert.equal(ap.decideGpuTier({ webgl: true }, 'minimal', now, { tierSince: 0 }), 'accelerated');
  assert.equal(ap.decideGpuTier({ video: true }, 'minimal', now, { tierSince: 0 }), 'accelerated');
  assert.equal(ap.decideGpuTier({}, 'accelerated', now, { tierSince: now - 1000 }), 'accelerated');
  assert.equal(ap.decideGpuTier({}, 'accelerated', now, { tierSince: now - 20000 }), 'minimal');
  assert.equal(ap.decideGpuTier({}, 'accelerated', now, { tierSince: 0, lastDemandAt: now - 300 }), 'accelerated');
  assert.equal(ap.decideGpuTier({}, 'accelerated', now, { tierSince: 0, lastDemandAt: now - 16000 }), 'minimal');
});

check('battery and tight RAM cap animation-only GPU demand', () => {
  assert.equal(ap.desiredTier({ animation: true, onBattery: true }), 'balanced');
  assert.equal(ap.desiredTier({ animation: true, freeMemMB: 512 }), 'balanced');
  assert.equal(ap.desiredTier({ video: true, onBattery: true }), 'accelerated');
  assert.equal(ap.desiredTier({ webgl: true, onBattery: true, freeMemMB: 512, cpuPct: 98 }), 'accelerated');
  assert.equal(ap.desiredTier({ animation: true, cpuPct: 90 }), 'balanced');
});

check('runtime cadence adapts without throttling page work', () => {
  const active = ap.runtimePlan({}, undefined, 0, null, budgets.BUDGETS);
  assert.equal(active.gpuTier, 'minimal');
  assert.equal(active.sweepIntervalMs, budgets.BUDGETS.sweepIntervalMs);
  assert.equal(active.backgroundThrottling, true);
  const battery = ap.runtimePlan({ onBattery: true, animation: true }, undefined, 0, null, budgets.BUDGETS);
  assert.equal(battery.sweepIntervalMs, active.sweepIntervalMs * 2);
  assert.ok(battery.idleSleepMs <= 90000);
  const suspended = ap.runtimePlan({ minimized: true }, undefined, 0, null, budgets.BUDGETS);
  assert.equal(suspended.gpuTier, 'suspended');
  assert.equal(suspended.sampleMetrics, false);
  assert.equal(suspended.sweepIntervalMs, budgets.BUDGETS.sweepIntervalMs * 3);
});

check('every plan stays inside bounded, reversible budgets', () => {
  for (const s of [
    {}, { onBattery: true }, { minimized: true }, { idleMs: 99999999 },
    { freeMemMB: 1 }, { cpuPct: 100 }, { webgl: true }, { video: true, locked: true },
  ]) {
    const plan = ap.runtimePlan(s, undefined, 0, null, budgets.BUDGETS);
    assert.ok(ap.TIERS.includes(plan.gpuTier));
    assert.ok(plan.sweepIntervalMs >= 15000 && plan.sweepIntervalMs <= 300000);
    assert.ok(plan.idleSleepMs >= 30000 && plan.idleSleepMs <= 1800000);
  }
});

console.log('adaptive-power: ' + checks + ' checks PASS');

const { test: scheduledCheck } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createProbeBudget, createSleepGuard } = require('../../code/src/main/sleep-guard');
const { shouldSleepTab } = require('../../code/src/main/pomodoro');

function scheduledSweepFixture() {
  const code = fs.readFileSync(path.join(__dirname, '../../code/src/main/browser.js'), 'utf8');
  function exactSection(start, end) {
    const a = code.indexOf(start), b = code.indexOf(end, a);
    assert.ok(a >= 0 && b > a, 'missing production scheduler or discard fixture anchor');
    return code.slice(a, b);
  }
  let now = 1000000, focused = true, timerMax = 0, inMemory = 0, peakMemory = 0, holdMemory;
  const beganAt = now, timers = new Set(), metrics = [], closed = [], admissions = [], pm = new EventEmitter();
  const win = { isMinimized: () => false, contentView: { removeChildView() {} } };
  const st = { id: 1, win, active: 1, activeWorkspaceId: 1, tabs: new Map() };
  const windows = new Map([[st.id, st]]);
  const time = () => now;
  const sleepGuard = createSleepGuard();
  function addTab(id, props = {}) {
    const framesInSubtree = [{}];
    if (props.frame) framesInSubtree.push({});
    const wc = Object.assign(new EventEmitter(), {
      isCurrentlyAudible: () => Boolean(props.audible), isDestroyed: () => false,
      isLoadingMainFrame: () => Boolean(props.loading), mainFrame: { framesInSubtree },
      executeJavaScriptInIsolatedWorld(world, snippets) {
        assert.equal(world, 999);
        assert.match(snippets[0].code, /__dexerionSafeToDiscard/);
        admissions.push({ id, at: now - beganAt });
        return props.probe ? props.probe() : Promise.resolve(props.safe !== false);
      },
      close() { closed.push({ id, at: now - beganAt }); },
    });
    const tab = { id, workspaceId: props.workspaceId || 1, lastActive: now, loading: props.loading,
      url: 'https://example.test/' + id, view: { webContents: wc } };
    sleepGuard.watch(wc);
    st.tabs.set(id, tab);
    return tab;
  }
  addTab(1);
  const api = vm.runInNewContext([
    exactSection('  const playingMedia = new WeakMap()', '  // B1'),
    exactSection('  function isPresented(', '  function syncActivePage('),
    exactSection('  function powerSignals()', '  // ---------- Focus Timer (Pomodoro)'),
    exactSection('  function sleepDecision(', '  // ---------- memory budget'),
    '({applyPowerPlan, markInteraction, markWindowEvent, powerState})',
  ].join('\n'), {
    Date: { now: time }, windows, BrowserWindow: { getFocusedWindow: () => focused ? win : null },
    adaptivePower: ap, BUDGETS: budgets.OPTIMIZED, os: { freemem: () => 8 * 1024 ** 3 },
    require(name) { assert.equal(name, 'electron'); return { powerMonitor: pm }; },
    process: { env: {}, getCPUUsage: () => ({ percentCPUUsage: 2 }) },
    setTimeout(fn, delay) {
      const h = { fn, due: now + delay, unref() {} };
      timers.add(h); timerMax = Math.max(timerMax, timers.size); return h;
    },
    clearTimeout(h) { timers.delete(h); },
    setWindowViewsVisible() {}, layout() {}, pushState() {},
    S: { settings: {} }, shouldSleepTab, sleepGuard, createProbeBudget: () => createProbeBudget({ now: time }),
    lastIdleProbe: new WeakMap(), probeRound: 0,
    async memorySweep() {
      inMemory++; peakMemory = Math.max(peakMemory, inMemory);
      metrics.push(now - beganAt);
      if (holdMemory) await holdMemory;
      inMemory--;
    },
  });
  const turn = () => new Promise(resolve => setImmediate(resolve));
  async function advance(ms) {
    assert.ok(beganAt + ms >= now);
    while (true) {
      const next = [...timers].sort((a, b) => a.due - b.due)[0];
      if (!next || next.due > beganAt + ms) break;
      now = next.due;
      timers.delete(next);
      next.fn();
      await turn();
    }
    now = beganAt + ms;
    await turn();
  }
  function focus() { focused = true; api.markInteraction(); }
  function blur() { focused = false; api.markWindowEvent(); }
  function onlyTimer() { assert.equal(timers.size, 1); return [...timers][0]; }
  return { api, pm, addTab, st, time, beganAt, metrics, closed, admissions, advance, focus, blur, turn, onlyTimer,
    peakTimers: () => timerMax, peakMemory: () => peakMemory, holdMemory(value) { holdMemory = value; } };
}

scheduledCheck('same 60s focus/blur cadence still sweeps and sleeps only safe old workspace views', async () => {
  const f = scheduledSweepFixture();
  for (let id = 2; id <= 7; id++) f.addTab(id, { workspaceId: 2 });
  for (const [id, props] of [[8, { audible: true }], [9, { loading: true }], [10, {}],
    [11, { safe: false }], [12, { frame: true }], [13, {}]]) f.addTab(id, props);
  f.st.split = [1, 10];
  f.st.htmlFullscreen = true;
  f.st.htmlFullscreenTab = 13;
  f.focus();
  const startTimer = f.onlyTimer();
  let afterFirstBlur;
  for (let t = 30000; t <= 600000; t += 30000) {
    await f.advance(t);
    if (t % 60000) f.blur(); else f.focus();
    assert.equal(f.api.powerState().plan.sweepIntervalMs, 60000);
    if (t === 30000) afterFirstBlur = f.onlyTimer();
  }
  assert.deepEqual(f.metrics, Array.from({ length: 10 }, (_, i) => (i + 1) * 60000));
  assert.equal(afterFirstBlur, startTimer);
  assert.deepEqual(f.closed.map(x => x.id).sort((a, b) => a - b), [2, 3, 4, 5, 6, 7]);
  assert.ok(f.closed.every(x => x.at <= 240000));
  for (const id of [1, 8, 9, 10, 11, 12, 13]) assert.ok(f.st.tabs.get(id).view);
  assert.equal(f.peakTimers(), 1);
  assert.equal(f.peakMemory(), 1);
});

scheduledCheck('changed battery/lock cadence re-arms from transition; stale callbacks do not own it', async () => {
  const f = scheduledSweepFixture();
  f.focus();
  const original = f.onlyTimer();
  await f.advance(20000);
  f.pm.emit('on-battery');
  const battery = f.onlyTimer();
  assert.notEqual(battery, original);
  assert.equal(battery.due - f.beganAt, 140000);
  original.fn();
  await f.turn();
  assert.deepEqual(f.metrics, []);
  assert.equal(f.onlyTimer(), battery);
  await f.advance(30000);
  f.pm.emit('lock-screen');
  const locked = f.onlyTimer();
  assert.notEqual(locked, battery);
  assert.equal(locked.due - f.beganAt, 210000);
  await f.advance(40000);
  f.pm.emit('unlock-screen');
  assert.equal(f.onlyTimer().due - f.beganAt, 160000);
  await f.advance(50000);
  f.pm.emit('on-ac');
  assert.equal(f.onlyTimer().due - f.beganAt, 110000);
  await f.advance(110000);
  assert.deepEqual(f.metrics, [110000]);
  assert.equal(f.peakTimers(), 1);
});

scheduledCheck('a same-cadence event during a normal sweep does not add a second in-flight sweep', async () => {
  const f = scheduledSweepFixture();
  let release;
  f.holdMemory(new Promise(resolve => { release = resolve; }));
  f.focus();
  await f.advance(60000);
  assert.deepEqual(f.metrics, [60000]);
  await f.advance(60100);
  f.blur();
  const armed = f.onlyTimer();
  assert.equal(armed.due - f.beganAt, 120100);
  await f.advance(60200);
  release(); f.holdMemory(null);
  await f.turn();
  assert.equal(f.onlyTimer(), armed);
  await f.advance(120100);
  assert.deepEqual(f.metrics, [60000, 120100]);
  assert.equal(f.peakMemory(), 1);
  assert.equal(f.peakTimers(), 1);
});

scheduledCheck('activation and same-URL navigation invalidate a pending safe-to-discard reply', async () => {
  const f = scheduledSweepFixture();
  let resumeActive, resumeNavigation;
  const activate = f.addTab(2, { probe: () => new Promise(resolve => { resumeActive = resolve; }) });
  const navigate = f.addTab(3, { probe: () => new Promise(resolve => { resumeNavigation = resolve; }) });
  f.focus();
  await f.advance(30000); f.blur();
  await f.advance(60000); f.focus();
  await f.advance(90000); f.blur();
  await f.advance(120000); f.focus();
  await f.advance(150000); f.blur();
  await f.advance(180000);
  assert.deepEqual(f.admissions.map(x => x.id), [2, 3]);
  f.st.active = 2;
  activate.lastActive = f.time();
  navigate.view.webContents.emit('did-start-navigation');
  resumeActive(true); resumeNavigation(true);
  await f.turn();
  assert.deepEqual(f.closed, []);
  assert.ok(activate.view && navigate.view);
});


scheduledCheck('without repeated events, quiet-window sweeps keep the same idle timing and protections', async () => {
  const f = scheduledSweepFixture();
  f.addTab(2, { workspaceId: 2 });
  f.addTab(3, { audible: true });
  f.focus();
  await f.advance(240000);
  assert.deepEqual(f.metrics, [60000, 120000, 240000]);
  assert.deepEqual(f.closed, [{ id: 2, at: 240000 }]);
  assert.ok(f.st.tabs.get(1).view && f.st.tabs.get(3).view);
});

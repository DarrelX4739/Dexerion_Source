'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { orderedEligibleGroups, IDLE_FLOOR_MS, clampCapMB, shouldNoticeHog } = require('../../code/src/main/memsaver.js');

const { createProbeBudget } = require('../../code/src/main/sleep-guard');

const file = path.resolve(__dirname, '../../code/src/main/browser.js');
const source = fs.readFileSync(file, 'utf8');
const start = source.indexOf('  function collectTabSnaps(');
const end = source.indexOf('  // Adaptive power scheduler', start);
const presentStart = source.indexOf('  function isPresented(');
const presentEnd = source.indexOf('  function syncActivePage(', presentStart);
assert.ok(start > 0 && end > start && presentStart > 0 && presentEnd > presentStart);

function setup({ total = 1500, count = 100, enabled = true, notice = null } = {}) {
  const calls = { snapshots: 0, pid: 0, audible: 0, slept: [], layouts: [], pushes: [] };
  const tabs = new Map(Array.from({ length: count }, (_, i) => [
    i + 1, { id: i + 1, url: 'https://example.test/' + i, lastActive: 100,
      view: { webContents: {
        isDestroyed: () => false,
        getOSProcessId() { calls.pid++; return i + 11; },
        isCurrentlyAudible() { calls.audible++; return i === 1; },
      } } },
  ]));
  const st = { id: 1, tabs, active: 1, memNotice: notice };
  const S = { settings: { memorySaver: enabled, memoryCapMB: 2048 } };
  const snap = { workingSetMB: total, pidMB: new Map([[11, 800], [12, 500], [13, 400]]) };
  const sweep = vm.runInNewContext(source.slice(presentStart, presentEnd) + source.slice(start, end) + '\nmemorySweep;', {
    windows: new Map([[1, st]]), S, orderedEligibleGroups, IDLE_FLOOR_MS, clampCapMB, shouldNoticeHog,
    lastPressureProbe:new WeakMap(), probeRound:0, createProbeBudget,
    Date: { now: () => 70000 },
    memSnapshot() { calls.snapshots++; return snap; },
    focusedState: () => st,
    sleepTabNow: async (_, tab) => { calls.slept.push(tab.id); tab.view = null; tab.sleeping = true; return true; },
    layout: (id) => calls.layouts.push(id),
    pushState: (id) => calls.pushes.push(id),
  });
  return { run: async (...args) => JSON.parse(JSON.stringify(await sweep(...args))), calls, st, snap };
}

test('at or below memory cap uses no per-tab native metrics and clears stale notice', async () => {
  const f = setup({ notice: { tabId: 1 } });
  assert.deepEqual(await f.run(), { totalMB: 1500, capMB: 2048, slept: 0, projectedMB: 1500 });
  assert.deepEqual(await f.run(2048), { totalMB: 2048, capMB: 2048, slept: 0, projectedMB: 2048 });
  assert.deepEqual(f.calls, { snapshots: 2, pid: 0, audible: 0, slept: [], layouts: [], pushes: [1] });
  assert.equal(f.st.memNotice, null);
});

test('forced over-cap sample still sleeps an eligible background tab, not active or audible tabs', async () => {
  const f = setup({ count: 3, notice: { tabId: 1 } });
  assert.deepEqual(await f.run(2300), { totalMB: 2300, capMB: 2048, slept: 1, projectedMB: 1900 });
  assert.deepEqual(f.calls, { snapshots: 1, pid: 5, audible: 3, slept: [3], layouts: [1], pushes: [1, 1] });
  assert.equal(f.st.memNotice, null);
});

test('when exhaustion leaves a large active tab, the original memory warning is still published', async () => {
  const f = setup({ total: 2600, count: 2 });
  assert.deepEqual(await f.run(), { totalMB: 2600, capMB: 2048, slept: 0, projectedMB: 2600 });
  assert.deepEqual(JSON.parse(JSON.stringify(f.st.memNotice)),
    { tabId: 1, mb: 800, total: 2600, capMB: 2048, at: 70000 });
  assert.deepEqual(f.calls, { snapshots: 1, pid: 3, audible: 2, slept: [], layouts: [], pushes: [1] });
});

test('disabled saver still clears notices without any metrics', async () => {
  const f = setup({ total: 2600, count: 2, enabled: false, notice: { tabId: 1 } });
  assert.deepEqual(await f.run(), { skipped: 'off' });
  assert.equal(f.st.memNotice, null);
  assert.deepEqual(f.calls, { snapshots: 0, pid: 0, audible: 0, slept: [], layouts: [], pushes: [1] });
});


test('turning Memory Saver off vetoes a pending pressure discard without blocking ordinary idle sleep', async () => {
  const decisionStart = source.indexOf('  function sleepDecision(');
  const decisionEnd = source.indexOf('  async function sleepSweep(', decisionStart);
  assert.ok(decisionStart >= 0 && decisionEnd > decisionStart);
  const { shouldSleepTab } = require('../../code/src/main/pomodoro');
  const { createSleepGuard } = require('../../code/src/main/sleep-guard');
  const guard = createSleepGuard();
  const settings = { memorySaver: true };
  const events = [];
  const makeCandidate = (winId, accountId) => {
    let answer;
    const wc = {
      mainFrame: { framesInSubtree: [{}] },
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      isCurrentlyAudible: () => false,
      executeJavaScriptInIsolatedWorld(world) {
        assert.equal(world, 999);
        events.push(['probe', accountId]);
        return new Promise(resolve => { answer = resolve; });
      },
      close() { events.push(['close', accountId]); },
    };
    const view = { webContents: wc };
    const tab = { id: winId * 10, lastActive: 1, url: 'https://fixture.invalid/', view, sleeping: false };
    const st = {
      id: winId, accountId, active: winId * 10 + 1, tabs: new Map([[tab.id, tab]]),
      win: { contentView: { removeChildView(owned) {
        assert.equal(owned, view);
        events.push(['detach', accountId]);
      } } },
    };
    return { st, tab, view, reply: () => answer?.(true) };
  };
  const pressure = makeCandidate(1, 'personal');
  const ordinary = makeCandidate(2, 'work');
  const sleep = vm.runInNewContext(source.slice(presentStart, presentEnd) +
    source.slice(decisionStart, decisionEnd) + '\nsleepTabNow;', {
    windows: new Map([[1, pressure.st], [2, ordinary.st]]), S: { settings },
    sleepGuard: guard, shouldSleepTab, Date: { now: () => 100000 },
  });

  const underPressure = sleep(pressure.st, pressure.tab, 60000, true);
  try {
    assert.deepEqual(events, [['probe', 'personal']]);
    settings.memorySaver = false;
  } finally {
    pressure.reply();
    await underPressure;
  }
  assert.equal(await underPressure, false);
  assert.equal(pressure.tab.view, pressure.view);
  assert.equal(pressure.tab.sleeping, false);
  assert.deepEqual(events, [['probe', 'personal']]);

  // The switch is browser-wide; the other account is not separately enabled.
  // The ordinary idle path is independent of the over-cap policy.
  const idle = sleep(ordinary.st, ordinary.tab, 60000);
  try { assert.deepEqual(events, [['probe', 'personal'], ['probe', 'work']]); }
  finally {
    ordinary.reply();
    await idle;
  }
  assert.equal(await idle, true);
  assert.equal(ordinary.tab.view, null);
  assert.equal(ordinary.tab.sleeping, true);
  assert.equal(pressure.tab.view, pressure.view);
  assert.deepEqual(events, [['probe', 'personal'], ['probe', 'work'], ['close', 'work'], ['detach', 'work']]);
});

test('split-view secondary tab remains protected from the memory sweep', async () => {
  const f = setup({ total: 2600, count: 3 });
  f.st.split = [1, 3];
  assert.equal((await f.run()).slept, 0);
  assert.deepEqual(f.calls.slept, []);
});

test('a successfully discarded tab cannot credit RAM still shared with the active view', async () => {
  const f = setup({ total: 2600, count: 3 });
  f.st.tabs.get(3).view.webContents.getOSProcessId = () => 11;
  const result = await f.run();
  assert.equal(result.slept, 1);
  assert.equal(result.projectedMB, 2600);
  assert.equal(f.st.memNotice.tabId, 1);
});

function setupReport({ metrics, cap, saverOn } = {}) {
  const calls = { guard: 0, sample: 0, workingSet: 0, detail: 0, destroyed: 0, pid: 0 };
  const detail = value => { calls.detail++; return value; };
  const metric = (id, processType, processName, privateBytes, load) => ({
    get pid() { return detail(id); },
    get type() { return detail(processType); },
    get name() { return detail(processName); },
    get cpu() { return detail({ percentCPUUsage: load }); },
    memory: {
      get workingSetSize() { calls.workingSet++; return 511; },
      get privateBytes() { return detail(privateBytes); },
    },
  });
  const tab = destroyed => ({ view: { webContents: {
    isDestroyed() { calls.destroyed++; return destroyed; },
    getOSProcessId() { calls.pid++; return 11; },
  } } });
  const windows = new Map([
    [1, { id: 1, tabs: new Map([[101, tab(false)], [102, { sleeping: true }], [103, null]]) }],
    [2, { id: 2, tabs: new Map([[201, tab(true)], [202, { sleeping: true }]]) }],
  ]);
  const reportStart = source.indexOf('  function memSnapshot()');
  const handlerStart = source.indexOf("  ipcMain.handle('dex:memory',");
  const handlerEnd = source.indexOf('  // Adaptive GPU / power diagnostics', handlerStart);
  assert.ok(reportStart >= 0 && start > reportStart && handlerStart >= 0 && handlerEnd > handlerStart);
  let handler;
  vm.runInNewContext(source.slice(reportStart, start) + '\n' + source.slice(handlerStart, handlerEnd), {
    windows, S: { settings: { memoryCapMB: cap, memorySaver: saverOn } }, clampCapMB,
    ipcMain: { handle(channel, run) { assert.equal(channel, 'dex:memory'); handler = run; } },
    needChrome(event) { calls.guard++; if (!event.owned) throw Error('denied'); },
    require(name) {
      assert.equal(name, 'electron');
      return { app: { getAppMetrics() {
        calls.sample++;
        return metrics ? metrics() : [metric(11, 'Browser', 'Main', 777, 0), metric(13, 'GPU', 'GPU helper', 1000, 2.6)];
      } } };
    },
  });
  assert.equal(typeof handler, 'function');
  return { calls, handler, read: (...args) => JSON.parse(JSON.stringify(handler({ owned: true }, ...args))) };
}

test('explicit memory summary returns the same Settings numbers without report or view detail reads', () => {
  const full = setupReport({ cap: 2048 });
  const fullReport = full.read(); // Existing diagnostics call with no mode.
  assert.deepEqual(fullReport, {
    workingSetMB: 1, privateMB: 2, processes: 2, byType: { Browser: 1, GPU: 1 },
    procs: [{ pid: 11, type: 'Browser', name: 'Main', mb: 0, cpu: 0 },
      { pid: 13, type: 'GPU', name: 'GPU helper', mb: 0, cpu: 3 }],
    tabs: [{ winId: 1, tabId: 101, pid: 11, mb: 0, sleeping: false },
      { winId: 1, tabId: 102, pid: 0, mb: 0, sleeping: true },
      { winId: 2, tabId: 201, pid: 0, mb: 0, sleeping: false },
      { winId: 2, tabId: 202, pid: 0, mb: 0, sleeping: true }],
    asleep: 2, capMB: 2048, saverOn: true,
  });
  const summary = setupReport({ cap: 2048 });
  const { workingSetMB, processes, asleep, capMB, saverOn } = fullReport;
  // Two individual 511 KiB metrics round to 0 MB, but their total rounds to 1 MB.
  assert.deepEqual(summary.read('summary'), { workingSetMB, processes, asleep, capMB, saverOn });
  assert.deepEqual(summary.calls, { guard: 1, sample: 1, workingSet: 2, detail: 0, destroyed: 0, pid: 0 });
  assert.deepEqual(full.calls, { guard: 1, sample: 1, workingSet: 2, detail: 12, destroyed: 2, pid: 1 });
});

test('memory modes keep the same sender guard and unknown callers receive the full report', () => {
  const f = setupReport();
  for (const mode of [undefined, 'summary', { mode: 'summary' }]) {
    assert.throws(() => f.handler({ owned: false }, mode), /denied/);
  }
  assert.deepEqual(f.calls, { guard: 3, sample: 0, workingSet: 0, detail: 0, destroyed: 0, pid: 0 });
  const full = f.read();
  for (const mode of [null, 'full', { mode: 'summary' }]) assert.deepEqual(f.read(mode), full);
  assert.equal(full.capMB, 1536);
  assert.equal(full.saverOn, true);
});

test('summary preserves empty or partial metrics and the actual budget and asleep state', () => {
  const prefix = { pid: 11, type: 'Browser', memory: { workingSetSize: 1536 } };
  const outsidePrefix = { pid: 13, type: 'GPU', memory: { workingSetSize: 8192 } };
  for (const [label, metrics, workingSetMB, processes] of [
    ['empty sample', () => [], 0, 0],
    ['sampling error', () => { throw Error('owned sample failure'); }, 0, 0],
    ['missing row', () => [prefix, null, outsidePrefix], 2, 1],
    ['partial iterated sample', function* () { yield prefix; throw Error('owned partial sample'); }, 2, 1],
  ]) {
    const input = { metrics, cap: 9000, saverOn: false };
    const { asleep, capMB, saverOn, ...full } = setupReport(input).read();
    assert.deepEqual({ workingSetMB: full.workingSetMB, processes: full.processes, asleep, capMB, saverOn },
      { workingSetMB, processes, asleep: 2, capMB: 4096, saverOn: false }, label);
    assert.deepEqual(setupReport(input).read('summary'), { workingSetMB, processes, asleep, capMB, saverOn }, label);
  }
});

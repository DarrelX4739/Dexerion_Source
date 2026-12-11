'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchDexerion } = require('./app');

const expectedFields = ['asleep', 'capMB', 'processes', 'saverOn', 'workingSetMB'];
const fullFields = [...expectedFields, 'privateMB', 'byType', 'procs', 'tabs'].sort();

function observeOwnedMemory({ BrowserWindow, ipcMain }, { shell, page }) {
  const channel = 'dex:memory', handlers = ipcMain._invokeHandlers;
  const original = handlers?.get(channel);
  const owner = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === shell);
  if (!owner || typeof original !== 'function') throw new Error('No owned Settings memory fixture');
  const views = owner.contentView.children.filter(view => view.getVisible() && view.webContents &&
    !view.webContents.isDestroyed() && view.webContents.getURL() === page);
  if (views.length !== 1) throw new Error('Expected exactly one visible Settings child');
  const view = views[0], wc = view.webContents;
  const { frameToken: token, processId } = wc.mainFrame;
  const sameDocument = () => !owner.isDestroyed() && !wc.isDestroyed() && wc.getURL() === page &&
    wc.mainFrame.frameToken === token && wc.mainFrame.processId === processId;
  const state = () => {
    if (!sameDocument()) throw new Error('Owned Settings document changed');
    const attached = owner.contentView.children.includes(view);
    const visible = view.getVisible(), minimized = owner.isMinimized();
    return { attached, visible, minimized, presented: owner.isVisible() && !minimized && attached && visible };
  };
  const samples = [];
  function wrapped(event, ...args) {
    const owned = event.sender === wc && sameDocument() && event.senderFrame === wc.mainFrame;
    const sample = owned ? { time: performance.now(), args, presented: state().presented } : null;
    // Capture an attempted sample even if the real handler rejects. The
    // fixture must not grant a detached page any access it did not have.
    if (sample) samples.push(sample);
    const result = Reflect.apply(original, this, [event, ...args]);
    if (sample) {
      const values = {};
      for (const field of ['asleep', 'capMB', 'processes', 'saverOn', 'workingSetMB']) values[field] = result[field];
      Object.assign(sample, { keys: Object.keys(result).sort(), values });
    }
    return result;
  }
  handlers.set(channel, wrapped);
  return {
    samples: () => samples,
    state,
    read(source) { if (!state().presented) throw new Error('Settings view is not presented'); return wc.executeJavaScript(source); },
    async memorySaverName() {
      if (!state().presented) throw new Error('Settings view is not presented');
      const attachHere = !wc.debugger.isAttached();
      if (attachHere) wc.debugger.attach('1.3');
      try {
        const { nodes } = await wc.debugger.sendCommand('Accessibility.getFullAXTree');
        return nodes.filter(n => !n.ignored && n.role?.value === 'checkbox' && n.name?.value === 'Memory Saver').map(n=>n.name.value);
      } finally {
        if (attachHere && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
      }
    },
    restore() {
      if (handlers.get(channel) !== wrapped) throw new Error('Settings observer no longer owns its hook');
      handlers.set(channel, original);
    },
  };
}

test('visible Settings polls the compact report while full diagnostics remain available', async ({}, info) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-settings-memory-'));
  const page = 'dexerion://settings#performance';
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
    onboardingDecision: 'finished', restoreSession: false, welcomeDaily: false, memorySaver: false,
  }));
  let run, observer, owner;
  try {
    run = await launchDexerion({ profile, attempts: 2 });
    const invoke = (channel, ...args) => run.win.evaluate(([c, a]) => window.dexerion.invoke(c, ...a), [channel, args]);
    const settingsTab = await invoke('dex:new-tab', page, false);
    expect(typeof settingsTab).toBe('string');
    owner = await run.app.browserWindow(run.win);
    await expect.poll(() => run.app.evaluate(({ BrowserWindow }, { shell, page }) => {
      const owner = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === shell);
      return owner?.isVisible() && owner.contentView.children.some(view => view.getVisible() &&
        view.webContents && !view.webContents.isDestroyed() && view.webContents.getURL() === page);
    }, { shell: run.win.url(), page })).toBe(true);
    observer = await run.app.evaluateHandle(observeOwnedMemory, { shell: run.win.url(), page });
    const collect = () => observer.evaluate(observation => observation.samples());
    const layout = () => observer.evaluate(observation => observation.state());
    await expect.poll(async()=> (await collect()).length, { timeout: 40000 }).toBeGreaterThanOrEqual(2);
    const samples = (await collect()).slice(0,2);
    for (const { args, keys, values } of samples) {
      expect(args).toEqual(['summary']);
      expect(keys).toEqual(expectedFields);
      expect(values.saverOn).toBe(false);
      expect(values.processes).toBeGreaterThan(0);
      expect(values.workingSetMB).toBeGreaterThan(0);
    }
    const intervalMs = samples[1].time - samples[0].time;
    // Local VM tests pin the exact interval. The hosted native witness tolerates
    // scheduler jitter, but would catch a doubled or halved polling interval.
    expect(intervalMs).toBeGreaterThan(8000);
    expect(intervalMs).toBeLessThan(18000);
    const { workingSetMB: mb, processes } = samples[1].values;
    const formatMB = value => value >= 1536 ? (value / 1024).toFixed(1) + ' GB' : value + ' MB';
    await expect.poll(() => observer.evaluate(o => o.read(`[
      document.getElementById('memstat').textContent,
      document.getElementById('memline').textContent,
      Boolean(document.getElementById('memline').getClientRects().length)
    ]`))).toEqual([
      'Using ~' + mb + ' MB across ' + processes + ' processes',
      'Using ' + formatMB(mb) + ' — Memory Saver is off',
      true,
    ]);
    // Check the same owned document and actual native view lifetime. Merely
    // filtering samples by visibility would give old background polling a pass.
    const waitState = expected => expect.poll(layout).toMatchObject(expected);
    const waitForSilence = async () => {
      const startCount = (await collect()).length;
      const start = performance.now();
      await new Promise(resolve => setTimeout(resolve, 13000)); // exceeds one complete 10-second period
      const quietMs = Math.round(performance.now() - start);
      const after = await collect();
      expect(after.slice(startCount)).toEqual([]);
      expect(after.filter(sample => !sample.presented)).toEqual([]);
      return { count: after.length, quietMs };
    };
    const waitForResume = async ({ count }) => {
      await waitState({ presented:true, minimized:false });
      await expect.poll(async () => (await collect()).length, {timeout:18000}).toBeGreaterThan(count);
      const resumed = (await collect())[count];
      expect(resumed).toMatchObject({ args:['summary'], presented:true, keys:expectedFields });
      return (await collect()).length;
    };
    await invoke('dex:new-tab', 'dexerion://newtab', false);
    await waitState({attached:false,visible:false,minimized:false,presented:false});
    const detached = await waitForSilence();
    await invoke('dex:activate-tab', settingsTab);
    const resumed = await waitForResume(detached);

    await owner.evaluate(window => window.minimize());
    await waitState({minimized:true,presented:false});
    const minimized = await waitForSilence();
    await owner.evaluate(window => window.restore());
    const restored = await waitForResume(minimized);
    expect(await observer.evaluate(o=>o.memorySaverName())).toEqual(['Memory Saver']);

    await observer.evaluate(observation => observation.restore());
    await observer.dispose();
    observer = null;
    const diagnostic = await invoke('dex:memory');
    expect(Object.keys(diagnostic).sort()).toEqual(fullFields);
    expect(diagnostic.procs.length).toBe(diagnostic.processes);
    expect(diagnostic.tabs.length).toBeGreaterThan(0);
    expect(Object.keys(diagnostic.tabs[0]).sort()).toEqual(['mb', 'pid', 'sleeping', 'tabId', 'winId']);
    await info.attach('settings-memory-cadence', {
      body: Buffer.from(JSON.stringify({ requestKeys: expectedFields, intervalMs, samples: samples.length,
        detached, resumed, minimized, restored, accessibleName:'Memory Saver' })),
      contentType: 'application/json',
    });
  } finally {
    try {
      if (observer) await observer.evaluate(observation => observation.restore());
    } finally {
      if (owner) {
        await owner.evaluate(w=>{if (!w.isDestroyed() && w.isMinimized()) w.restore();}).catch(()=>{});
        await owner.dispose().catch(()=>{});
      }
      try { if (run) await run.app.close(); }
      finally { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    }
  }
});

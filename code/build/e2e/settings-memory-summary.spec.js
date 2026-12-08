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
  const view = views[0], wc = view.webContents, token = wc.mainFrame.frameToken;
  const live = () => !owner.isDestroyed() && owner.isVisible() && !wc.isDestroyed() &&
    owner.contentView.children.includes(view) && view.getVisible() &&
    wc.getURL() === page && wc.mainFrame.frameToken === token;
  const samples = [];
  function wrapped(event, ...args) {
    const result = Reflect.apply(original, this, [event, ...args]);
    if (samples.length < 2 && live() && event.sender === wc && event.senderFrame === wc.mainFrame) {
      const values = {};
      for (const field of ['asleep', 'capMB', 'processes', 'saverOn', 'workingSetMB']) values[field] = result[field];
      samples.push({ time: performance.now(), args, keys: Object.keys(result).sort(), values });
    }
    return result;
  }
  handlers.set(channel, wrapped);
  return {
    samples: () => samples,
    read(source) { if (!live()) throw new Error('Settings fixture changed'); return wc.executeJavaScript(source); },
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
  let run, observer;
  try {
    run = await launchDexerion({ profile, attempts: 2 });
    const invoke = (channel, ...args) => run.win.evaluate(([c, a]) => window.dexerion.invoke(c, ...a), [channel, args]);
    await invoke('dex:new-tab', page, false);
    await expect.poll(() => run.app.evaluate(({ BrowserWindow }, { shell, page }) => {
      const owner = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === shell);
      return owner?.isVisible() && owner.contentView.children.some(view => view.getVisible() &&
        view.webContents && !view.webContents.isDestroyed() && view.webContents.getURL() === page);
    }, { shell: run.win.url(), page })).toBe(true);
    observer = await run.app.evaluateHandle(observeOwnedMemory, { shell: run.win.url(), page });
    await expect.poll(() => observer.evaluate(observation => observation.samples().length), { timeout: 40000 }).toBe(2);
    const samples = await observer.evaluate(observation => observation.samples());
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
    await observer.evaluate(observation => observation.restore());
    await observer.dispose();
    observer = null;
    const diagnostic = await invoke('dex:memory');
    expect(Object.keys(diagnostic).sort()).toEqual(fullFields);
    expect(diagnostic.procs.length).toBe(diagnostic.processes);
    expect(diagnostic.tabs.length).toBeGreaterThan(0);
    expect(Object.keys(diagnostic.tabs[0]).sort()).toEqual(['mb', 'pid', 'sleeping', 'tabId', 'winId']);
    await info.attach('settings-memory-cadence', {
      body: Buffer.from(JSON.stringify({ requestKeys: expectedFields, intervalMs, samples: samples.length })),
      contentType: 'application/json',
    });
  } finally {
    try {
      if (observer) await observer.evaluate(observation => observation.restore());
    } finally {
      try { if (run) await run.app.close(); }
      finally { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    }
  }
});

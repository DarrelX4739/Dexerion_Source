'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchDexerion } = require('./app');

test('native resize avoids redundant bounds writes and preserves active-tab frames', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-tab-bounds-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
    onboardingDecision: 'finished', restoreSession: false, welcomeDaily: false,
  }));
  let run;
  try {
    run = await launchDexerion({ profile, attempts: 1 });
    const invoke = (channel, ...args) => run.win.evaluate(([ch, av]) => window.dexerion.invoke(ch, ...av), [channel, args]);
    await expect.poll(async () => {
      const s = await invoke('dex:get-state');
      return s.tabs.length === 1 && s.tabs[0].url === 'dexerion://newtab' && !s.tabs[0].loading;
    }).toBe(true);
    const first = (await invoke('dex:get-state')).active;
    const second = await invoke('dex:new-tab', 'dexerion://newtab', true);
    expect(first).toBeTruthy();
    expect(second).not.toBe(first);
    await expect.poll(async () => (await invoke('dex:get-state')).tabs.find(t => t.id === second)?.loading).toBe(false);
    await run.app.evaluate(({ BrowserWindow }) => {
      const owner = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/shell.html'));
      owner.setContentSize(1000, 650);
    });
    await expect.poll(() => run.win.evaluate(() => innerWidth)).toBe(1000);

    const observe = () => run.app.evaluate(({ BrowserWindow }) => {
      const owner = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/shell.html'));
      const view = owner?.contentView.children.find(v => v.webContents?.getURL() === 'dexerion://newtab' && v.getVisible());
      return view ? { bounds: view.getBounds(), window: owner.getContentBounds(), document: view.webContents.id } : null;
    });
    await expect.poll(async () => {
      const state = await observe();
      return Boolean(state && state.window.width === 1000 && state.bounds.x + state.bounds.width === 1000);
    }).toBe(true);
    const watch = await run.app.evaluate(async ({ BrowserWindow }) => {
      const owner = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/shell.html'));
      const view = owner.contentView.children.find(v => v.webContents?.getURL() === 'dexerion://newtab' && v.getVisible());
      if (!view) return null;
      const initial = view.getBounds();
      const native = view.setBounds;
      const original = Object.getOwnPropertyDescriptor(view, 'setBounds');
      let calls = 0;
      view.setBounds = function (...args) { calls++; return native.apply(this, args); };
      try {
        for (let i = 0; i < 12; i++) {
          owner.emit('resize'); // run the real native-window listener without changing its bounds
          await new Promise(resolve => setImmediate(resolve));
        }
        const unchanged = { calls, frame: view.getBounds() };
        const old = owner.getContentBounds();
        owner.setContentSize(old.width - 32, old.height);
        const until = Date.now() + 4000;
        while (Date.now() < until && view.getBounds().width !== initial.width - 32) {
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        return { initial, unchanged, calls, final: view.getBounds() };
      } finally {
        if (original) Object.defineProperty(view, 'setBounds', original);
        else delete view.setBounds;
      }
    });
    expect(watch).not.toBeNull();
    expect(watch.unchanged).toEqual({ calls: 0, frame: watch.initial });
    expect(watch.calls).toBeGreaterThan(0); // proves instrumentation actually sees native writes
    expect(watch.final).toEqual({ ...watch.initial, width: watch.initial.width - 32 });
    const before = await observe();
    expect(before.bounds.x + before.bounds.width).toEqual(before.window.width);
    await invoke('dex:activate-tab', second);
    await expect.poll(async () => (await observe())?.document).not.toBe(before.document);
    await expect.poll(async () => (await observe())?.bounds).toEqual(before.bounds);
    await invoke('dex:activate-tab', first);
    await expect.poll(async () => (await observe())?.document).toBe(before.document);
    await expect.poll(async () => (await observe())?.bounds).toEqual(before.bounds);
  } finally {
    try { await run?.app.close(); }
    finally { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  }
});

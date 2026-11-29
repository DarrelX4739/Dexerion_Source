'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion, closeFixtureApp } = require('./app');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

test('native pin actions preserve absolute selection, group boundaries and restart state', async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'dex-s1mock-pins-'));
  let run;
  try {
    const urls = ['about:blank#first', 'about:blank#pin', 'about:blank#active', 'about:blank#last'];
    const disk = path.join(profile, 'tabs.json');
    await fs.writeFile(disk, JSON.stringify({ windows: [{
      accountId: 'default', activeIndex: 2, groups: [{ id: 'g', name: 'Reading', color: 'blue' }],
      tabs: urls.map((url, i) => ({ url, title: 'Fixture ' + i, ...(i === 1 ? { pinned: true } : {}),
        ...(i > 1 ? { groupId: 'g' } : {}) })),
    }] }));
    await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ restoreSession: true, welcomeDaily: false }));
    const launch = () => launchDexerion({ profile, attempts: 1, chromiumSandbox: true, matchShell: true });
    const call = (name, ...args) => run.win.evaluate(([name, args]) => window.dexerion.invoke(name, ...args), [name, args]);
    const state = () => call('dex:get-state');
    async function activeURL() { const s = await state(); return s.tabs.find(t => t.id === s.active)?.url; }
    const getTab = async index => (await state()).tabs.find(x => x.url === urls[index]);
    const expectOrder = async indices => expect.poll(async () => (await state()).tabs.map(t => t.url)).toEqual(indices.map(i => urls[i]));
    async function menuChoice(tab, command) {
      // Intercept only the operating system popup and exercise the real
      // Electron menu callback from the renderer's keyboard entry point.
      await run.app.evaluate(({ Menu }, command) => {
        globalThis.pinnedFixtureMenu = false;
        const original = Menu.prototype.popup;
        Menu.prototype.popup = function () {
          Menu.prototype.popup = original;
          const item = this.items.find(i => i.label === command && i.enabled);
          if (item) { item.click(); globalThis.pinnedFixtureMenu = true; }
        };
      }, command);
      await run.win.locator('button.t[data-tab-id="' + tab.id + '"]').press('Shift+F10');
      await expect.poll(() => run.app.evaluate(() => globalThis.pinnedFixtureMenu)).toBe(true);
    }
    run = await launch();
    await run.win.locator('#newtab-btn').focus();
    await expect(run.win.locator('#tabstrip')).toHaveClass(/rail-open/);
    await expect.poll(activeURL).toBe(urls[2]);
    await expectOrder([1, 0, 2, 3]);
    const firstPinned = await getTab(1);
    await expect(run.win.locator('button.t[data-tab-id="' + firstPinned.id + '"]')).toHaveAccessibleName(/\(pinned\)$/);
    const selected = await getTab(2);
    await menuChoice(selected, 'Pin tab');
    await expectOrder([1, 2, 0, 3]);
    expect((await getTab(2)).groupId).toBeNull();
    expect((await getTab(3)).groupId).toBe('g');
    expect(await call('dex:tab-group', selected.id, (await getTab(3)).id)).toBe(false);
    await call('dex:tab-drop', (await getTab(0)).id, firstPinned.id, 'before');
    await expectOrder([1, 2, 0, 3]);
    await menuChoice(selected, 'Close other tabs');
    await expectOrder([1, 2]);
    expect(await activeURL()).toBe(urls[2]);

    await closeFixtureApp(run.app, 'Pin restart');
    run = undefined;
    const saved = JSON.parse(await fs.readFile(disk, 'utf8')).windows[0];
    expect(saved.tabs.map(t => [t.url, t.pinned])).toEqual([[urls[1], true], [urls[2], true]]);
    run = await launch();
    await run.win.locator('#newtab-btn').focus();
    await expect(run.win.locator('#tabstrip')).toHaveClass(/rail-open/);
    await expectOrder([1, 2]);
    await expect.poll(activeURL).toBe(urls[2]);
    await menuChoice(await getTab(1), 'Unpin tab');
    await expectOrder([2, 1]);
    expect((await getTab(1)).pinned).toBe(false);

    const id = (await getTab(2)).id;
    await call('dex:new-tab', 'dexerion://history', false);
    await expect.poll(() => run.app.evaluate(({ webContents }, tabId) =>
      webContents.getAllWebContents().find(w => w.getURL() === 'dexerion://history')
        ?.executeJavaScript(`window.dexerion.invoke('dex:tab-menu', ${JSON.stringify(tabId)})
          .then(() => 'unexpected', error => error.message.includes('denied') ? 'denied' : 'other failure')`), id)).toBe('denied');
  } finally {
    try { if (run) await closeFixtureApp(run.app, 'Pin fixture cleanup'); }
    finally { await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); }
  }
});

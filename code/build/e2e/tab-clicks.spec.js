'use strict';

const fs = require('node:fs/promises');
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');

test('single and double clicks select existing tabs without opening another tab', async () => {
  const run = await launchDexerion();
  const invoke = (name, ...args) => run.win.evaluate(([op, values]) => window.dexerion.invoke(op, ...values), [name, args]);
  const state = () => invoke('dex:get-state');
  const idSet = async () => (await state()).tabs.map(tab => tab.id).sort();
  const select = id => run.win.locator(`#tabs > .tab[data-tab-id="${id}"] .tab-select`);
  const expectActive = id => expect.poll(async () => (await state()).active).toBe(id);
  try {
    await expect.poll(async () => Boolean((await state()).active)).toBe(true);
    const first = (await state()).active;
    const second = await invoke('dex:new-tab', 'dexerion://newtab', false);
    const before = await idSet();
    expect(before).toContain(second);
    expect(second).not.toBe(first);
    for (const railMode of ['expanded', 'compact']) {
      await run.win.evaluate(mode => window.DexSidebarRailSettings.apply({railMode:mode}), railMode);
      await invoke('dex:activate-tab', second);
      await expectActive(second);
      await select(first).click();
      await expectActive(first);
      expect(await idSet()).toEqual(before);
      await select(second).dblclick();
      await expectActive(second);
      expect(await idSet()).toEqual(before);
      await select(second).dblclick();
      expect(await idSet()).toEqual(before);
    }
    await run.win.locator('#newtab-btn').click();
    await expect.poll(async () => (await idSet()).length).toBe(before.length + 1);
  } finally {
    try { await run.app.close(); }
    finally { await fs.rm(run.profile, {recursive:true, force:true, maxRetries:5, retryDelay:200}); }
  }
});

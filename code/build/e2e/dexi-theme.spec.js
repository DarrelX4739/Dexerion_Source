'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launchDexerion } = require('./app');

test('Dexi composer changes saved appearance and live chrome in both directions without a provider', async () => {
  const { app, win, profile } = await launchDexerion({ chromiumSandbox:true, attempts:1 });
  const invoke = (name,...args) => win.evaluate(([key,p]) => window.dexerion.invoke(key,...p),[name,args]);
  try {
    expect((await invoke('dex:ai-status')).hasKey).toBe(false);
    await invoke('dex:settings-save',{theme:'dark'});
    await invoke('dex:new-tab','dexerion://settings',false);
    const inSettings = mode => app.evaluate(async ({webContents},mode) => {
      const page=webContents.getAllWebContents().find(w=>w.getURL()==='dexerion://settings');
      if (!page) return false;
      return page.executeJavaScript(`document.querySelector('[data-theme-opt="${mode}"]')?.matches('[aria-pressed=true],.sel')`);
    },mode);
    await expect.poll(()=>inSettings('dark')).toBe(true);
    await invoke('dex:ai-open');
    const input=win.locator('#ai-input');
    const start=await win.evaluate(()=>performance.timeOrigin);
    for (const mode of ['light','dark']) {
      await input.fill(mode==='light'?'can you change my browser settings to light mode':'switch to dark mode');
      await input.press('Enter');
      await expect(win.locator('#ai-messages')).toContainText('Switched all Dexerion windows to '+mode+' mode.');
      await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
      await expect.poll(()=>inSettings(mode)).toBe(true);
      for (const id of ['#tabstrip','#toolbar','#omnibox','#ai-sidebar','#ai-input']) {
        await expect(win.locator(id)).toBeVisible();
        await expect(win.locator(id)).toHaveCSS('color-scheme',mode);
      }
      expect((await invoke('dex:settings')).theme).toBe(mode);
      expect(JSON.parse(await fs.readFile(path.join(profile,'settings.json'),'utf8')).theme).toBe(mode);
    }
    expect(await win.evaluate(()=>performance.timeOrigin)).toBe(start);
  } finally {
    try { await app.close(); }
    finally { await fs.rm(profile,{recursive:true,force:true,maxRetries:5}); }
  }
});

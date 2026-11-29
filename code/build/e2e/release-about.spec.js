'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const { launchDexerion } = require('./app');

test('installed release label agrees in the browser menu and About', async () => {
  const { app, win, profile } = await launchDexerion({ chromiumSandbox:true, attempts:1 });
  try {
    const engine = await app.evaluate(({app}) => ({version:app.getVersion(), chromium:process.versions.chrome}));
    expect(engine.version).toMatch(/^1\.0\.(0|[1-9]\d*)$/);
    const label = 'Dexerion S' + engine.version;
    await win.waitForURL(u => u.protocol === 'file:' && u.pathname.endsWith('/shell.html'));
    await win.locator('#menu-btn').click();
    await expect.poll(() => app.evaluate(({webContents}) => {
      const menu = webContents.getAllWebContents().find(w => w.getURL().includes('/options-menu.html'));
      return menu && menu.executeJavaScript("document.getElementById('menu-release')?.textContent");
    })).toBe(label);
    await app.evaluate(async ({webContents}) => {
      const menu = webContents.getAllWebContents().find(w => w.getURL().includes('/options-menu.html'));
      await menu?.executeJavaScript("window.dexOptions.choose('about')");
    });
    await expect.poll(async () => app.evaluate(({webContents}) => {
      const page = webContents.getAllWebContents().find(w => w.getURL().startsWith('dexerion://settings'));
      return page && page.executeJavaScript(`[
        !document.getElementById('about').hidden,
        document.getElementById('about-release').textContent,
        document.getElementById('about-version').textContent
      ]`);
    })).toEqual([true,label,'Version '+engine.version+' · Chromium '+engine.chromium]);
  } finally {
    try { await app.close(); } finally { await fs.rm(profile,{recursive:true,force:true,maxRetries:5}); }
  }
});

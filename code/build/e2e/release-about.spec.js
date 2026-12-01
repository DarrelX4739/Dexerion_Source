'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const { launchDexerion } = require('./app');
const { clickOption } = require('./options-menu-fixture');

test('installed release label agrees in the browser menu and About', async () => {
  const { app, win, profile } = await launchDexerion({ chromiumSandbox:true, attempts:1 });
  try {
    const engine = await app.evaluate(({app}) => ({version:app.getVersion(), chromium:process.versions.chrome}));
    expect(engine.version).toMatch(/^1\.0\.(0|[1-9]\d*)$/);
    const label = 'Dexerion S' + engine.version;
    await win.waitForURL(u => u.protocol === 'file:' && u.pathname.endsWith('/shell.html'));
    await test.step('read the release label from the real options view', async () => {
      await win.locator('#menu-btn').click();
      await expect.poll(() => app.evaluate(({BrowserWindow}) => {
        const menu = BrowserWindow.getAllWindows().flatMap(w => w.contentView.children)
          .find(view => view.getVisible() && view.webContents?.getURL().includes('/options-menu.html'))?.webContents;
        return menu && !menu.isLoadingMainFrame()
          ? menu.mainFrame.executeJavaScript("document.getElementById('menu-release')?.textContent") : null;
      })).toBe(label);
    }, { timeout: 25000 });
    await test.step('choose About and read the real Settings page', async () => {
      // Choosing About retires the options view. Send a native click rather
      // than await renderer JavaScript on the world that just closed itself.
      expect(await clickOption(app, 'about')).toBe(true);
      await expect.poll(() => app.evaluate(({webContents}) => {
        const page = webContents.getAllWebContents().find(w => /^dexerion:\/\/settings(?:[/?#]|$)/.test(w.getURL()));
        return page && !page.isLoadingMainFrame() ? page.mainFrame.executeJavaScript(`[
          !document.getElementById('about').hidden,
          document.getElementById('about-release').textContent,
          document.getElementById('about-version').textContent
        ]`) : null;
      })).toEqual([true,label,'Version '+engine.version+' · Chromium '+engine.chromium]);
    }, { timeout: 25000 });
  } finally {
    try { await app.close(); } finally { await fs.rm(profile,{recursive:true,force:true,maxRetries:5}); }
  }
});

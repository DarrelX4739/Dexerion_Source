'use strict';
const { test, expect } = require('@playwright/test');
const settingsSection = require('./settings-section');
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
    await test.step('open Settings and choose its About section', async () => {
      expect(await clickOption(app, 'settings')).toBe(true);
      await expect.poll(() => app.evaluate(async ({BrowserWindow}, selector) => {
        const view = BrowserWindow.getAllWindows().flatMap(w=>w.contentView.children).find(v =>
          v.getVisible() && /^dexerion:\/\/settings(?:[/?#]|$)/.test(v.webContents?.getURL() || ''));
        return view && await view.webContents.executeJavaScript(`(() => {
          const section = document.querySelector(${JSON.stringify(selector)});
          if(!section) return false;
          const index=section.closest('details');
          if(index&&!index.open) index.querySelector('summary').click();
          section.click();
          return true;
        })()`);
      }, settingsSection('about'))).toBe(true);
      await expect.poll(() => app.evaluate(({webContents}) => {
        const page = webContents.getAllWebContents().find(w => /^dexerion:\/\/settings(?:[/?#]|$)/.test(w.getURL()));
        return page && !page.isLoadingMainFrame() ? page.mainFrame.executeJavaScript(`[
          !document.getElementById('about').hasAttribute('data-settings-inactive'),
          document.getElementById('about-release').textContent,
          document.getElementById('about-version').textContent
        ]`) : null;
      })).toEqual([true,label,'Version '+engine.version+' · Chromium '+engine.chromium]);
    }, { timeout: 25000 });
  } finally {
    try { await app.close(); } finally { await fs.rm(profile,{recursive:true,force:true,maxRetries:5}); }
  }
});

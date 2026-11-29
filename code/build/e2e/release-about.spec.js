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
    await expect(win.locator('#menu-release')).toHaveText(label);
    await win.evaluate(() => window.dexerion.invoke('dex:new-tab', 'dexerion://settings#about', false));
    await expect.poll(async () => app.evaluate(({webContents}) => {
      const page = webContents.getAllWebContents().find(w =>
        w.getURL().startsWith('dexerion://settings') && !w.isLoadingMainFrame());
      if (!page) return null;
      return page.executeJavaScript(`(() => {
        const [card,label,version]=['about','about-release','about-version'].map(id=>document.getElementById(id));
        // The protocol URL can be visible before its page has built these
        // nodes. Poll explicit readiness, then verify all three values.
        if(!card||!label||!version)return null;
        return [!card.hidden,label.textContent,version.textContent];
      })()`);
    })).toEqual([true,label,'Version '+engine.version+' · Chromium '+engine.chromium]);
  } finally {
    try { await app.close(); } finally { await fs.rm(profile,{recursive:true,force:true,maxRetries:5}); }
  }
});

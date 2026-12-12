'use strict';

const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');

test('standalone AI Search is gone; New Tab search, settings and Dexi chat remain', async () => {
  const run = await launchDexerion({attempts:1});
  const { app, win } = run;
  const rpc = (channel, ...args) =>
    win.evaluate(([ch,args]) => window.dexerion.invoke(ch, ...args), [channel,args]);
  const pageControls = (url, selectors) => app.evaluate(async ({webContents}, [dest,sel]) => {
    const wc=webContents.getAllWebContents().find(w=>w.getURL()===dest);
    return wc?.executeJavaScript('(' + JSON.stringify(sel) + ').map(s=>Boolean(document.querySelector(s)))');
  }, [url, selectors]);

  try {
    await expect(win.locator('#ais')).toHaveCount(0);
    expect(await win.evaluate(() => typeof window.dexAiSearch)).toBe('undefined');
    await expect(rpc('dex:aisearch-open')).rejects.toThrow(/No handler|not allowed/i);
    await rpc('dex:new-tab','dexerion://newtab',false);
    await expect.poll(() => pageControls('dexerion://newtab',['#q','#tasks-panel','#ai-btn'])).toEqual([true,true,false]);
    await win.locator('#ai-btn').click();
    await expect(win.locator('#ai-sidebar')).toBeVisible();
    await expect(win.locator('#ai-input')).toBeVisible();
    await win.locator('#ai-btn').click();
    await rpc('dex:new-tab','dexerion://settings',false);
    await expect.poll(() => pageControls('dexerion://settings',['#se','#aisuggest, #aisources, #aiadapt, a[href="#ai-search"]']))
      .toEqual([true,false]);
  } finally {
    await app.close();
  }
});

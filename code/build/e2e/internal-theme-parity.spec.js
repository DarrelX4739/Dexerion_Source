'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const { launchDexerion } = require('./app');

test('a saved mode switch keeps the narrow New Tab quote and Settings controls in place without reload', async () => {
  let run;
  const newtab = 'dexerion://newtab', settings = 'dexerion://settings';
  try {
    run = await launchDexerion({ attempts: 1 });
    const invoke = (channel, ...args) => run.win.evaluate(([name, values]) => window.dexerion.invoke(name, ...values), [channel, args]);
    const page = (url, script) => run.app.evaluate(({ webContents }, [url, script]) => {
      const wc = webContents.getAllWebContents().find(item => item.getURL() === url);
      return wc ? wc.executeJavaScript(script) : null;
    }, [url, script]);
    const previousTabs = (await invoke('dex:get-state')).tabs;
    const settingsTab = await invoke('dex:new-tab', settings, false);
    for (const tab of previousTabs) await invoke('dex:close-tab', tab.id);
    const launchTab = await invoke('dex:new-tab', newtab, false);
    await run.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/shell.html')).setContentSize(680, 760);
    });
    const activate = id => invoke('dex:activate-tab', id);
    for (const url of [newtab, settings]) {
      await activate(url === newtab ? launchTab : settingsTab);
      await expect.poll(() => page(url, 'document.readyState')).toBe('complete');
      await expect.poll(() => page(url, 'matchMedia("(max-width: 900px)").matches && innerWidth > 320')).toBe(true);
      await page(url, 'document.fonts.ready.then(() => true)');
    }
    // Test user-visible content/positions, not a selector's literal CSS text.
    const rect = 'el => { const r=el.getBoundingClientRect(); return [r.x,r.y,r.width,r.height].map(Math.round); }';
    async function check(theme) {
      await activate(settingsTab);
      await page(settings, `document.querySelector('[data-theme-opt="${theme}"]').click()`);
      await expect.poll(() => page(settings, 'document.documentElement.dataset.theme')).toBe(theme);
      const controls = await page(settings, `(() => { const box=${rect};
        return ['.dx-card h3', '#settings-query', '#se'].map(q=>box(document.querySelector(q))); })()`);
      await activate(launchTab);
      for (const url of [settings, newtab]) {
        await expect.poll(() => page(url, 'document.documentElement.dataset.theme')).toBe(theme);
        await expect.poll(() => page(url, 'getComputedStyle(document.documentElement).colorScheme')).toBe(theme);
      }
      await expect.poll(() => page(newtab, 'document.getElementById("quote").textContent.trim().length')).toBeGreaterThan(0);
      const launch = await page(newtab, `(() => {
        const box=${rect};
        return { quote: box(document.getElementById('quote')), author:box(document.getElementById('author')),
          search:box(document.getElementById('q')), width:innerWidth, scroll:document.documentElement.scrollWidth };
      })()`);
      expect(launch.quote[2]).toBeGreaterThan(200);
      expect(launch.quote[3]).toBeGreaterThan(0);
      expect(launch.author[3]).toBeGreaterThan(0);
      expect(launch.quote[1]).toBeGreaterThanOrEqual(0);
      expect(launch.quote[1] + launch.quote[3]).toBeLessThanOrEqual(launch.author[1]);
      expect(launch.author[1] + launch.author[3]).toBeLessThan(launch.search[1]);
      expect(launch.width).toBeGreaterThan(320);
      expect(launch.width).toBeLessThanOrEqual(680);
      expect(launch.scroll).toBeLessThanOrEqual(launch.width);
      return { controls, quote:launch.quote, author:launch.author, search:launch.search };
    }
    await expect.poll(() => page(settings, 'document.querySelector("[data-theme-opt=light]")?.disabled')).toBe(false);
    const documentStarts = await Promise.all([settings, newtab].map(url => page(url, 'performance.timeOrigin')));
    const dark = await check('dark');
    expect(await check('light')).toEqual(dark);
    expect(await check('dark')).toEqual(dark);
    expect(await Promise.all([settings, newtab].map(url => page(url, 'performance.timeOrigin')))).toEqual(documentStarts);
  } finally {
    const profile = run?.profile;
    try { if (run) await run.app.close(); }
    finally { if (profile) fs.rmSync(profile, { recursive:true, force:true }); }
  }
});

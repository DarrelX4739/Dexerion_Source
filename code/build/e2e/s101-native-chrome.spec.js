'use strict';
const fs = require('node:fs/promises');
const {test, expect} = require('@playwright/test');
const {launchDexerion} = require('./app');

test('Tab Finder owns native focus and keeps the current window and tab stable', async ({}, testInfo) => {
  const {app, win, profile} = await launchDexerion({chromiumSandbox:true, attempts:1});
  const state = () => win.evaluate(() => window.dexerion.invoke('dex:get-state'));
  const marker = 's101-native-coast';
  const target = 'dexerion://newtab?' + marker;
  const finder = win.locator('#tab-finder');
  const input = win.locator('#tab-finder-query');
  async function nativeSnapshot(url) {
    return app.evaluate(({BrowserWindow, webContents}, url) => {
      const shell = BrowserWindow.getAllWindows().find(w => new URL(w.webContents.getURL() || 'about:blank').pathname.endsWith('/shell.html'));
      if (!shell) return null;
      const child = shell.contentView.children.find(v => v.webContents?.getURL().includes(url));
      return {drawn:child?.getVisible() ?? null, focused:webContents.getFocusedWebContents()?.getURL() ?? null,
        shellFocused:shell.webContents.isFocused(), sandbox:child?.webContents.getLastWebPreferences()?.sandbox ?? null};
    }, url);
  }
  try {
    await win.waitForURL(u => u.protocol === 'file:' && u.pathname.endsWith('/shell.html'));
    await expect(win.locator('.tab.active')).toBeVisible();
    const original = (await state()).active;
    await win.evaluate(url => window.dexerion.invoke('dex:new-tab', url, false), target);
    await expect.poll(async () => (await state()).tabs.find(t => t.url.includes(marker))?.id).toBeTruthy();
    const created = await state();
    const id = created.tabs.find(t => t.url.includes(marker)).id;
    await expect.poll(async () => (await nativeSnapshot(marker))?.drawn).toBe(true);
    expect((await nativeSnapshot(marker)).sandbox).toBe(true);

    await app.evaluate(({BrowserWindow}, url) => {
      const shell = BrowserWindow.getAllWindows().find(w => new URL(w.webContents.getURL() || 'about:blank').pathname.endsWith('/shell.html'));
      shell.focus();
      shell.contentView.children.find(v=>v.webContents?.getURL().includes(url)).webContents.focus();
    }, marker);
    await expect.poll(async () => (await nativeSnapshot(marker))?.focused?.includes(marker)).toBe(true);

    // Invoke the actual application-menu command while the page view owns focus.
    await app.evaluate(({Menu, BrowserWindow}) => {
      const shell = BrowserWindow.getFocusedWindow();
      const view = Menu.getApplicationMenu().items.find(i=>i.label==='View');
      const entry = view.submenu.items.find(i=>i.accelerator==='CmdOrCtrl+Shift+K');
      entry.click(entry, shell, {triggeredByAccelerator:true});
    });
    await expect(finder).toBeVisible();
    await expect(input).toBeFocused();
    await expect.poll(async () => {
      const status = await nativeSnapshot(marker);
      return [status?.drawn, status?.shellFocused];
    }).toEqual([false,true]);
    await win.screenshot({path:testInfo.outputPath('tab-finder-native.png')});
    await input.press('Escape');
    await expect(finder).toBeHidden();
    await expect.poll(async () => {
      const status = await nativeSnapshot(marker);
      return [status?.drawn,status?.focused?.includes(marker)];
    }).toEqual([true,true]);
    expect((await state()).active).toBe(id);

    async function commandLauncherFromNativePage(){
      await app.evaluate(({Menu, BrowserWindow}) => {
        const active = BrowserWindow.getFocusedWindow();
        const view = Menu.getApplicationMenu().items.find(i=>i.label==='View');
        const entry = view.submenu.items.find(i=>i.accelerator==='CmdOrCtrl+Shift+P');
        entry.click(entry,active,{triggeredByAccelerator:true});
      });
      await expect(finder.getByRole('heading',{name:'Command launcher'})).toBeVisible();
      await expect(input).toBeFocused();
    }
    await commandLauncherFromNativePage();
    await input.fill('find an open tab');
    await input.press('Enter');
    await expect(finder.getByRole('heading',{name:'Find an open tab'})).toBeVisible();
    await expect(input).toBeFocused();
    await input.press('Escape');
    await expect.poll(async () => (await nativeSnapshot(marker))?.focused?.includes(marker)).toBe(true);
    await win.waitForTimeout(360); // app coalesces duplicate global accelerators
    await commandLauncherFromNativePage();
    await input.fill('refresh current page');
    await input.press('Enter');
    await expect(finder).toBeHidden();
    await expect.poll(async()=>(await nativeSnapshot(marker))?.focused?.includes(marker)).toBe(true);
    expect((await state()).active).toBe(id);

    await win.evaluate(id=>window.dexerion.invoke('dex:activate-tab',id),original);
    await expect.poll(async ()=>(await state()).active).toBe(original);
    await win.locator('#menu-btn').click();
    await win.getByRole('button',{name:/Find open tab/}).click();
    await expect(input).toBeFocused();
    await input.fill(marker);
    await expect(finder.getByRole('option')).toHaveCount(1);
    const searching = await state();
    expect(searching.active).toBe(original);
    expect(searching.tabs).toHaveLength(created.tabs.length);
    await input.press('Enter');
    await expect(finder).toBeHidden();
    await expect.poll(async ()=>(await state()).active).toBe(id);
    expect((await state()).tabs).toHaveLength(created.tabs.length);
    await expect.poll(async () => (await nativeSnapshot(marker))?.drawn).toBe(true);
  } finally {
    try { await app.close(); } finally { await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100}); }
  }
});

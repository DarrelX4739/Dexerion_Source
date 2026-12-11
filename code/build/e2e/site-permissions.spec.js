'use strict';
// Exercise the shipping session handlers through an ordinary tab on a synthetic
// secure origin and the themed permission dialog. No live site,
// account, camera, microphone, location provider or system clipboard is used.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const { launchDexerion } = require('./app');
const { popupWindow, activatePopup } = require('./popup-window-fixture');

test('ordinary site requires notification consent, honors denial and expires the choice on reload', async () => {
  const { app, win, profile } = await launchDexerion({ chromiumSandbox:true, attempts:1 });
  const url = 'https://site-permission-fixture.test/';
  try {
    await win.waitForURL(u => u.protocol === 'file:' && u.pathname.endsWith('/shell.html'));
    const shellUrl = win.url();
    await app.evaluate(({ session }, url) => {
      session.defaultSession.protocol.handle('https', req => new Response(
        req.url === url ? '<!doctype html><title>Permission fixture</title>' : '',
        { status:req.url === url ? 200 : 404, headers:{'Content-Type':'text/html'} }));
    }, url);
    await win.evaluate(url => window.dexerion.invoke('dex:new-tab', url, false), url);
    const ready = () => app.evaluate(({ webContents }, url) => {
      const wc = webContents.getAllWebContents().find(w => w.getURL() === url);
      return wc && wc.executeJavaScript("document.title === 'Permission fixture' && document.readyState === 'complete'");
    }, url);
    await expect.poll(ready).toBe(true);
    const focus = () => app.evaluate(({ BrowserWindow, webContents }, {shellUrl, url}) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === shellUrl);
      const wc = webContents.getAllWebContents().find(w => w.getURL() === url);
      win.show(); win.focus(); wc.focus(); return win.isFocused();
    }, {shellUrl, url});
    await expect.poll(focus).toBe(true);
    const read = (expr) => app.evaluate(({ webContents }, {url, expr}) =>
      webContents.getAllWebContents().find(w => w.getURL() === url).executeJavaScript(expr, true), {url, expr});
    async function ask(button) {
      const response = read('Notification.requestPermission()');
      const prompt = await popupWindow(app, 'dialog.html');
      await expect(prompt.getByRole('dialog')).toBeVisible();
      await expect(prompt.getByRole('heading')).toHaveText(
        'https://site-permission-fixture.test wants to show notifications.');
      await expect(prompt.getByRole('button', { name: 'Deny' })).toBeFocused();
      const closed = prompt.waitForEvent('close');
      await activatePopup(app, prompt, prompt.getByRole('button', { name: button }));
      await closed;
      return response;
    }
    const reload = () => app.evaluate(async ({ webContents }, url) => {
      const wc = webContents.getAllWebContents().find(w => w.getURL() === url);
      const loaded = new Promise(resolve => wc.once('did-finish-load', resolve));
      wc.reload(); await loaded;
    }, url);
    expect(await ask('Deny')).toBe('denied');
    await reload();
    await expect.poll(ready).toBe(true);
    await expect.poll(focus).toBe(true);
    const result = await ask('Allow');
    expect(result).toBe('granted');
    expect(await read('Notification.permission')).toBe('granted');
    await reload();
    expect(await read('Notification.permission')).not.toBe('granted');
    expect(app.windows().filter(page => page.url().endsWith('/dialog.html'))).toHaveLength(0);
  } finally {
    try { await app.close(); } finally { await fs.rm(profile,{recursive:true,force:true}); }
  }
});

'use strict';
// Exercise the shipping session handlers through an ordinary tab on a synthetic
// secure origin. Only the OS dialog *response* is scripted. No live site,
// account, camera, microphone, location provider or system clipboard is used.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const { launchDexerion } = require('./app');

test('ordinary site requires notification consent, honors denial and expires the choice on reload', async () => {
  const { app, win, profile } = await launchDexerion({ chromiumSandbox:true, attempts:1 });
  const url = 'https://site-permission-fixture.test/';
  try {
    await win.waitForURL(u => u.protocol === 'file:' && u.pathname.endsWith('/shell.html'));
    const shellUrl = win.url();
    await app.evaluate(({ session, dialog }, url) => {
      session.defaultSession.protocol.handle('https', req => new Response(
        req.url === url ? '<!doctype html><title>Permission fixture</title>' : '',
        { status:req.url === url ? 200 : 404, headers:{'Content-Type':'text/html'} }));
      const original = dialog.showMessageBox.bind(dialog), answers = [0, 1];
      globalThis.__permissionQuestions = [];
      dialog.showMessageBox = (parent, opts) => {
        if (opts?.title !== 'Site permission') return original(parent, opts);
        globalThis.__permissionQuestions.push({ message:opts.message, defaultId:opts.defaultId, cancelId:opts.cancelId, buttons:opts.buttons });
        return Promise.resolve({ response: answers.shift() ?? 0 });
      };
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
    const ask = () => read('Notification.requestPermission()');
    const questions = () => app.evaluate(() => globalThis.__permissionQuestions);
    const reload = () => app.evaluate(async ({ webContents }, url) => {
      const wc = webContents.getAllWebContents().find(w => w.getURL() === url);
      const loaded = new Promise(resolve => wc.once('did-finish-load', resolve));
      wc.reload(); await loaded;
    }, url);
    expect(await ask()).toBe('denied');
    expect(await questions()).toEqual([{ message:'https://site-permission-fixture.test wants to show notifications.',
      defaultId:0, cancelId:0, buttons:['Deny','Allow'] }]);
    await reload();
    await expect.poll(ready).toBe(true);
    await expect.poll(focus).toBe(true);
    const result = await ask();
    expect(await questions(), 'a fresh focused document must prompt again').toHaveLength(2);
    expect(result).toBe('granted');
    expect(await read('Notification.permission')).toBe('granted');
    await reload();
    expect(await read('Notification.permission')).not.toBe('granted');
    expect(await questions()).toHaveLength(2);
  } finally {
    try { await app.close(); } finally { await fs.rm(profile,{recursive:true,force:true}); }
  }
});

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

test('camera and microphone ask first, remember only an allowed HTTPS site, and reset in Privacy', async ({}, testInfo) => {
  let run, profile;
  const a = 'https://media-consent-a.test/';
  const b = 'https://media-consent-b.test/';
  const revisit = a + '?revisit';
  const privacy = 'dexerion://privacy';
  const status = `Promise.all(['camera','microphone'].map(name =>
    navigator.permissions.query({name}).then(p=>p.state)))`;
  const capture = `navigator.mediaDevices.getUserMedia({audio:true,video:true}).then(stream => {
    const tracks=stream.getTracks(), kinds=tracks.map(t=>t.kind).sort();
    tracks.forEach(t=>t.stop());
    return {kinds, stopped:tracks.every(t=>t.readyState==='ended')};
  }, error=>error.name)`;
  const invoke = (channel, ...args) =>
    run.win.evaluate(([channel, args]) => window.dexerion.invoke(channel, ...args), [channel, args]);
  const read = (url, expression) => run.app.evaluate(({ webContents }, [url, code]) => {
    const wc = webContents.getAllWebContents().find(w => w.getURL() === url && !w.isDestroyed());
    return wc ? wc.executeJavaScript(code, true) : null;
  }, [url, expression]);
  async function launch() {
    run = await launchDexerion({profile, chromiumSandbox:true, attempts:1, args:['--use-fake-device-for-media-stream']});
    profile = run.profile;
    await run.win.waitForURL(u => u.protocol === 'file:' && u.pathname.endsWith('/shell.html'));
    await run.app.evaluate(({ session }, urls) => {
      session.defaultSession.protocol.handle('https', req => new Response(
        urls.includes(req.url) ? '<!doctype html><title>Generated media consent fixture</title>' : '',
        {status:urls.includes(req.url) ? 200 : 404, headers:{'Content-Type':'text/html'}}));
    }, [a,b,revisit]);
  }
  async function open(url) {
    await invoke('dex:new-tab', url, false);
    await expect.poll(() => read(url, 'document.readyState')).toBe('complete');
    const shell = run.win.url();
    await expect.poll(() => run.app.evaluate(({BrowserWindow,webContents}, [shell,url]) => {
      const parent = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === shell);
      const tab = webContents.getAllWebContents().find(wc => wc.getURL() === url);
      if (!parent || !tab) return false;
      parent.show();
      parent.focus();
      tab.focus();
      return parent.isFocused();
    }, [shell,url])).toBe(true);
  }
  async function setAppearance(theme, zoom) {
    const settings = 'dexerion://settings?mediaReview=' + theme;
    await open(settings);
    await expect.poll(() => read(settings, 'document.getElementById("ui-zoom")?.disabled')).toBe(false);
    const patch = {theme,accent:'#0d9488',uiZoom:zoom};
    const saved = await read(settings, 'window.dexerion.invoke("dex:settings-save",' + JSON.stringify(patch) + ')');
    expect(saved).toMatchObject(patch);
  }
  async function prompt(url, choice, theme, zoom, captureShot = true) {
    const pending = read(url, capture);
    const dialog = await popupWindow(run.app,'dialog.html');
    await expect(dialog.getByRole('dialog')).toBeVisible();
    await expect(dialog.getByRole('heading')).toHaveText(new URL(url).origin + ' wants to use your camera and microphone.');
    await expect(dialog.locator('#detail')).toContainText('Allow saves access for this site only.');
    await expect(dialog.getByRole('button',{name:'Deny'})).toBeFocused();
    await expect(dialog.locator('html')).toHaveAttribute('data-theme',theme);
    await expect(dialog.locator('html')).toHaveAttribute('data-ui-zoom',String(zoom));
    expect(await dialog.locator('html').evaluate(html => html.style.getPropertyValue('--accent'))).toBe('#0d9488');
    expect(await dialog.evaluate(() => {
      const a=document.getElementById('actions').getBoundingClientRect();
      return a.left>=0 && a.right<=innerWidth && a.top>=0 && a.bottom<=innerHeight
        && document.documentElement.scrollWidth<=innerWidth;
    })).toBe(true);
    if (captureShot) await dialog.screenshot({path:testInfo.outputPath('media-consent-' + theme + '.png')});
    const closed = dialog.waitForEvent('close');
    await activatePopup(run.app,dialog,dialog.getByRole('button',{name:choice}));
    await closed;
    return pending;
  }
  function assertTracks(result) {
    expect(result).toEqual({kinds:['audio','video'],stopped:true});
  }
  try {
    await launch();
    await setAppearance('dark',10);
    await open(a);
    expect(await read(a,status)).toEqual(['denied','denied']);
    expect(run.app.windows().some(w=>w.url().endsWith('/dialog.html'))).toBe(false);
    assertTracks(await prompt(a,'Allow','dark',10));
    expect(await read(a,status)).toEqual(['granted','granted']);
    await setAppearance('light',0);
    await open(b);
    expect(await read(b,status)).toEqual(['denied','denied']);
    expect(await prompt(b,'Deny','light',0)).toBe('NotAllowedError');
    expect(await read(b,status)).toEqual(['denied','denied']);
    await run.app.close();
    run = null;
    await launch();
    // Existing restored tabs may briefly load before their test protocol exists.
    // Use distinct fixture paths so the reader always targets the new tab.
    await open(revisit);
    expect(await read(revisit,status)).toEqual(['granted','granted']);
    assertTracks(await read(revisit,capture));
    expect(run.app.windows().some(w=>w.url().endsWith('/dialog.html'))).toBe(false);
    await open(privacy);
    await expect.poll(() => read(privacy, 'document.querySelector("#media-rules li")?.textContent || ""'))
      .toContain('https://media-consent-a.test (Camera and microphone)');
    await read(privacy,'document.querySelector("#media-rules button").click()');
    await expect.poll(() => read(privacy, 'document.getElementById("media-status").textContent')).toContain('Saved access reset');
    expect(await read(revisit,status)).toEqual(['denied','denied']);
  } finally {
    try { if (run) await run.app.close(); }
    finally { if (profile) await fs.rm(profile,{recursive:true,force:true}); }
  }
});

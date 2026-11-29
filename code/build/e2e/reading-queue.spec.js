'use strict';

const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');

test('V07/V08 Read Later saves explicitly, opens the actual page, and stays separate from bookmarks and other profiles', async ({}, testInfo) => {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push(request.url);
    response.writeHead(200, { 'content-type':'text/html; charset=utf-8', 'cache-control':'no-store' });
    response.end('<!doctype html><title>Field journal</title><h1>Field journal</h1>');
  });
  let launched;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const source = 'http://127.0.0.1:' + server.address().port + '/journal?day=3#plate-2';
    const protectedLink = 'http://127.0.0.1:' + server.address().port + '/private?access_token=fixture-do-not-store';
    const queueURL = 'dexerion://read-later';
    launched = await launchDexerion({ chromiumSandbox:true, attempts:1 });
    const { app, win, profile } = launched;
    const shellPage = u => u.protocol === 'file:' && u.pathname.endsWith('/shell.html');
    await win.waitForURL(shellPage);
    const invoke = (window, channel, ...args) => window.evaluate(
      ([channel, args]) => window.dexerion.invoke(channel, ...args), [channel, args]);
    const state = (window = win) => invoke(window, 'dex:get-state');
    const active = async () => {
      const s = await state();
      return s.tabs.find(t => t.id === s.active);
    };
    const disk = () => fs.readFile(path.join(profile, 'Accounts', 'default', 'read-later.json'), 'utf8').then(JSON.parse);
    const runIn = (url, expression, account = 'default') => app.evaluate(({ webContents, session }, { url, expression, account }) => {
      const partition = account === 'default' ? session.defaultSession : session.fromPartition('persist:dexacc-' + account);
      const wc = webContents.getAllWebContents().find(w => w.session === partition && w.getURL() === url);
      return wc ? wc.executeJavaScript(expression, true) : null;
    }, { url, expression, account });
    const queueText = () => runIn(queueURL, 'document.querySelector("#queue-results")?.innerText');
    const menu = async (window, name) => {
      await window.locator('#menu-btn').click();
      await window.getByRole('button', { name, exact:true }).click();
    };

    await invoke(win, 'dex:new-tab', protectedLink, false);
    await expect.poll(async () => (await active())?.title).toBe('Field journal');
    await menu(win, 'Save page to Read Later');
    await expect(win.locator('#chrome-feedback')).toContainText('without sign-in tokens');
    await expect(win.locator('#chrome-feedback-queue')).toBeHidden();
    await expect(disk()).rejects.toMatchObject({ code:'ENOENT' });

    await invoke(win, 'dex:new-tab', source, false);
    await expect.poll(async () => (await active())?.url).toBe(source);
    await expect.poll(() => runIn(source, 'document.readyState')).toBe('complete');
    await expect.poll(() => runIn(source, `
      window.dexerion.invoke('dex:reading-list')
        .then(() => 'allowed', () => 'denied')`)).toBe('denied');

    // Create a bookmark of this exact source first, without triggering a
    // favicon request. Subsequent queue storage must not touch this record.
    const favicon = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>';
    await invoke(win, 'dex:bookmark-add', { url:source, title:'Separate bookmark', favicon });
    const beforeSave = requests.filter(url => url.startsWith('/journal')).length;
    const mismatch=await invoke(win,'dex:reading-save-active','stale-tab-fixture');
    expect(mismatch).toMatchObject({ok:false,error:expect.stringContaining('active tab changed')});
    await expect(disk()).rejects.toMatchObject({code:'ENOENT'});
    const articleTab=(await active()).id;
    await menu(win, 'Save page to Read Later');
    await expect(win.locator('#chrome-feedback')).toHaveText('Saved to Read Later');
    const saved = (await disk()).items[0];
    expect(saved).toMatchObject({ url:source, title:'Field journal', finished:false });
    await menu(win, 'Save page to Read Later');
    await expect(win.locator('#chrome-feedback')).toHaveText('Already in Read Later');
    expect((await disk()).items).toEqual([saved]);
    expect((await state()).tabs.some(t=>t.url===queueURL)).toBe(false);
    expect((await active()).id).toBe(articleTab);
    const shortcut=win.getByRole('button',{name:'Open Read Later',exact:true});
    await expect(shortcut).toBeVisible();
    await shortcut.press('Enter');
    await expect(shortcut).toBeHidden();
    await expect.poll(queueText).toMatch(/Unread[\s\S]*Field journal/);
    expect(requests.filter(url => url.startsWith('/journal'))).toHaveLength(beforeSave);

    const preferences = await app.evaluate(({ webContents }, url) => {
      const p = webContents.getAllWebContents().find(w => w.getURL() === url)?.getLastWebPreferences();
      return [p?.sandbox, p?.contextIsolation, p?.nodeIntegration];
    }, queueURL);
    expect(preferences).toEqual([true, true, false]);
    await expect.poll(() => runIn(queueURL, 'document.fonts.ready.then(() => true)')).toBe(true);
    const png = await app.evaluate(async ({ webContents }, url) => {
      const wc = webContents.getAllWebContents().find(w => w.getURL() === url);
      return (await wc.capturePage()).toPNG().toString('base64');
    }, queueURL);
    await fs.writeFile(testInfo.outputPath('read-later-native.png'), Buffer.from(png, 'base64'));

    await runIn(queueURL, 'document.querySelector("[data-action=mark]").click()');
    await expect.poll(queueText).toMatch(/Finished[\s\S]*Field journal/);
    expect((await disk()).items[0].finished).toBe(true);
    await runIn(queueURL, 'document.querySelector("[data-action=mark]").click()');
    await expect.poll(queueText).toMatch(/Unread[\s\S]*Field journal/);
    expect((await disk()).items[0].finished).toBe(false);
    const tabCount = (await state()).tabs.length;
    await runIn(queueURL, 'document.querySelector("[data-action=open]").click()');
    await expect.poll(async () => (await active())?.url).toBe(source);
    expect((await state()).tabs.length).toBe(tabCount + 1);
    expect((await disk()).items[0].finished).toBe(false);

    // The same browser app can have two profiles open concurrently. A page
    // renderer cannot choose the profile by passing arbitrary IPC arguments.
    const work = await invoke(win, 'dex:account-create', { name:'Queue test workspace' });
    expect(work.id).toBeTruthy();
    const otherWindow = app.waitForEvent('window');
    await invoke(win, 'dex:account-switch', work.id);
    const other = await otherWindow;
    await other.waitForURL(shellPage);
    await menu(other, 'Read Later');
    await expect.poll(() => runIn(queueURL, 'document.querySelector("#queue-results")?.innerText', work.id)).toContain('Nothing saved yet');
    expect(await runIn(queueURL,
      `window.dexerion.invoke('dex:reading-remove',${JSON.stringify(saved.id)},'default').then(r=>r.ok)`, work.id)).toBe(false);
    expect((await disk()).items).toEqual([saved]);

    await win.bringToFront();
    await menu(win, 'Read Later');
    await runIn(queueURL, 'document.querySelector("[data-action=remove]").click()');
    await expect.poll(queueText).toContain('Nothing saved yet');
    expect((await disk()).items).toEqual([]);
    expect(await invoke(win, 'dex:is-bookmarked', source)).toBe(true);
  } finally {
    try { if (launched) await launched.app.close(); }
    finally {
      if (launched) await fs.rm(launched.profile, { recursive:true, force:true, maxRetries:5, retryDelay:100 });
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
  }
});

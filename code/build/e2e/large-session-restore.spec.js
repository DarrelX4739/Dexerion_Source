'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion, closeFixtureApp } = require('./app');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

test('96 saved tabs survive startup and restart without creating background views', async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'dex-large-session-'));
  const hits = [];
  const server = http.createServer((req, res) => {
    if (/^\/item-\d+$/.test(req.url)) hits.push(req.url);
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end('<title>Local restore fixture</title>');
  });
  let run;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const url = n => 'http://127.0.0.1:' + server.address().port + '/item-' + n;
    const tabs = Array.from({ length: 96 }, (_, i) => ({
      url: url(i), title: 'Item ' + i, ...(i >= 92 ? { groupId: 'fixture-group' } : {}),
    }));
    const sessionPath = path.join(profile, 'tabs.json');
    await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ restoreSession: true, welcomeDaily: false }));
    await fs.writeFile(sessionPath, JSON.stringify({ windows: [{
      accountId: 'default', activeIndex: 95, tabs, groups: [{ id: 'fixture-group', name: 'Reading', color: 'blue' }],
    }] }));
    const launch = () => launchDexerion({ attempts: 1, profile, chromiumSandbox: true, matchShell: true });
    const state = () => run.win.evaluate(() => window.dexerion.invoke('dex:get-state'));
    async function verifyRestore() {
      await expect.poll(async () => {
        const s = await state();
        return s.tabs.find(tab => tab.id === s.active)?.url;
      }, { timeout: 6000 }).toBe(url(95));
      const s = await state();
      expect(s.tabs.map(tab => tab.url)).toEqual(tabs.map(tab => tab.url));
      expect(s.tabs.filter(tab => tab.groupId === 'fixture-group').map(tab => tab.url)).toEqual(tabs.slice(92).map(tab => tab.url));
      await expect.poll(() => run.app.evaluate(({ BrowserWindow, webContents }, active) => {
        const all = webContents.getAllWebContents();
        const page = all.find(w => w.getURL() === active);
        if (!page) return [];
        const shellIds = new Set(BrowserWindow.getAllWindows().map(win => win.webContents.id));
        return all.filter(w => w.getType() === page.getType() && !shellIds.has(w.id)).map(w => w.getURL());
      }, url(95))).toEqual([url(95)]);
      expect(hits).toEqual(['/item-95']);
    }
    run = await launch();
    await verifyRestore();
    await closeFixtureApp(run.app, 'large session restart');
    run = undefined;
    const saved = JSON.parse(await fs.readFile(sessionPath, 'utf8')).windows[0];
    expect(saved.tabs.map(tab => tab.url)).toEqual(tabs.map(tab => tab.url));
    expect(saved.tabs[saved.activeIndex].url).toBe(url(95));
    hits.length = 0;
    run = await launch();
    await verifyRestore();
    const next = (await state()).tabs[62];
    await run.win.evaluate(id => window.dexerion.invoke('dex:activate-tab', id), next.id);
    await expect.poll(() => hits.slice()).toEqual(['/item-95', '/item-62']);
  } finally {
    try { if (run) await closeFixtureApp(run.app, 'large session cleanup'); }
    finally {
      await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
      server.closeAllConnections();
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
  }
});

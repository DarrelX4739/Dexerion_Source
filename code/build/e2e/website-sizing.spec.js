'use strict';
const { test, expect } = require('@playwright/test');
const { createServer } = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchDexerion } = require('./app');

async function webServer() {
  const server = createServer((req, res) => {
    const site = new URL(req.url, 'http://fixture.invalid');
    if (site.pathname === '/go') {
      res.writeHead(302, { Location: site.searchParams.get('to') }).end();
    } else if (site.pathname === '/plain') {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Standalone document');
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        .end('<title>Sizing test</title><main>Ready</main>');
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { origin: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}

test('sizing supplies the native browser default without overriding saved site magnification', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dexerion-website-sizing-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
    autoUpdate: false, welcomeDaily: false, whatsNewSeenVersion: '999.0.0',
  }));
  let run, a, b;
  try {
    a = await webServer();
    b = await webServer();
    async function launch() { run = await launchDexerion({ profile, attempts:1, chromiumSandbox:true }); }
    const command = (name, ...args) => run.win.evaluate(([key, params]) => window.dexerion.invoke(key, ...params), [name, args]);
    const zoom = url => run.app.evaluate(({ webContents }, target) => {
      const page = webContents.getAllWebContents().find(w => !w.isDestroyed() &&
        (w.getURL() === target || (target === 'dexerion://settings' && w.getURL() === target + '/')));
      return page?.getZoomFactor();
    }, url);
    const waitZoom = (url, factor) => expect.poll(async () => {
      const value = await zoom(url);
      return value === undefined ? -1 : Math.round(value * 100);
    }).toBe(Math.round(factor * 100));
    const settings = 'dexerion://settings';
    async function setLevel(level) {
      const result = await run.app.evaluate(({ webContents }, value) => {
        const page = webContents.getAllWebContents().find(w => !w.isDestroyed() && /^dexerion:\/\/settings\/?$/.test(w.getURL()));
        return page.executeJavaScript('window.dexerion.invoke("dex:settings-save",{uiZoom:' + value + '})');
      }, level);
      expect(result.uiZoom).toBe(level);
    }

    await launch();
    const primary = a.origin + '/a', peer = a.origin + '/peer', secondOrigin = b.origin + '/b';
    const one = await command('dex:new-tab', primary, false);
    await waitZoom(primary, 1);
    await command('dex:new-tab', settings, false);
    await waitZoom(settings, 1);
    await setLevel(7);
    await waitZoom(primary, 1.10);
    await waitZoom(settings, 1);
    await command('dex:activate-tab', one);
    expect((await command('dex:browser-command', 'zoom-out')).message).toBe('Zoom: 100%');
    await command('dex:new-tab', peer, true);
    await waitZoom(peer, 1);
    await setLevel(10);
    await waitZoom(primary, 1);
    const route = a.origin + '/go?to=' + encodeURIComponent(secondOrigin);
    await command('dex:navigate', one, route);
    await waitZoom(secondOrigin, 1.32);
    await command('dex:navigate', one, b.origin + '/plain');
    await waitZoom(b.origin + '/plain', 1);
    await command('dex:navigate', one, primary);
    await waitZoom(primary, 1);
    await run.app.close();
    run = null;
    await launch();
    const postRestart = a.origin + '/restart';
    await command('dex:new-tab', postRestart, false);
    await waitZoom(postRestart, 1);
    expect((await command('dex:browser-command', 'zoom-reset')).message).toBe('Zoom: 132%');
    await waitZoom(postRestart, 1.32);
  } finally {
    try { if (run) await run.app.close(); }
    finally {
      if (a) await a.close();
      if (b) await b.close();
      fs.rmSync(profile, { recursive:true, force:true, maxRetries:5, retryDelay:150 });
    }
  }
});

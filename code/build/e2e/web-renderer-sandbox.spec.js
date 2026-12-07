'use strict';

const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

test('sandboxed website tabs and sign-in popups retain opener, account and extension behaviour', async () => {
  // Both sites and the MV3 extension are disposable local fixtures. The two
  // ports give the callback different origins without contacting a provider.
  const requestHeaders = new Map();
  const site = http.createServer((req, res) => {
    requestHeaders.set(req.url, req.headers);
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end('<!doctype html><title>Dex fixture site</title><button id="signin">Sign in</button>');
  });
  const provider = http.createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end('<!doctype html><title>Dex fixture provider</title><button id="finish">Finish</button>');
  });
  const extension = await fs.mkdtemp(path.join(os.tmpdir(), 'dex-sandbox-ext-'));
  let launched;
  try {
    const origin = await listen(site), providerOrigin = await listen(provider);
    const url = origin + '/start', authUrl = providerOrigin + '/login';
    await fs.writeFile(path.join(extension, 'manifest.json'), JSON.stringify({
      manifest_version: 3, name: 'Local content-script fixture', version: '1.0',
      content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['content.js'] }],
    }));
    await fs.writeFile(path.join(extension, 'content.js'),
      'document.documentElement.dataset.fixtureExtension = chrome.runtime.id;');
    launched = await launchDexerion({ chromiumSandbox: true, attempts: 1, gpu: 'adaptive' });
    const { app, win } = launched;
    await win.waitForURL(u => u.protocol === 'file:' && u.pathname.endsWith('/shell.html'));
    const invoke = (page, ch, ...args) => page.evaluate(([ch, args]) =>
      window.dexerion.invoke(ch, ...args), [ch, args]);
    const inPage = (url, code) => app.evaluate(({ webContents }, { url, code }) => {
      const wc = webContents.getAllWebContents().find(w => w.getURL() === url);
      return wc ? wc.executeJavaScript(code, true) : null;
    }, { url, code });
    const prefs = (url, account = 'default') => app.evaluate(({ webContents, app, session }, { url, account }) => {
      const wc = webContents.getAllWebContents().find(w => w.getURL() === url);
      if (!wc) return null;
      const p = wc.getLastWebPreferences();
      return {
        sandbox: p.sandbox, isolated: p.contextIsolation, node: p.nodeIntegration,
        account: wc.session === (account === 'default' ? session.defaultSession : session.fromPartition('persist:dexacc-' + account)),
        // Electron exposes OS-level renderer sandbox status on Windows/macOS.
        osSandbox: process.platform === 'linux' ? null : app.getAppMetrics().find(m => m.pid === wc.getOSProcessId())?.sandboxed,
      };
    }, { url, account });
    const expected = { sandbox: true, isolated: true, node: false, account: true,
      osSandbox: process.platform === 'linux' ? null : true };
    expect(await app.evaluate(({ app }) => app.commandLine.hasSwitch('no-sandbox') ||
      app.commandLine.hasSwitch('disable-setuid-sandbox') || Boolean(process.env.ELECTRON_DISABLE_SANDBOX))).toBe(false);
    const extId = await app.evaluate(async ({ session }, dir) =>
      (await session.defaultSession.extensions.loadExtension(dir)).id, extension);
    const expectedPlatform = { win32: '"Windows"', linux: '"Linux"', darwin: '"macOS"' }[process.platform];
    const checkHeaders = pathname => {
      expect(requestHeaders.get(pathname)?.['sec-ch-ua-platform']).toBe(expectedPlatform);
      expect(requestHeaders.get(pathname)?.['sec-ch-ua']).toContain('Chromium');
      expect(requestHeaders.get(pathname)?.['user-agent']).not.toMatch(/Electron|Dexerion/i);
    };
    await invoke(win, 'dex:new-tab', url, false);
    await expect.poll(() => inPage(url, 'document.documentElement.dataset.fixtureExtension')).toBe(extId);
    await expect.poll(() => prefs(url)).toEqual(expected);
    expect(await inPage(url, '[typeof require,typeof process,typeof window.dexerion]'))
      .toEqual(['undefined', 'undefined', 'undefined']);
    checkHeaders('/start');
    expect(await inPage(url, `document.cookie = 'fixture=default; path=/';
      window.addEventListener('message', e => {
        if (e.origin === ${JSON.stringify(providerOrigin)} && e.source === window.fixturePopup) document.title = e.data;
      });
      document.querySelector('#signin').onclick = () => {
        window.fixturePopup = window.open(${JSON.stringify(authUrl)}, 'oauth2', 'width=480,height=640');
      };
      document.querySelector('#signin').click(); Boolean(window.fixturePopup)`)).toBe(true);
    await expect.poll(() => inPage(authUrl, 'document.documentElement.dataset.fixtureExtension')).toBe(extId);
    await expect.poll(() => prefs(authUrl)).toEqual(expected);
    expect(await inPage(authUrl, 'typeof window.dexerion')).toBe('undefined');
    expect(await inPage(authUrl, "Boolean(window.opener) && document.cookie.includes('fixture=default')")).toBe(true);
    await inPage(authUrl, `document.querySelector('#finish').onclick = () => {
      window.opener.postMessage('Dex fixture complete', ${JSON.stringify(origin)}); window.close();
    }; document.querySelector('#finish').click(); true`);
    await expect.poll(() => inPage(url, 'document.title')).toBe('Dex fixture complete');
    await expect.poll(() => prefs(authUrl)).toBeNull();

    const account = await invoke(win, 'dex:account-create', { name: 'Local sandbox fixture' });
    const newWin = app.waitForEvent('window', {
      predicate: async p => { try {
        await p.waitForURL(u => u.protocol === 'file:' && u.pathname.endsWith('/shell.html'), { timeout: 10000 });
        return (await invoke(p, 'dex:get-state')).account.id === account.id;
      } catch { return false; } },
    });
    await invoke(win, 'dex:account-switch', account.id);
    const other = await newWin;
    const secondUrl = origin + '/other-account';
    await invoke(other, 'dex:new-tab', secondUrl, false);
    await expect.poll(() => inPage(secondUrl, 'document.title')).toBe('Dex fixture site');
    await expect.poll(() => prefs(secondUrl, account.id)).toEqual(expected);
    expect(await inPage(secondUrl, 'document.cookie')).toBe('');
    checkHeaders('/other-account');

    const file = path.join(extension, 'local-document.html');
    await fs.writeFile(file, '<!doctype html><title>Local document fixture</title>');
    const fileUrl = pathToFileURL(file).href;
    await invoke(other, 'dex:new-tab', fileUrl, false);
    await expect.poll(() => inPage(fileUrl, 'document.title')).toBe('Local document fixture');
    expect(await inPage(fileUrl, 'typeof window.dexerion')).toBe('undefined');
  } finally {
    try { if (launched) await launched.app.close(); }
    finally {
      await Promise.all([site, provider].filter(s => s.listening).map(s => new Promise(resolve => s.close(resolve))));
      await fs.rm(extension, { recursive: true, force: true, maxRetries: 4 });
      if (launched) await fs.rm(launched.profile, { recursive: true, force: true, maxRetries: 4 });
    }
  }
});

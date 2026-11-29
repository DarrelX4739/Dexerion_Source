'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const { startAiMock } = require('./ai-mock');

test('OS keychain: save and autofill a local login, persist and clear a synthetic AI key', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
    res.end('<!doctype html><form onsubmit="return false"><input name="username"><input type="password"><button>Submit</button></form>');
  });
  let launched, mock;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = 'http://127.0.0.1:' + server.address().port;
    mock = await startAiMock();
    launched = await launchDexerion({ attempts: 1, aiBase: mock.url });
    const { app, win, profile } = launched;
    const backend = await app.evaluate(({ safeStorage }) => ({
      available: safeStorage.isEncryptionAvailable(),
      linux: process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : null,
    }));
    expect(backend.available).toBe(true);
    if (process.platform === 'linux') expect(backend.linux).toBe('gnome_libsecret');

    await win.evaluate(url => window.dexerion.invoke('dex:new-tab', url), url);
    const page = expression => app.evaluate(async ({ webContents }, { url, expression }) => {
      const wc = webContents.getAllWebContents().find(w => w.getURL() === url + '/');
      return wc ? wc.executeJavaScript(expression) : null;
    }, { url, expression });
    await expect.poll(() => page("!!document.querySelector('form')")).toBe(true);
    await expect.poll(async () => {
      await page("document.querySelector('[name=username]').value='fixture';document.querySelector('[type=password]').value='fixture-password-42';document.querySelector('form').requestSubmit()");
      return win.locator('#loginbar-save').isVisible();
    }).toBe(true);
    await win.locator('#loginbar-save').click();
    const file = path.join(profile, 'Accounts', 'default', 'logins.json');
    await expect.poll(() => fs.existsSync(file)).toBe(true);
    const [row] = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(row.origin).toBe(url);
    expect(row.secret.enc).toBe(true);
    expect(row.secret.osKeychain).toBe(1);
    assert.ok(!fs.readFileSync(file, 'utf8').includes(Buffer.from('fixture-password-42').toString('base64')));
    await page("document.querySelector('[type=password]').value='';document.querySelector('[type=password]').focus()");
    await expect.poll(() => page("document.querySelector('[type=password]').value === 'fixture-password-42'")).toBe(true);
    await win.evaluate(() => window.dexerion.invoke('dex:ai-key-set', 'synthetic-key-4280'));
    const config = fs.readFileSync(path.join(profile, 'ai-config.json'), 'utf8');
    assert.ok(!config.includes('synthetic-key-4280'));
    expect(JSON.parse(config).enc).toBe(true);
    await win.evaluate(() => window.dexerion.invoke('dex:ai-key-clear'));
    expect(await win.evaluate(async () => (await window.dexerion.invoke('dex:ai-status')).hasKey)).toBe(false);
    await win.evaluate(origin => window.dexerion.invoke('dex:login-delete', { origin, username: 'fixture' }), url);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual([]);
  } finally {
    try { if (launched) await launched.app.close(); }
    finally {
      if (launched) fs.rmSync(launched.profile, { recursive: true, force: true, maxRetries: 5 });
      if (server.listening) await new Promise(resolve => server.close(resolve));
      if (mock) await mock.close();
    }
  }
});

test('Linux without an OS secret store rejects a key without creating a config file', async () => {
  test.skip(process.platform !== 'linux', 'Linux basic_text is platform specific.');
  const { app, win, profile } = await launchDexerion({ attempts: 1, checkWeakKeyring: true });
  try {
    expect(await app.evaluate(({ safeStorage }) => safeStorage.getSelectedStorageBackend())).toBe('basic_text');
    expect(await win.evaluate(async () => {
      try { await window.dexerion.invoke('dex:ai-key-set', 'synthetic-refused-key'); return false; }
      catch (err) { return /secure storage is unavailable/i.test(err.message); }
    })).toBe(true);
    expect(fs.existsSync(path.join(profile, 'ai-config.json'))).toBe(false);
  } finally {
    try { await app.close(); }
    finally { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); }
  }
});

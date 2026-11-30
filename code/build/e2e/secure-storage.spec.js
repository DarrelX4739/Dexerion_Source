'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const { startAiMock } = require('./ai-mock');
const { trustedViewInput } = require('./trusted-view-input');

test('OS keychain: save and autofill a local login, persist and clear a synthetic AI key', async () => {
  const username = 'fixture@example.test';
  const password = 'fixture-password-42';
  let received = false;
  const server = http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Connection', 'close');
    if (req.url === '/accept' && req.method === 'POST') {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        const values = new URLSearchParams(body);
        received = values.get('username') === username && values.get('password') === password;
        if (!received) { res.writeHead(401); res.end(); return; }
        res.writeHead(303, { Location: '/signed-in' }); res.end();
      });
    } else if (req.url === '/login' && req.method === 'GET') {
      res.end('<!doctype html><title>Fixture sign-in</title><form action="/accept" method="post">' +
        '<label>Email <input name="username" autocomplete="username" type="email" required></label>' +
        '<label>Password <input name="password" autocomplete="current-password" type="password" required></label>' +
        '<button>Sign in</button></form>');
    } else if (req.url === '/signed-in') res.end('<title>Signed in</title><main>Account home</main>');
    else { res.writeHead(404); res.end(); }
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

    const login = url + '/login';
    const tab = await win.evaluate(u => window.dexerion.invoke('dex:new-tab', u), login);
    const probe = () => app.evaluate(async ({ webContents }, address) => {
      const wc = webContents.getAllWebContents().find(w => !w.isDestroyed() && w.getURL() === address);
      if (!wc) return null;
      return wc.executeJavaScript(`(() => {
        const user = document.querySelector('[name=username]'), pass = document.querySelector('[name=password]');
        return user && pass ? [user.value, pass.value] : null;
      })()`);
    }, login);
    await expect.poll(probe).toEqual(['', '']);
    await app.evaluate(trustedViewInput, { url: login, fields: [['[name=username]', username], ['[name=password]', password]] });
    await expect.poll(() => received).toBe(true);
    const save = win.getByRole('button', { name: 'Save password' });
    await expect(save).toBeVisible();
    const file = path.join(profile, 'Accounts', 'default', 'logins.json');
    const rows = () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
    expect(rows()).toEqual([]); // no persistence without explicit user consent
    await save.click();
    await expect.poll(() => rows().length).toBe(1);
    const [row] = rows();
    expect(row).toMatchObject({ origin: url, username, secret: { format: 'dex-os-credential-v1' } });
    expect(typeof row.secret.data).toBe('string');
    expect(row.secret.data.length).toBeGreaterThan(0);
    assert.ok(!JSON.stringify(row).includes(password));
    assert.ok(!JSON.stringify(row).includes(Buffer.from(password).toString('base64')));
    await win.evaluate(([id, u]) => window.dexerion.invoke('dex:navigate', id, u), [tab, login]);
    await expect.poll(probe).toEqual([username, password]);
    await win.evaluate(() => window.dexerion.invoke('dex:ai-key-set', 'synthetic-key-4280'));
    const config = fs.readFileSync(path.join(profile, 'ai-config.json'), 'utf8');
    assert.ok(!config.includes('synthetic-key-4280'));
    expect(JSON.parse(config).enc).toBe(true);
    await win.evaluate(() => window.dexerion.invoke('dex:ai-key-clear'));
    expect(await win.evaluate(async () => (await window.dexerion.invoke('dex:ai-status')).hasKey)).toBe(false);
    await win.evaluate(args => window.dexerion.invoke('dex:login-delete', args), { origin: url, username });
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

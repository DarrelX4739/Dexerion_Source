'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');

test('MV3 manager reload, disable, repair and popup-to-worker settings round trip', async () => {
  // No store, remote host permission, preinstalled extensions or real profile.
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-e2e-extension-src-'));
  const manifest = JSON.stringify({ name: 'Dex local fixture', version: '1.0', manifest_version: 3,
    permissions: ['storage'], background: { service_worker: 'worker.js' },
    action: { default_popup: 'popup.html' } });
  const manifestFile = path.join(source, 'manifest.json');
  let app, profile;
  try {
    fs.writeFileSync(manifestFile, manifest);
    fs.writeFileSync(path.join(source, 'worker.js'), `
      chrome.runtime.onMessage.addListener((message, _sender, reply) => {
        if (message !== 'increment') return;
        chrome.storage.local.get({ count: 0 }).then(({ count }) =>
          chrome.storage.local.set({ count: count + 1 }).then(() => reply(count + 1))
        ).catch(e => reply(String(e)));
        return true;
      });
    `);
    fs.writeFileSync(path.join(source, 'popup.html'),
      '<!doctype html><meta charset="utf-8"><output id="roundtrip">waiting</output><script src="popup.js"></script>');
    fs.writeFileSync(path.join(source, 'popup.js'), `
      chrome.runtime.sendMessage('increment').then(result =>
        document.getElementById('roundtrip').textContent = String(result)
      ).catch(e => document.getElementById('roundtrip').textContent = String(e));
    `);
    const launched = await launchDexerion({ attempts: 1 });
    ({ app, profile } = launched);
    const { win } = launched;
    // Substitute ONLY the OS picker selection. All subsequent actions pass
    // through real internal-page buttons, IPC, Electron and extension code.
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, source);
    await win.evaluate(() => window.dexerion.invoke('dex:new-tab', 'dexerion://extensions'));
    const ui = expression => app.evaluate(async ({ webContents }, expression) => {
      const wc = webContents.getAllWebContents().find(w => /^dexerion:\/\/extensions(?:\/|$)/.test(w.getURL()));
      return wc ? wc.executeJavaScript(expression) : null;
    }, expression);
    await expect.poll(() => ui("!!document.getElementById('load')")).toBe(true);
    await ui("document.getElementById('load').click()");
    await expect.poll(() => ui("document.querySelector('.ext h3 span')?.textContent")).toBe('Dex local fixture');
    const [row] = await win.evaluate(() => window.dexerion.invoke('dex:ext-list'));
    const { id } = row;
    expect(id).toMatch(/^[a-p]{32}$/);
    const nativeLoaded = () => app.evaluate(({ session }, id) =>
      Boolean(session.defaultSession.extensions.getExtension(id)), id);
    const click = async label => {
      await ui(`(() => {
        const btn = Array.from(document.querySelectorAll('.acts button')).find(b => b.textContent === ${JSON.stringify(label)});
        if (!btn) throw new Error('Missing extension action');
        window.previousAction = btn;
        btn.click();
      })()`);
      if (label !== 'Popup') await expect.poll(() => ui('!window.previousAction.isConnected')).toBe(true);
    };
    const popupRoundTrip = async expected => {
      await click('Popup');
      await expect.poll(() => app.evaluate(async ({ webContents }, id) => {
        const wc = webContents.getAllWebContents().find(w => w.getURL() === 'chrome-extension://' + id + '/popup.html');
        return wc ? wc.executeJavaScript("document.getElementById('roundtrip')?.textContent || ''") : '';
      }, id), { timeout: 20000 }).toBe(String(expected));
      await app.evaluate(({ BrowserWindow }, id) => {
        const pop = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'chrome-extension://' + id + '/popup.html');
        if (pop) pop.close();
      }, id);
    };
    await popupRoundTrip(1);
    await click('Disable');
    expect(await nativeLoaded()).toBe(false);
    await click('Reload');
    expect(await nativeLoaded()).toBe(false);
    await click('Enable');
    expect(await nativeLoaded()).toBe(true);
    fs.writeFileSync(manifestFile, '{');
    await click('Reload');
    await expect.poll(() => ui("document.querySelector('.err')?.textContent || ''")).toMatch(/Error:/);
    expect(await nativeLoaded()).toBe(false);
    const [broken] = await win.evaluate(() => window.dexerion.invoke('dex:ext-list'));
    expect(broken.id).toBe(id);
    fs.writeFileSync(manifestFile, manifest);
    await click('Reload');
    expect(await nativeLoaded()).toBe(true);
    expect(await ui("!!document.querySelector('.err')")).toBe(false);
    await popupRoundTrip(2);
  } finally {
    if (app) await app.close();
    if (profile) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

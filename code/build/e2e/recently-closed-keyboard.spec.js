'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchDexerion } = require('./app');

test('one held Enter removes only one Recently Closed entry even after focus advances', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-recent-held-key-'));
  const account = path.join(profile, 'Accounts', 'default');
  const file = path.join(account, 'closed-tabs.json');
  const url = 'dexerion://recently-closed';
  const ids = [0, 1, 2].map(i => '2bbdf6e3-f628-453d-97a3-00000000000' + i);
  let run;
  try {
    fs.mkdirSync(account, { recursive: true });
    fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
      onboardingDecision: 'finished', restoreSession: false, welcomeDaily: false,
    }));
    // Oldest first on disk. Unknown-date legacy rows stay eligible.
    fs.writeFileSync(file, JSON.stringify(ids.map((id, i) => ({
      id, url: 'https://recent.example.test/' + i, title: 'Saved tab ' + i, closedAt: null,
    }))));
    run = await launchDexerion({ profile, chromiumSandbox: true, attempts: 2 });
    const { app, win } = run;
    await win.evaluate(url => window.dexerion.invoke('dex:new-tab', url, false), url);
    const read = code => app.evaluate(({ webContents }, [url, code]) =>
      webContents.getAllWebContents().find(wc => wc.getURL() === url)?.executeJavaScript(code) ?? null, [url, code]);
    const input = (type, repeat = false) => app.evaluate(({ webContents }, [url, type, repeat]) => {
      const wc = webContents.getAllWebContents().find(wc => wc.getURL() === url);
      wc.sendInputEvent({ type, keyCode: 'Enter', modifiers: repeat ? ['isautorepeat'] : [] });
    }, [url, type, repeat]);
    const focused = () => read(
      "({ row: document.activeElement.closest('[data-entry-id]')?.dataset.entryId, action: document.activeElement.dataset.action })"
    );
    const visible = () => read("[...document.querySelectorAll('#list [data-entry-id]')].map(row=>row.dataset.entryId)");
    const stored = () => JSON.parse(fs.readFileSync(file, 'utf8')).map(row => row.id);
    await expect.poll(visible).toEqual([...ids].reverse());
    await expect.poll(async () => {
      await app.evaluate(({ BrowserWindow, webContents }, [shell, url]) => {
        const owner = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === shell);
        if (owner?.isMinimized()) owner.restore();
        if (owner && !owner.isVisible()) owner.show();
        if (owner && !owner.isFocused()) owner.focus();
        webContents.getAllWebContents().find(w => w.getURL() === url)?.focus();
      }, [win.url(), url]);
      return read('document.hasFocus()');
    }).toBe(true);
    await read(
      "document.querySelector('#list [data-action=remove]').focus();" +
      "window.recentHeldFixture=[];document.addEventListener('keydown',e=>{" +
      "if(e.key==='Enter')window.recentHeldFixture.push([e.repeat,e.isTrusted]);},true);"
    );
    await expect.poll(focused).toEqual({ row: ids[2], action: 'remove' });
    await input('keyDown');
    await expect.poll(visible).toEqual([ids[1], ids[0]]);
    await expect.poll(focused).toEqual({ row: ids[1], action: 'remove' });
    await input('keyDown', true);
    await input('keyDown', true);
    await expect.poll(() => read('window.recentHeldFixture')).toEqual([[false, true], [true, true], [true, true]]);
    await input('keyUp');
    await new Promise(resolve => setImmediate(resolve));
    expect(await visible()).toEqual([ids[1], ids[0]]);
    expect(stored()).toEqual([ids[0], ids[1]]);
    expect(await focused()).toEqual({ row: ids[1], action: 'remove' });

    await input('keyDown');
    await input('keyUp');
    await expect.poll(visible).toEqual([ids[0]]);
    expect(stored()).toEqual([ids[0]]);
  } finally {
    try { if (run) await run.app.close(); }
    finally { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  }
});

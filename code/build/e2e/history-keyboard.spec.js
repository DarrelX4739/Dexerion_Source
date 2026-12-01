'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchDexerion } = require('./app');

for (const theme of ['dark', 'light']) {
  test(`History keeps keyboard focus after a row is deleted in ${theme} mode`, async ({}, info) => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-history-keys-'));
    const account = path.join(profile, 'Accounts', 'default');
    const url = 'dexerion://history';
    let run;
    try {
      fs.mkdirSync(account, { recursive: true });
      fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
        theme, onboardingDecision: 'finished', restoreSession: false, welcomeDaily: false,
      }));
      fs.writeFileSync(path.join(account, 'history.json'), JSON.stringify(['First', 'Middle', 'Last'].map((title, i) => ({
        title, url: `https://${title.toLowerCase()}.example.test/`, at: 1795924800000 - i * 1000,
      }))));
      run = await launchDexerion({ profile, attempts: 2 });
      await run.win.evaluate(url => window.dexerion.invoke('dex:new-tab', url, false), url);
      const read = source => run.app.evaluate(({ webContents }, [url, source]) =>
        webContents.getAllWebContents().find(wc => wc.getURL() === url)?.executeJavaScript(source) ?? null, [url, source]);
      const key = keyCode => run.app.evaluate(({ webContents }, [url, keyCode]) => {
        const wc = webContents.getAllWebContents().find(wc => wc.getURL() === url);
        wc.sendInputEvent({ type: 'keyDown', keyCode });
        wc.sendInputEvent({ type: 'keyUp', keyCode });
      }, [url, keyCode]);
      const focused = () => read(`(() => {
        const active=document.activeElement;
        const style=getComputedStyle(active);
        return {
          label:active.id==='q' ? 'Search' : active.closest('.dx-item')?.querySelector('b')?.textContent ?? '',
          visible:active.id==='q' ? style.boxShadow!=='none' : active.matches(':focus-visible')&&parseFloat(style.outlineWidth)>=2&&style.outlineStyle!=='none',
        };
      })()`);
      const capture = async state => {
        if (process.env.DEX_E2E_DESKTOP_PIXELS !== '1') return;
        const png = await run.app.evaluate(async ({ webContents }, url) => {
          const wc = webContents.getAllWebContents().find(wc => wc.getURL() === url);
          return (await wc.capturePage()).toPNG().toString('base64');
        }, url).catch(error => {
          if (process.platform !== 'linux' || !String(error).includes('UnknownVizError')) throw error;
          info.annotations.push({ type: 'appearance', description: 'Linux child compositor could not capture History; computed focus was still checked.' });
          return null;
        });
        if (png) {
          const output = info.outputPath(`appearance-history-${theme}-${state}.png`);
          fs.mkdirSync(path.dirname(output), { recursive: true });
          fs.writeFileSync(output, Buffer.from(png, 'base64'));
        }
      };
      await expect.poll(() => read(`({theme:document.documentElement.dataset.theme, rows:document.querySelectorAll('.dx-item').length})`)).toEqual({ theme, rows: 3 });
      await expect.poll(async () => {
        await run.app.evaluate(({ BrowserWindow, webContents }, [shell, url]) => {
          const owner = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === shell);
          if (!owner) return;
          if (owner.isMinimized()) owner.restore();
          if (!owner.isVisible()) owner.show();
          if (!owner.isFocused()) owner.focus();
          webContents.getAllWebContents().find(wc => wc.getURL() === url)?.focus();
        }, [run.win.url(), url]);
        return read('document.hasFocus()');
      }).toBe(true);
      await read(`document.querySelectorAll('.dx-item .main')[1].focus()`);
      await key('Tab');
      await expect.poll(focused).toEqual({ label: 'Middle', visible: true });
      await expect.poll(() => read(`document.activeElement.textContent`)).toBe('Delete');
      await capture('before-delete');
      for (const [label, count] of [['Last', 2], ['First', 1], ['Search', 0]]) {
        await key('Space');
        await expect.poll(() => read(`document.querySelectorAll('.dx-item').length`)).toBe(count);
        await expect.poll(focused).toEqual({ label, visible: true });
        if (count === 2) await capture('after-delete');
      }
    } finally {
      try { if (run) await run.app.close(); }
      finally { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    }
  });
}

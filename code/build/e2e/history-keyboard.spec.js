'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchDexerion } = require('./app');
const { readSearchStatusAX } = require('./search-status-ax');
const { captureKeyboardState, keyboardPixelProbe } = require('./capture-keyboard-state');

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
      const enter = (type, repeat = false) => run.app.evaluate(({ webContents }, [url, type, repeat]) => {
        const wc = webContents.getAllWebContents().find(wc => wc.getURL() === url);
        wc.sendInputEvent({ type, keyCode: 'Enter', modifiers: repeat ? ['isautorepeat'] : [] });
      }, [url, type, repeat]);
      const focused = () => read(`(() => {
        const active=document.activeElement;
        const style=getComputedStyle(active);
        return {
          label:active.id==='q' ? 'Search' : active.closest('.dx-item')?.querySelector('b')?.textContent ?? '',
          visible:active.id==='q' ? style.boxShadow!=='none' : active.matches(':focus-visible')&&
            Math.round(parseFloat(style.outlineWidth)*devicePixelRatio)>=2&&style.outlineStyle!=='none',
        };
      })()`);
      const snapshot = `(() => {
        const rows=[...document.querySelectorAll('.dx-item')];
        const active=document.activeElement;
        return (${keyboardPixelProbe})(rows, 'b', {
          labels:rows.map(row=>row.querySelector('b').textContent),
          label:active.closest('.dx-item')?.querySelector('b')?.textContent,
          action:active.textContent,
          focused:document.hasFocus()&&active.matches(':focus-visible')&&getComputedStyle(active.closest('.actions')||active).opacity==='1',
        });
      })()`;
      const capture = (state, labels, label, absentTitle) => captureKeyboardState(run, info, {
        url, snapshot, name: `appearance-history-${theme}-${state}`, absentTitle,
        accept: observed => observed.focused && observed.action === 'Delete' && observed.label === label &&
          observed.labels.join('|') === labels.join('|'),
      });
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
      const before = await capture('before-delete', ['First', 'Middle', 'Last'], 'Middle');
      for (const [label, count] of [['Last', 2], ['First', 1], ['Search', 0]]) {
        if (count === 2) {
          // The next row really receives both trusted repeat keydowns, but
          // one held Enter owns just one deletion even after focus moves.
          await read(`window.historyRepeatFixture=[];document.addEventListener('keydown',e=>{
            if(e.key==='Enter')window.historyRepeatFixture.push([e.repeat,e.isTrusted]);
          },true)`);
          await enter('keyDown');
          await expect.poll(() => read("document.querySelectorAll('.dx-item').length")).toBe(2);
          await expect.poll(focused).toEqual({ label: 'Last', visible: true });
          await enter('keyDown', true);
          await enter('keyDown', true);
          await expect.poll(() => read('window.historyRepeatFixture')).toEqual([[false,true],[true,true],[true,true]]);
          await enter('keyUp');
        } else {
          // A separate press still explicitly deletes each selected row.
          await key('Space');
        }
        await expect.poll(() => read(`document.querySelectorAll('.dx-item').length`)).toBe(count);
        await expect.poll(focused).toEqual({ label, visible: true });
        if (count === 2 && before) await capture('after-delete', ['First', 'Last'], 'Last', before.titles[2]);
        else if (count === 2 && process.env.DEX_E2E_DESKTOP_PIXELS === '1') {
          info.annotations.push({ type: 'appearance-unverified', description: 'No matched History pair: the before frame could not be verified.' });
        }
      }
      await read(`(() => {
        const q=document.getElementById('q');
        q.value='no matches fixture';
        q.dispatchEvent(new Event('input'));
      })()`);
      await expect.poll(() => read(`document.querySelector('.dx-empty b')?.textContent`)).toBe('No matches');
      await expect.poll(() => readSearchStatusAX(run, url)).toEqual({
        live: 'polite', atomic: true, text: 'No matches',
      });
      await expect.poll(() => read(`document.activeElement.id`)).toBe('q');
    } finally {
      try { if (run) await run.app.close(); }
      finally { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    }
  });
}

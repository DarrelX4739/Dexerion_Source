'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { launchDexerion } = require('./app');
const { captureKeyboardState, keyboardPixelProbe } = require('./capture-keyboard-state');

for (const theme of ['dark', 'light']) {
  test(`Downloads keeps keyboard focus through real progress in ${theme} mode`, async ({}, info) => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-download-keys-'));
    const url = 'dexerion://downloads';
    const chunk = Buffer.alloc(64 * 1024, 97);
    const saves = path.join(profile, 'Downloads');
    fs.mkdirSync(saves);
    fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
      theme, downloadDir: saves, onboardingDecision: 'finished', restoreSession: false, welcomeDaily: false,
    }));
    let stream;
    const server = http.createServer((req, res) => {
      const slow = req.url === '/slow';
      const length = slow ? chunk.length * 8 : chunk.length;
      const range = slow && /^bytes=(\d+)-$/.exec(req.headers.range || '');
      const offset = range ? Number(range[1]) : 0;
      res.writeHead(range ? 206 : 200, {
        ...(range ? { 'Content-Range': `bytes ${offset}-${length - 1}/${length}` } : {}),
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${slow ? 'slow.txt' : 'finished.txt'}"`,
        'Content-Length': length - offset,
        ETag: '"dex-download-keyboard-fixture"', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
      });
      if (slow) { stream = res; res.write(chunk.subarray(0, length - offset)); } else res.end(chunk);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    let run;
    try {
      run = await launchDexerion({ profile, attempts: 2 });
      const invoke = (name, ...args) => run.win.evaluate(([n,a]) => window.dexerion.invoke(n, ...a), [name,args]);
      const read = source => run.app.evaluate(({ webContents }, [url, source]) =>
        webContents.getAllWebContents().find(wc => wc.getURL() === url)?.executeJavaScript(source) ?? null, [url, source]);
      const key = (keyCode, modifiers = []) => run.app.evaluate(({ webContents }, [url, keyCode, modifiers]) => {
        const wc = webContents.getAllWebContents().find(wc => wc.getURL() === url);
        wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
        wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
      }, [url, keyCode, modifiers]);
      const focusOf = () => read(`(() => {
        const active=document.activeElement;
        return [active.closest('.dl-row')?.querySelector('.dl-title')?.textContent ?? active.id,
          active.matches('button') ? active.textContent : '', active.matches(':focus-visible')];
      })()`);
      const state = (source, expected) => expect.poll(() => read(source)).toEqual(expected);
      const focused = (file, action, visible = true) => expect.poll(focusOf).toEqual([file, action, visible]);
      const getProgress = `Number(document.querySelector('.dl-row [role=progressbar]')?.getAttribute('aria-valuenow') ?? 0)`;
      const titles = ['slow.txt', 'finished.txt'];
      const capture = (phase, file, action) => captureKeyboardState(run, info, {
        url, name: `appearance-downloads-${theme}-${phase}`,
        snapshot: `(() => {
          const rows=[...document.querySelectorAll('.dl-row')];
          const active=document.activeElement;
          return (${keyboardPixelProbe})(rows, '.dl-title', {
            labels:rows.map(row=>row.querySelector('.dl-title').textContent),
            label:active.closest('.dl-row')?.querySelector('.dl-title')?.textContent,
            action:active.textContent, focused:document.hasFocus()&&active.matches(':focus-visible'),
          });
        })()`,
        accept: seen => seen.focused && seen.label === file && seen.action === action && seen.labels.join('|') === titles.join('|'),
      });
      await invoke('dex:start-download', base + '/finished');
      await state(`document.querySelector('.dl-row .st')?.textContent`, 'Complete');
      await invoke('dex:start-download', base + '/slow');
      await state(`[document.documentElement.dataset.theme, ...[...document.querySelectorAll('.dl-title')].map(n=>n.textContent)]`, [theme, ...titles]);
      await expect.poll(() => read(`[...document.querySelectorAll('.dl-row:first-child button')].some(b=>b.textContent==='Pause'&&!b.disabled)`)).toBe(true);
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

      await read(`document.querySelector('#download-filter').focus()`);
      await key('Tab');
      await focused('slow.txt', 'Pause');
      await capture('pause-before', 'slow.txt', 'Pause');
      let baseline = await read(getProgress);
      stream.write(chunk);
      await expect.poll(() => read(getProgress)).toBeGreaterThan(baseline);
      await focused('slow.txt', 'Pause');
      await capture('pause-after', 'slow.txt', 'Pause');

      for (let i = 0; i < 3; i++) await key('Tab');
      await focused('finished.txt', 'Open');
      await capture('open-before', 'finished.txt', 'Open');
      baseline = await read(getProgress);
      stream.write(chunk);
      await expect.poll(() => read(getProgress)).toBeGreaterThan(baseline);
      await focused('finished.txt', 'Open');
      await capture('open-after', 'finished.txt', 'Open');

      for (let i = 0; i < 3; i++) await key('Tab', ['shift']);
      await focused('slow.txt', 'Pause');
      const slowId = (await invoke('dex:downloads')).find(d => d.url === base + '/slow').id;
      // Change the transfer through the real pause handler while keeping the
      // current element enabled until the resulting IPC refresh paints it.
      expect(await invoke('dex:download-pause', slowId)).toBe(true);
      await state(`document.querySelector('.dl-row .st')?.textContent`, 'Paused');
      await focused('slow.txt', 'Resume');

      await read(`document.querySelector('#download-query').focus()`);
      expect(await invoke('dex:download-resume', slowId)).toBe(true);
      await state(`document.querySelector('.dl-row .st')?.textContent`, 'Downloading');
      await state(`[document.activeElement.id, document.hasFocus()]`, ['download-query', true]);
    } finally {
      if (stream) stream.destroy();
      try { if (run) await run.app.close(); }
      finally {
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    }
  });
}

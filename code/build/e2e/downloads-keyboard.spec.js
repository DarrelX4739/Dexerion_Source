'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { launchDexerion } = require('./app');
const { trustedViewEnter } = require('./trusted-view-input');
const { readSearchStatusAX } = require('./search-status-ax');
const { captureKeyboardState, keyboardPixelProbe } = require('./capture-keyboard-state');

// Existing test-only main-process seam (see agent-newtab.spec.js). The
// production read runs first, unchanged, and other senders always get it.
function armOwnedDownloadsReadFault({ BrowserWindow, ipcMain }, { ownerId, url }) {
  const channel = 'dex:downloads', handlers = ipcMain._invokeHandlers;
  const original = handlers?.get(channel), owner = BrowserWindow.fromId(ownerId);
  if (url !== 'dexerion://downloads' || !owner || typeof original !== 'function')
    throw new Error('No owned Downloads fault fixture');
  const views = owner.contentView.children.filter(v => v.getVisible() && v.webContents &&
    !v.webContents.isDestroyed() && v.webContents.getURL() === url);
  if (views.length !== 1) throw new Error('Expected one visible Downloads child');
  const view = views[0], wc = view.webContents, token = wc.mainFrame.frameToken;
  const live = () => !owner.isDestroyed() && owner.isVisible() && !wc.isDestroyed() &&
    owner.contentView.children.includes(view) && view.getVisible() && wc.getURL() === url &&
    wc.mainFrame.frameToken === token;
  let phase = 'reject', release;
  const counts = { rejected: 0, held: 0, unexpected: 0 };
  function wrapped(event, ...args) {
    const result = Reflect.apply(original, this, [event, ...args]);
    if (!live() || event.sender !== wc || event.senderFrame !== wc.mainFrame) return result;
    if (!Array.isArray(result)) throw new Error('Expected the original native Downloads list');
    if (phase === 'reject') {
      phase = 'failed';
      counts.rejected++;
      throw new Error('Owned Downloads read fault');
    }
    if (phase === 'retry') {
      phase = 'held';
      counts.held++;
      return new Promise(resolve => { release = () => resolve(result); });
    }
    counts.unexpected++;
    return result;
  }
  handlers.set(channel, wrapped);
  return {
    fault() { if (!live()) throw new Error('Downloads fixture changed'); wc.send('dex:downloads-updated'); },
    armRetry() { if (!live() || phase !== 'failed') throw new Error('Expected one owned read fault'); phase = 'retry'; },
    counts: () => ({ ...counts }),
    restore() {
      if (handlers.get(channel) === wrapped) handlers.set(channel, original);
      const finish = release;
      release = null;
      finish?.();
    },
  };
}

for (const theme of ['dark', 'light']) {
  test(`Downloads keeps keyboard focus through real progress in ${theme} mode`, async ({}, info) => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-download-keys-'));
    const url = 'dexerion://downloads';
    const step = 64 * 1024;
    const payload = Buffer.alloc(step * 8);
    for (let i = 0; i < 8; i++) payload.fill(65 + i, i * step, (i + 1) * step);
    const saves = path.join(profile, 'Downloads');
    fs.mkdirSync(saves);
    fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
      theme, downloadDir: saves, onboardingDecision: 'finished', restoreSession: false, welcomeDaily: false,
    }));
    let stream, sent = 0, target = step;
    const sendThrough = (end, close = false) => {
      target = end;
      if (!stream || stream.destroyed) return;
      const part = payload.subarray(sent, end);
      sent = end;
      if (close) stream.end(part);
      else if (part.length) stream.write(part);
    };
    const server = http.createServer((req, res) => {
      const slow = req.url === '/slow';
      const length = slow ? payload.length : step;
      const range = slow && /^bytes=(\d+)-$/.exec(req.headers.range || '');
      const offset = range ? Number(range[1]) : 0;
      if (offset >= length) { res.writeHead(416, { 'Content-Range': `bytes */${length}` }); res.end(); return; }
      res.writeHead(range ? 206 : 200, {
        ...(range ? { 'Content-Range': `bytes ${offset}-${length - 1}/${length}` } : {}),
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${slow ? 'slow.txt' : 'finished.txt'}"`,
        'Content-Length': length - offset,
        ETag: '"dex-download-keyboard-fixture"', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
      });
      if (!slow) { res.end(payload.subarray(0, step)); return; }
      stream = res;
      sent = offset;
      sendThrough(Math.max(target, offset), target === payload.length);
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
      sendThrough(2 * step);
      await expect.poll(() => read(getProgress)).toBeGreaterThan(baseline);
      await focused('slow.txt', 'Pause');
      await capture('pause-after', 'slow.txt', 'Pause');

      for (let i = 0; i < 3; i++) await key('Tab');
      await focused('finished.txt', 'Open');
      await capture('open-before', 'finished.txt', 'Open');
      baseline = await read(getProgress);
      sendThrough(3 * step);
      await expect.poll(() => read(getProgress)).toBeGreaterThan(baseline);
      await focused('finished.txt', 'Open');
      await capture('open-after', 'finished.txt', 'Open');

      for (let i = 0; i < 3; i++) await key('Tab', ['shift']);
      await focused('slow.txt', 'Pause');
      const record = async () => (await invoke('dex:downloads')).find(d => d.url === base + '/slow');
      await expect.poll(async () => (await record()).received).toBe(3 * step);
      await key('Space');
      await state(`document.querySelector('.dl-row .st')?.textContent`, 'Paused');
      await focused('slow.txt', 'Resume');
      await capture('paused', 'slow.txt', 'Resume');
      expect(await record()).toMatchObject({ received: 3 * step, state: 'paused', canResume: true });

      // Bytes offered while paused must not advance the native item. Observe
      // across more than one progress tick, then resume by keyboard.
      sendThrough(4 * step);
      for (let sample = 0; sample < 5; sample++) {
        await delay(250);
        expect(await record()).toMatchObject({ received: 3 * step, state: 'paused' });
      }
      await key('Space');
      await state(`document.querySelector('.dl-row .st')?.textContent`, 'Downloading');
      await focused('slow.txt', 'Pause');
      await expect.poll(async () => (await record()).received).toBe(4 * step);

      await test.step('A held Enter cannot activate Resume after Pause replaces its control', async () => {
        // The same owned loopback item has received four chunks and its
        // server is holding the rest. There is no new download or OS key.
        const original = await record();
        const enter = (phase, repeat = false) => run.app.evaluate(trustedViewEnter, { url, phase, repeat });
        const probe = 'window.__dexDownloadHold';
        const trace = () => read(probe + '?.events');
        await read(`(() => {
          const controller=new AbortController(), events=[];
          ${probe}={controller,events};
          const observe=event=>{
            if (event.type!=='click' && (event.key!=='Enter' || event.code!=='Enter')) return;
            const b=event.target.closest?.('button');
            events.push([event.type,event.repeat===true,event.isTrusted,
              b?.closest('.dl-row')?.querySelector('.dl-title')?.textContent,b?.textContent]);
          };
          for (const type of ['keydown','keyup','click'])
            document.addEventListener(type,observe,{capture:true,signal:controller.signal});
        })()`);
        const oneGesture = [
          ['keydown', false, true, 'slow.txt', 'Pause'],
          ['click', false, true, 'slow.txt', 'Pause'],
          ['keydown', true, true, 'slow.txt', 'Resume'],
          ['keyup', false, true, 'slow.txt', 'Resume'],
        ];
        try {
          let held = false, failure;
          try {
            await enter('down');
            held = true;
            await state("document.querySelector('.dl-row .st')?.textContent", 'Paused');
            await focused('slow.txt', 'Resume');
            // A still-pending IPC lock must not make the test pass by itself.
            await state("!document.activeElement.disabled && document.activeElement.getAttribute('aria-disabled')!=='true'", true);
            await enter('down', true);
          } catch (error) {
            failure = error;
            throw error;
          } finally {
            if (held) await enter('up').catch(error => { if (!failure) throw error; });
          }
          await expect.poll(trace).toEqual(oneGesture);
          expect(await record()).toMatchObject({ id: original.id, received: 4 * step, state: 'paused', canResume: true });
          await focused('slow.txt', 'Resume');

          await enter('press');
          await state("document.querySelector('.dl-row .st')?.textContent", 'Downloading');
          await focused('slow.txt', 'Pause');
          expect(await record()).toMatchObject({ id: original.id, received: 4 * step, state: 'progressing' });
          expect((await trace()).slice(oneGesture.length).filter(event => event[0] === 'click'))
            .toEqual([['click', false, true, 'slow.txt', 'Resume']]);
        } finally {
          const events=await read(`(() => {
            const witness=${probe};
            if (!witness) return [];
            witness.controller.abort(); delete ${probe};
            return witness.events;
          })()`).catch(()=>[]);
          await info.attach('downloads-held-enter-'+theme+'.json',
            {body:Buffer.from(JSON.stringify(events)),contentType:'application/json'});
        }
      });

      await read(`document.querySelector('#download-query').focus()`);
      sendThrough(payload.length, true);
      await state(`document.querySelector('.dl-row .st')?.textContent`, 'Complete');
      await state(`[document.activeElement.id, document.hasFocus()]`, ['download-query', true]);
      const completed = await record();
      expect(completed).toMatchObject({ received: payload.length, active: false, canResume: false });
      expect(fs.readFileSync(completed.path).equals(payload)).toBe(true);

      await read(`(() => {
        const q=document.getElementById('download-query');
        q.value='no matches fixture';
        q.dispatchEvent(new Event('input'));
      })()`);
      await state(`document.querySelector('.dx-empty b')?.textContent`, 'No downloads match');
      await expect.poll(() => readSearchStatusAX(run, url)).toEqual({
        live: 'polite', atomic: true, text: 'No downloads match',
      });
      await state(`[document.activeElement.id, document.hasFocus()]`, ['download-query', true]);

      await test.step('Downloads keeps Recovery through filter edits and accepts one explicit keyboard retry', async () => {
        // Both original loopback items have finished; no new transfer or
        // faulted production operation other than this one fixture read.
        const window = await run.app.browserWindow(run.win);
        let fault;
        try {
          const ownerId = await window.evaluate(owner => owner.id);
          fault = await run.app.evaluateHandle(armOwnedDownloadsReadFault, { ownerId, url });
          await fault.evaluate(f => f.fault());
          await state("document.querySelector('#list .dx-error > button')?.textContent", 'Try again');
          expect(await read(`(() => {
            const recovery=document.querySelector('#list .dx-error > button');
            const query=document.getElementById('download-query'), filter=document.getElementById('download-filter');
            query.value='slow'; query.dispatchEvent(new Event('input',{bubbles:true}));
            filter.value='completed'; filter.dispatchEvent(new Event('change',{bubbles:true}));
            const visible=Boolean(recovery.getClientRects().length);
            recovery.addEventListener('click',e=>{ window.__downloadsReadRetry=[e.isTrusted,e.detail]; },{once:true});
            return [visible,recovery===document.querySelector('#list .dx-error > button'),
              document.querySelectorAll('.dl-row').length,document.activeElement===query];
          })()`)).toEqual([true,true,0,true]);
          await key('Tab');
          await state("document.activeElement.id", 'download-filter');
          await key('Tab');
          await state("document.activeElement.matches('#list .dx-error > button')", true);
          await fault.evaluate(f => f.armRetry());
          await run.app.evaluate(trustedViewEnter, { url });
          await expect.poll(() => fault.evaluate(f => f.counts())).toEqual({rejected:1,held:1,unexpected:0});
          await state("window.__downloadsReadRetry", [true,0]);
          await state("[document.activeElement.id,document.hasFocus(),document.querySelectorAll('.dl-row').length]",
            ['download-query',true,0]);
          await key('Tab');
          await state("document.activeElement.id", 'download-filter');
          await fault.evaluate(f => f.restore());
          await state(`[document.querySelector('#list .dx-error')===null,
            [...document.querySelectorAll('.dl-title')].map(n=>n.textContent),
            document.querySelector('.dl-row .st')?.textContent,document.activeElement.id]`,
            [true,['slow.txt'],'Complete','download-filter']);
        } finally {
          try { if (fault) await fault.evaluate(f => f.restore()); }
          finally {
            await fault?.dispose();
            await window.dispose();
          }
        }
      });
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

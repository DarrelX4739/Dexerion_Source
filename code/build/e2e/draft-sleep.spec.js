'use strict';
// Real Electron tabs, shipping IPC sweep and throwaway profile. Only the
// workload's age and process metrics are synthetic, never the typed edit.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { _electron: electron, test, expect } = require('@playwright/test');

for (const mode of ['idle', 'pressure']) {
  test('tab sleep preserves native and silent drafts, but releases pristine controls: ' + mode, async () => {
    const server = http.createServer((req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      const label = new URL(req.url, 'http://localhost').pathname.slice(1);
      const pages = {
        typed: '<textarea id="field" maxlength="1"></textarea><script>' +
          'window.trustedKey=false;window.trustedInput=false;' +
          'const field=document.querySelector("#field");' +
          'field.addEventListener("keydown",e=>{if(e.isTrusted&&e.key.toLowerCase()==="x")window.trustedKey=true});' +
          'field.addEventListener("input",e=>{if(e.isTrusted)window.trustedInput=true});</script>',
        seeded: '<textarea id="field"></textarea><script>field.value="locally seeded"</script>',
        pristine: '<input value="default"><textarea></textarea>',
        nested: '<iframe srcdoc="<textarea>nested</textarea>"></iframe>',
        selected: '<p>foreground</p>',
      };
      if (!(label in pages)) { res.statusCode = 404; return res.end(); }
      res.end('<!doctype html><title>draft-fixture-' + label + '</title>' + pages[label]);
    });
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-draft-sleep-'));
    const build = path.resolve(__dirname, '..');
    let app;
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const origin = 'http://127.0.0.1:' + server.address().port;
      fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
        welcomeDaily:false, restoreSession:false, memorySaver:mode === 'pressure', memoryCapMB:1024,
      }));
      app = await electron.launch({ cwd: build, executablePath: require('electron'), chromiumSandbox: true,
        args: ['.', '--user-data-dir=' + profile], env: { ...process.env, DEX_AI_TEST: '1', NODE_PATH: [
          path.join(build, 'node_modules'), process.env.NODE_PATH || ''].filter(Boolean).join(path.delimiter) },
        timeout: 45000 });
      const win = await app.firstWindow();
      await win.waitForURL(url => url.protocol === 'file:' && url.pathname.endsWith('/shell.html'),
        { waitUntil: 'domcontentloaded' });
      const shellUrl = win.url();
      const invoke = (ch, ...args) => win.evaluate(([ch, args]) => window.dexerion.invoke(ch, ...args), [ch, args]);
      const state = () => invoke('dex:get-state');
      const ids = {};
      for (const name of ['typed', 'seeded', 'pristine', 'nested', 'selected']) {
        ids[name] = await invoke('dex:new-tab', origin + '/' + name, false);
        await expect.poll(async () => {
          const t = (await state()).tabs.find(t => t.id === ids[name]);
          return t && t.title === 'draft-fixture-' + name && !t.loading;
        }).toBe(true);
        if (name === 'typed') {
          // sendInputEvent requires the actual owning window to have focus.
          // Focus can lag a fresh launch (especially the second Windows case).
          // Retry only while the fixture is empty and affirm BOTH trusted events.
          let retries = 0;
          await expect.poll(async () => {
            // Main knows the exact BrowserWindow hosting our trusted shell.
            // Restore/show it before activation; restoring a hidden window can
            // reattach a different tab. Re-activate only this target.
            const owner = await app.evaluate(({ BrowserWindow }, url) => {
              const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === url);
              if (!win) return null;
              if (win.isMinimized()) win.restore();
              if (!win.isVisible()) win.show();
              if (!win.isFocused()) win.focus();
              return win.id;
            }, shellUrl);
            if (owner === null) return 'desktop shell window not found';
            await invoke('dex:activate-tab', ids.typed);
            const active = await state();
            if (active.active !== ids.typed) return { stage: 'waiting for active tab', active: active.active };
            return app.evaluate(async ({ BrowserWindow, webContents }, { owner, url, allowTargetedKeys }) => {
              const wc = webContents.getAllWebContents().find(w => w.getURL() === url);
              const window = BrowserWindow.fromId(owner);
              if (!wc || !window) return 'active fixture or shell WebContents not found';
              const attached = view => view?.webContents?.id === wc.id || (view?.children ?? []).some(attached);
              const attachedToShell = attached(window.contentView);
              const status = () => wc.executeJavaScript(`(() => {
                const field = document.querySelector('#field');
                return { ready: document.readyState === 'complete', visible: document.visibilityState === 'visible',
                  fieldFocused: document.activeElement === field, focused: document.hasFocus(),
                  length: field.value.length, value: field.value,
                  trustedKey: globalThis.trustedKey, trustedInput: globalThis.trustedInput };
              })()`);
              const check = s => s.value === 'x' && s.trustedKey && s.trustedInput;
              let s = await status();
              if (check(s)) return 'trusted key and input observed';
              if (!s.ready || s.length) return { stage: 'fixture not ready or already typed', ...s };
              if (attachedToShell) wc.focus();
              await wc.executeJavaScript("document.querySelector('#field').focus()");
              s = await status();
              if (check(s)) return 'trusted key and input observed';
              if (s.length || !s.visible || !s.fieldFocused) {
                return { stage: 'waiting for visible fixture focus', attachedToShell, ...s };
              }
              if (attachedToShell && window.isFocused() && s.focused) {
                wc.sendInputEvent({ type:'keyDown', keyCode:'X' });
                wc.sendInputEvent({ type:'char', keyCode:'x' });
                wc.sendInputEvent({ type:'keyUp', keyCode:'X' });
              } else if (allowTargetedKeys) {
                // Linux WMs can decline foreground focus. Chromium keyboard
                // dispatch explicitly targets the existing selected, visible
                // tab; it still has to deliver trusted events and a real edit.
                const session = wc.debugger;
                let attachedHere = false;
                try {
                  // A listener can already own the debugger on this disposable
                  // fixture. Dispatch to the same exact WebContents and never
                  // detach an existing session that this helper didn't open.
                  if (!session.isAttached()) {
                    session.attach('1.3');
                    attachedHere = true;
                  }
                  const key = { key: 'x', code: 'KeyX', windowsVirtualKeyCode: 88 };
                  await session.sendCommand('Input.dispatchKeyEvent', { ...key, type: 'keyDown', text: 'x', unmodifiedText: 'x' });
                  await session.sendCommand('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
                } catch (error) {
                  return { stage: 'waiting for targeted fixture keyboard', error: String(error?.message || error) };
                } finally {
                  if (attachedHere && session.isAttached()) session.detach();
                }
              } else {
                return { stage: 'waiting for native window focus', attachedToShell, windowFocused: window.isFocused(), ...s };
              }
              s = await status();
              return check(s) ? 'trusted key and input observed' : { stage: 'waiting for native edit', attachedToShell, ...s };
            }, { owner, url: origin+'/typed', allowTargetedKeys: process.platform === 'linux' && ++retries >= 4 });
          }, { timeout: 12000, intervals: [150, 300, 500] }).toBe('trusted key and input observed');
        }
      }
      if (mode === 'pressure') {
        // Simulate an over-budget process report in this disposable app
        // only. 90s is above the 60s pressure floor and below the
        // 180s stock idle cutoff for this explicit test sweep.
        await app.evaluate(({ app }) => {
          const real = app.getAppMetrics.bind(app);
          app.getAppMetrics = () => real().map(p => ({ ...p, memory: { ...p.memory, workingSetSize: 3 * 1024 * 1024 } }));
        });
      }
      await invoke('dex:debloat-set-idle', { ageMs: mode === 'idle' ? 30*60*1000 : 90*1000 });
      await invoke('dex:debloat-sweep');
      const statuses = (await state()).tabs;
      for (const [name, id] of Object.entries(ids)) {
        expect(Boolean(statuses.find(t => t.id === id)?.sleeping), name).toBe(name === 'pristine');
      }
      for (const [name, expected] of [['typed','x'], ['seeded','locally seeded']]) {
        await invoke('dex:activate-tab', ids[name]);
        expect(await app.evaluate(({ webContents }, url) => webContents.getAllWebContents()
          .find(w => w.getURL() === url).executeJavaScript('document.querySelector("#field").value'), origin+'/'+name)).toBe(expected);
      }
    } finally {
      if (app) await app.close().catch(() => {});
      if (server.listening) await new Promise(resolve => server.close(resolve));
      fs.rmSync(profile, { recursive: true, force: true });
    }
  });
}

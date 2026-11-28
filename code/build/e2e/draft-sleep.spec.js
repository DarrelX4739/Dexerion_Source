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
        typed: '<textarea id="field"></textarea><script>window.trustedInput=false;field.oninput=e=>window.trustedInput=e.isTrusted</script>',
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
        args: ['.', '--user-data-dir=' + profile], env: { ...process.env, NODE_PATH: [
          path.join(build, 'node_modules'), process.env.NODE_PATH || ''].filter(Boolean).join(path.delimiter) },
        timeout: 45000 });
      const win = await app.firstWindow();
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
          await app.evaluate(async ({ webContents }, url) => {
            const wc = webContents.getAllWebContents().find(w => w.getURL() === url);
            wc.focus();
            await wc.executeJavaScript("document.querySelector('#field').focus()");
            wc.sendInputEvent({ type:'keyDown', keyCode:'X' });
            wc.sendInputEvent({ type:'char', keyCode:'x' });
            wc.sendInputEvent({ type:'keyUp', keyCode:'X' });
          }, origin + '/typed');
          await expect.poll(() => app.evaluate(({ webContents }, url) =>
            webContents.getAllWebContents().find(w => w.getURL() === url)
              .executeJavaScript('window.trustedInput && document.querySelector("#field").value === "x"'), origin+'/typed')).toBe(true);
        }
      }
      if (mode === 'pressure') {
        // Simulate an over-budget process report in this disposable app
        // only. Age is ABOVE the 60s pressure floor but BELOW 5m idle cutoff.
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

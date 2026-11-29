'use strict';
// Isolated hosted Linux fixture only. Attach to the exact installed app's
// ephemeral loopback Inspector. Use real Electron quit/relaunch and replace
// only installer I/O/consent; no production test hook or release network.
const assert = require('node:assert/strict');
const path = require('node:path');
assert.equal(process.platform, 'linux');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert(['refs/heads/mock', 'refs/heads/S1', 'refs/heads/s1-github-update-rehearsal'].includes(process.env.GITHUB_REF));
const [, , mode, target, image, profile, proof] = process.argv;
assert(['exercise', 'verify'].includes(mode));
for (const file of [image, profile, ...(mode === 'exercise' ? [proof] : [])]) {
  const rel = path.relative(process.env.RUNNER_TEMP, file);
  assert(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}
async function attach() {
  let endpoint = target;
  if (mode === 'verify') {
    assert.match(target, /^[1-9]\d{0,4}$/);
    assert.match(proof, /^[1-9]\d*$/);
    const response = await fetch('http://127.0.0.1:' + target + '/json/list', {signal:AbortSignal.timeout(3000)});
    assert(response.ok);
    const candidates = await response.json();
    endpoint = candidates[0]?.webSocketDebuggerUrl;
    assert.equal(new URL(endpoint).port, target);
  }
  assert.match(endpoint, /^ws:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/[a-f0-9-]+$/);
  const ws = new WebSocket(endpoint);
  const timeout = setTimeout(() => { console.error('Installed relaunch fixture timed out.'); process.exit(1); }, 10000);
  ws.addEventListener('error', () => { throw Error('Cannot reach the isolated browser inspector'); });
  ws.addEventListener('open', () => {
    const exercise = async (image, profile, receipt) => {
      const fromMain = process.mainModule.require.bind(process.mainModule);
      const { app, BrowserWindow } = fromMain('electron');
      const fs = fromMain('node:fs/promises');
      const path = fromMain('node:path');
      const { createUpdater } = fromMain('./src/main/updater');
      if (!app.isPackaged || !app.isReady() || process.env.APPIMAGE !== image || app.getPath('userData') !== profile) {
        throw Error('Expected the real installed browser and disposable profile');
      }
      const windows = BrowserWindow.getAllWindows();
      const win = windows.find(w => w.isVisible() && !w.isDestroyed());
      if (!win) throw Error('Packaged browser did not open its real window');
      const info = fromMain('./update-build-info.json');
      const record = async data => fs.appendFile(receipt, JSON.stringify(data) + '\n');
      const host = new Proxy(app, {
        get(target, key) {
          if (key === 'relaunch') return options => {
            // Fail deterministically if Electron was asked for the ephemeral
            // inner binary, even if it happens to survive the extraction race.
            if (options?.execPath !== image || JSON.stringify(options?.args) !== JSON.stringify(process.argv.slice(1))) {
              throw Error('AppImage recovery did not select the original outer launcher and arguments');
            }
            return target.relaunch(options);
          };
          const value = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const updater = createUpdater({
        app:host, info, profile:{data:{settings:{}}},
        dialog:{showMessageBox:async options => record({message:options.message})},
        check:async () => ({}),
        openPrompt:async () => ({consent:Promise.resolve(true), signal:new AbortController().signal,
          close(){}, progress(){}, error(){}}),
        // Stage a private directory with an intentionally missing executable
        // so the real native child-process adapter gets an ENOENT rejection.
        download:async (_update, base) => {
          const dir = await fs.mkdtemp(path.join(base,'dexerion-update-'));
          return {dir,file:path.join(dir,'missing-fixture-setup.run')};
        },
      });
      await record({pid:process.pid});
      setTimeout(async () => {
        try {
          const result = await updater.checkAndOffer(win,true);
          if (result.state !== 'restarting') await record({unexpected:result.state});
        } catch (error) { await record({error:error.message}); }
      }, 200);
      return 'armed';
    };
    const verify = (image, profile, pid) => {
      const fromMain = process.mainModule.require.bind(process.mainModule);
      const {app, BrowserWindow} = fromMain('electron');
      const flags = ['no-sandbox','disable-seccomp-filter-sandbox','disable-namespace-sandbox','disable-setuid-sandbox'];
      if (process.pid !== Number(pid) || !app.isPackaged || !app.isReady() ||
          !process.execPath.endsWith('/dexerion-bin') || process.env.APPIMAGE !== image ||
          app.getPath('userData') !== profile || !process.argv.includes('--user-data-dir='+profile) ||
          flags.some(flag => app.commandLine.hasSwitch(flag)) ||
          !BrowserWindow.getAllWindows().some(w => w.isVisible() && !w.isDestroyed())) {
        throw Error('Relaunched process failed identity, profile or Chromium sandbox check');
      }
      return 'verified';
    };
    const fn = mode === 'verify' ? verify : exercise;
    const expression = '(' + fn.toString() + ')(' + [image, profile, proof].map(x=>JSON.stringify(x)).join(',') + ')';
    ws.send(JSON.stringify({id:1, method:'Runtime.evaluate', params:{expression, awaitPromise:true, returnByValue:true}}));
  });
  ws.addEventListener('message', event => {
    const answer = JSON.parse(event.data);
    if (answer.id !== 1) return;
    assert.equal(answer.result?.result?.value, mode === 'verify' ? 'verified' : 'armed', JSON.stringify(answer));
    if (mode === 'verify') console.log('Relaunched process verified executable, installed image, original profile and Chromium sandbox.');
    clearTimeout(timeout);
    ws.close();
  });
}
attach().catch(error => { console.error(error); process.exitCode=1; });

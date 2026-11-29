'use strict';
// Use Electron's real, pinned window shutdown and synthetic update I/O.
// Do not contact a release feed, run any installer, or touch a real profile.
const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function withQuitFixture(check) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dexerion-quit-ownership-'));
  const buildDir = path.join(__dirname, '..');
  const updaterPath = path.resolve(buildDir, '../code/src/main/updater.js');
  const fixture = path.join(root, 'main.cjs');
  await fs.writeFile(fixture, `
    const { app, BrowserWindow } = require('electron');
    const fs = require('node:fs');
    const path = require('node:path');
    const { generateKeyPairSync } = require('node:crypto');
    const { createUpdater } = require(${JSON.stringify(updaterPath)});
    app.whenReady().then(async () => {
      const root = app.getPath('userData');
      const win = new BrowserWindow({webPreferences:{sandbox:true}});
      const trace = name => fs.appendFileSync(path.join(root, 'trace'), name+'\\n');
      app.on('before-quit', () => trace('before-quit'));
      win.webContents.on('will-prevent-unload', () => trace('veto'));
      const host = {
        isPackaged: true, getPath: app.getPath.bind(app),
        on: app.on.bind(app), once: app.once.bind(app), removeListener: app.removeListener.bind(app),
        quit: app.quit.bind(app),
      };
      const {publicKey} = generateKeyPairSync('ed25519');
      const updater = createUpdater({
        app:host, platform:'win32-x64', profile:{data:{settings:{}}},
        info:{build:1,source:'1'.repeat(40),publicKey:publicKey.export({type:'spki',format:'pem'})},
        check:async () => ({}),
        openPrompt:async () => ({
          consent:Promise.resolve(true), signal:new AbortController().signal,
          close(){}, progress(){}, error(){ trace('error'); },
        }),
        download:async (_update, base) => ({dir:fs.mkdtempSync(path.join(base, 'dexerion-update-'))}),
        launch:async () => {
          if (process.argv.includes('--dexerion-test-hold-spawn')) {
            trace('installer-spawn-requested');
            await new Promise(resolve => { globalThis.acceptSpawn = resolve; });
          }
          trace('installer-launched');
        },
      });
      globalThis.tryUpdate = () => updater.checkAndOffer(win,true);
      await win.loadURL('data:text/html,'+encodeURIComponent(
        '<label>Unsaved form <input id="draft"></label><script>draft.oninput=()=>{' +
        'window.onbeforeunload=e=>{e.preventDefault();e.returnValue="Unsaved changes";};};</script>'
      ));
    });
  `);
  async function launch(slot, holdSpawn = false) {
    const profile = path.join(root, slot);
    const app = await electron.launch({
      cwd: buildDir, executablePath: require('electron'), chromiumSandbox: true,
      args: [fixture, '--user-data-dir=' + profile, ...(holdSpawn ? ['--dexerion-test-hold-spawn'] : [])], timeout: 45000,
    });
    const read = async () => {
      try { return (await fs.readFile(path.join(profile,'trace'),'utf8')).trim().split('\n'); }
      catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    };
    return { app, read };
  }
  try { await check(launch); }
  finally { await fs.rm(root,{recursive:true,force:true,maxRetries:6}); }
}

test('an update restart does not carry over past a vetoed Electron quit', async () => {
  test.setTimeout(110000);
  await withQuitFixture(async launch => {
    const canceled = await launch('canceled');
    try {
      const page = await canceled.app.firstWindow();
      await page.locator('#draft').click();
      await page.keyboard.type('an unsaved edit');
      await expect(page.locator('#draft')).toHaveValue('an unsaved edit');
      expect(await canceled.app.evaluate(() => globalThis.tryUpdate())).toEqual({state:'restarting'});
      await expect.poll(canceled.read).toEqual(['before-quit','veto']);
      await expect(page.locator('#draft')).toHaveValue('an unsaved edit');
      await page.evaluate(() => { window.onbeforeunload = null; });
      // The next ordinary quit is a new lifecycle event, not update consent.
      const closed = canceled.app.waitForEvent('close');
      await canceled.app.evaluate(({app}) => { setTimeout(() => app.quit(),50); });
      await closed;
      expect(await canceled.read()).toEqual(['before-quit','veto','before-quit']);
    } finally { await canceled.app.close().catch(() => {}); }

    const allowed = await launch('allowed');
    try {
      await (await allowed.app.firstWindow()).locator('#draft').waitFor();
      const closed = allowed.app.waitForEvent('close');
      await allowed.app.evaluate(() => { setTimeout(() => void globalThis.tryUpdate(),50); });
      await closed;
      expect(await allowed.read()).toEqual(['before-quit','installer-launched','before-quit']);
    } finally { await allowed.app.close().catch(() => {}); }
  });
});

test('rapid Electron quits wait for one verified installer spawn', async () => {
  test.setTimeout(65000);
  await withQuitFixture(async launch => {
    const held = await launch('held', true);
    try {
      await (await held.app.firstWindow()).locator('#draft').waitFor();
      expect(await held.app.evaluate(() => globalThis.tryUpdate())).toEqual({state:'restarting'});
      await expect.poll(held.read).toEqual(['before-quit','installer-spawn-requested']);
      await held.app.evaluate(({app}) => { app.quit(); app.quit(); });
      await expect.poll(held.read).toEqual(['before-quit','installer-spawn-requested','before-quit','before-quit']);

      const closed = held.app.waitForEvent('close');
      // Reply to the control RPC before the held spawn is accepted and Electron exits.
      await held.app.evaluate(() => { setTimeout(() => globalThis.acceptSpawn(),50); });
      await closed;
      expect(await held.read()).toEqual([
        'before-quit','installer-spawn-requested','before-quit','before-quit','installer-launched','before-quit',
      ]);
    } finally {
      // Release the synthetic child before teardown if an assertion failed mid-handoff.
      await held.app.evaluate(() => { setTimeout(() => globalThis.acceptSpawn?.(),50); }).catch(() => {});
      await held.app.close().catch(() => {});
    }
  });
});

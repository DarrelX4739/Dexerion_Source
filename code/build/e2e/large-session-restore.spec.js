'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

test('96 saved tabs survive startup and restart without creating background views', async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'dex-large-session-'));
  const hits = [];
  const server = http.createServer((req, res) => {
    if (/^\/item-\d+$/.test(req.url)) hits.push(req.url);
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end('<title>Local restore fixture</title>');
  });
  let run;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const url = n => 'http://127.0.0.1:' + server.address().port + '/item-' + n;
    const tabs = Array.from({ length: 96 }, (_, i) => ({
      url: url(i), title: 'Item ' + i, ...(i >= 92 ? { groupId: 'fixture-group' } : {}),
    }));
    const sessionPath = path.join(profile, 'tabs.json');
    await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ restoreSession: true, welcomeDaily: false }));
    await fs.writeFile(sessionPath, JSON.stringify({ windows: [{
      accountId: 'default', activeIndex: 95, tabs, groups: [{ id: 'fixture-group', name: 'Reading', color: 'blue' }],
    }] }));
    const launch = () => launchDexerion({ attempts: 2, profile, chromiumSandbox: true });
    const state = () => run.win.evaluate(() => window.dexerion.invoke('dex:get-state'));
    async function verifyRestore() {
      await expect.poll(async () => {
        const s = await state();
        return s.tabs.find(tab => tab.id === s.active)?.url;
      }, { timeout: 6000 }).toBe(url(95));
      const s = await state();
      expect(s.tabs.map(tab => tab.url)).toEqual(tabs.map(tab => tab.url));
      expect(s.tabs.filter(tab => tab.groupId === 'fixture-group').map(tab => tab.url)).toEqual(tabs.slice(92).map(tab => tab.url));
      await expect.poll(() => run.app.evaluate(({ BrowserWindow, webContents }, active) => {
        const all = webContents.getAllWebContents();
        const page = all.find(w => w.getURL() === active);
        if (!page) return [];
        const shellIds = new Set(BrowserWindow.getAllWindows().map(win => win.webContents.id));
        return all.filter(w => w.getType() === page.getType() && !shellIds.has(w.id)).map(w => w.getURL());
      }, url(95))).toEqual([url(95)]);
      expect(hits).toEqual(['/item-95']);
    }
    run = await launch();
    await verifyRestore();
    await run.app.close();
    run = undefined;
    const saved = JSON.parse(await fs.readFile(sessionPath, 'utf8')).windows[0];
    expect(saved.tabs.map(tab => tab.url)).toEqual(tabs.map(tab => tab.url));
    expect(saved.tabs[saved.activeIndex].url).toBe(url(95));
    hits.length = 0;
    run = await launch();
    await verifyRestore();
    const next = (await state()).tabs[62];
    await run.win.evaluate(id => window.dexerion.invoke('dex:activate-tab', id), next.id);
    await expect.poll(() => hits.slice()).toEqual(['/item-95', '/item-62']);
  } finally {
    try { if (run) await run.app.close(); }
    finally {
      await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
      server.closeAllConnections();
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
  }
});

// Serialized by ElectronApplication.evaluate; uses only the main-process
// BrowserWindow input. Native teardown can invalidate a sampled wrapper.
function countLiveShellWindows({BrowserWindow}) {
  let count=0;
  for (const win of BrowserWindow.getAllWindows()) {
    let contents;
    try {
      if (win.isDestroyed()) continue;
      contents=win.webContents;
      if (win.isDestroyed() || contents?.isDestroyed()) continue;
      const url=contents.getURL();
      if (!win.isDestroyed() && !contents.isDestroyed() && url.includes('/shell.html')) count++;
    } catch (error) {
      if (error?.message!=='Object has been destroyed' ||
          !(win.isDestroyed() || contents?.isDestroyed())) throw error;
    }
  }
  return count;
}

test('startup keeps eleven saved windows without launching more than ten at once', async () => {
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'dex-window-overflow-'));
  const sessionPath=path.join(profile,'tabs.json');
  const targets=Array.from({length:11},(_,i)=>'dexerion://newtab?restore-window='+i);
  let run;
  const launch=()=>launchDexerion({profile,attempts:2,chromiumSandbox:true});
  const read=()=>fs.readFile(sessionPath,'utf8').then(JSON.parse);
  async function shellCount() {
    return run.app.evaluate(countLiveShellWindows);
  }
  try {
    await fs.writeFile(path.join(profile,'settings.json'),JSON.stringify({welcomeDaily:false}));
    await fs.writeFile(sessionPath,JSON.stringify({windows:targets.map(url=>({
      accountId:'default',activeIndex:0,tabs:[{url,title:'Saved window fixture'}],
    }))}));
    run=await launch();
    await expect.poll(shellCount).toBe(10);
    await run.app.close();
    run=null;
    const afterQuit=(await read()).windows;
    expect(afterQuit.map(w=>w.tabs[0]?.url)).toEqual(targets);

    run=await launch();
    await expect.poll(shellCount).toBe(10);
    // A deliberate close exhausts the normal grace while other windows
    // remain open. The extra saved window becomes eligible on next start.
    await run.win.close();
    await expect.poll(shellCount).toBe(9);
    await expect.poll(async()=>(await read()).windows.length,{timeout:14000}).toBe(10);
    expect((await read()).windows.at(-1).tabs[0]?.url).toBe(targets.at(-1));
    await run.app.close();
    run=null;

    run=await launch();
    await expect.poll(shellCount).toBe(10);
    await expect.poll(()=>run.app.evaluate(({webContents},url)=>webContents.getAllWebContents()
      .some(w=>!w.isDestroyed()&&w.getURL()===url),targets.at(-1))).toBe(true);
  } finally {
    try { await run?.app.close(); }
    finally { await fs.rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:200}); }
  }
});

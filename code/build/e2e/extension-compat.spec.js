'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');

test('MV3 manager reload, disable, repair and popup-to-worker settings round trip', async () => {
  // No store, remote host permission, preinstalled extensions or real profile.
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-e2e-extension-src-'));
  const manifest = JSON.stringify({ name: 'Dex local fixture', version: '1.0', manifest_version: 3,
    permissions: ['storage'], background: { service_worker: 'worker.js' },
    action: { default_popup: 'popup.html' } });
  const manifestFile = path.join(source, 'manifest.json');
  let app, profile;
  try {
    fs.writeFileSync(manifestFile, manifest);
    fs.writeFileSync(path.join(source, 'worker.js'), `
      chrome.runtime.onMessage.addListener((message, _sender, reply) => {
        if (message !== 'increment') return;
        chrome.storage.local.get({ count: 0 }).then(({ count }) =>
          chrome.storage.local.set({ count: count + 1 }).then(() => reply(count + 1))
        ).catch(e => reply(String(e)));
        return true;
      });
    `);
    fs.writeFileSync(path.join(source, 'popup.html'),
      '<!doctype html><meta charset="utf-8"><output id="roundtrip">waiting</output><script src="popup.js"></script>');
    fs.writeFileSync(path.join(source, 'popup.js'), `
      chrome.runtime.sendMessage('increment').then(result =>
        document.getElementById('roundtrip').textContent = String(result)
      ).catch(e => document.getElementById('roundtrip').textContent = String(e));
    `);
    const launched = await launchDexerion({ attempts: 1 });
    ({ app, profile } = launched);
    const { win } = launched;
    // Substitute ONLY the OS picker selection. All subsequent actions pass
    // through real internal-page buttons, IPC, Electron and extension code.
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, source);
    await win.evaluate(() => window.dexerion.invoke('dex:new-tab', 'dexerion://extensions'));
    const ui = expression => app.evaluate(async ({ webContents }, expression) => {
      const wc = webContents.getAllWebContents().find(w => /^dexerion:\/\/extensions(?:\/|$)/.test(w.getURL()));
      return wc ? wc.executeJavaScript(expression) : null;
    }, expression);
    await expect.poll(() => ui("!!document.getElementById('load')")).toBe(true);
    await ui("document.getElementById('load').click()");
    await expect.poll(() => ui("document.querySelector('.ext h3 span')?.textContent")).toBe('Dex local fixture');
    const [row] = await win.evaluate(() => window.dexerion.invoke('dex:ext-list'));
    const { id } = row;
    expect(id).toMatch(/^[a-p]{32}$/);
    const nativeLoaded = () => app.evaluate(({ session }, id) =>
      Boolean(session.defaultSession.extensions.getExtension(id)), id);
    const click = async label => {
      await ui(`(() => {
        const btn = Array.from(document.querySelectorAll('.acts button')).find(b => b.textContent === ${JSON.stringify(label)});
        if (!btn) throw new Error('Missing extension action');
        window.previousAction = btn;
        btn.click();
      })()`);
      if (label !== 'Popup') await expect.poll(() => ui('!window.previousAction.isConnected')).toBe(true);
    };
    const popupRoundTrip = async expected => {
      await click('Popup');
      await expect.poll(() => app.evaluate(async ({ webContents }, id) => {
        const wc = webContents.getAllWebContents().find(w => w.getURL() === 'chrome-extension://' + id + '/popup.html');
        return wc ? wc.executeJavaScript("document.getElementById('roundtrip')?.textContent || ''") : '';
      }, id), { timeout: 20000 }).toBe(String(expected));
      await app.evaluate(({ BrowserWindow }, id) => {
        const pop = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === 'chrome-extension://' + id + '/popup.html');
        if (pop) pop.close();
      }, id);
    };
    await popupRoundTrip(1);
    await click('Disable');
    expect(await nativeLoaded()).toBe(false);
    await click('Reload');
    expect(await nativeLoaded()).toBe(false);
    await click('Enable');
    expect(await nativeLoaded()).toBe(true);
    fs.writeFileSync(manifestFile, '{');
    await click('Reload');
    await expect.poll(() => ui("document.querySelector('.err')?.textContent || ''")).toMatch(/Error:/);
    expect(await nativeLoaded()).toBe(false);
    const [broken] = await win.evaluate(() => window.dexerion.invoke('dex:ext-list'));
    expect(broken.id).toBe(id);
    fs.writeFileSync(manifestFile, manifest);
    await click('Reload');
    expect(await nativeLoaded()).toBe(true);
    expect(await ui("!!document.querySelector('.err')")).toBe(false);
    await popupRoundTrip(2);
  } finally {
    if (app) await app.close();
    if (profile) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

test('Extensions can install a mixed-case, wrapped local CRX into the real MV3 runtime', async () => {
  const packaged=process.env.DEX_E2E_PACKAGED_EXECUTABLE;
  if (packaged && (process.platform!=='win32' || process.env.GITHUB_ACTIONS!=='true' ||
      process.env.RUNNER_ENVIRONMENT!=='github-hosted')) throw new Error('Requires the disposable hosted Windows package');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dex-local-crx-native-'));
  const file=path.join(dir,'fixture.CrX');
  const zip=new (require('adm-zip'))();
  zip.addFile('fixture/manifest.json',Buffer.from(JSON.stringify({
    name:'Dex local archive fixture',version:'1.0',manifest_version:3,action:{default_title:'Synthetic fixture'},
  })));
  const header=Buffer.alloc(12);
  header.write('Cr24');
  header.writeUInt32LE(3,4);
  fs.writeFileSync(file,Buffer.concat([header,zip.toBuffer()]));
  let run,profile;
  const boot=async()=>{
    if(packaged) {
      // Fail closed before each boot: never make this fixture check the live feed.
      const saved=JSON.parse(fs.readFileSync(path.join(profile,'settings.json'),'utf8'));
      expect(saved.autoUpdate).toBe(false);
    }
    run=await launchDexerion({profile,attempts:2,chromiumSandbox:true});
    if(!packaged) { profile=run.profile; return; }
    const identity=await run.app.evaluate(({app})=>({
      exe:app.getPath('exe'), appPath:app.getAppPath(), userData:app.getPath('userData'),
      packaged:app.isPackaged, noSandbox:app.commandLine.hasSwitch('no-sandbox'),
    }));
    expect(identity).toMatchObject({packaged:true,noSandbox:false});
    const canonical=value=>path.resolve(value).toLowerCase();
    expect(canonical(identity.exe)).toBe(canonical(packaged));
    expect(canonical(identity.appPath)).toBe(canonical(path.join(path.dirname(packaged),'resources','app.asar')));
    expect(canonical(identity.userData)).toBe(canonical(profile));
  };
  try {
    if(packaged) {
      profile=fs.mkdtempSync(path.join(os.tmpdir(),'dex-local-crx-packaged-'));
      fs.writeFileSync(path.join(profile,'settings.json'),JSON.stringify({
        autoUpdate:false,welcomeDaily:false,whatsNewSeenVersion:'999.0.0',
      }),{flag:'wx'});
    }
    await boot();
    await run.app.evaluate(({dialog},filename)=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[filename]});
    },file);
    const invoke=(channel,...args)=>run.win.evaluate(([name,data])=>window.dexerion.invoke(name,...data),[channel,args]);
    await invoke('dex:new-tab','dexerion://extensions',false);
    const view=source=>run.app.evaluate(({webContents},source)=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL()==='dexerion://extensions');
      return wc?.executeJavaScript(source);
    },source);
    await expect.poll(()=>view("typeof document.getElementById('fromfile')?.onclick==='function'")).toBe(true);
    await view("document.getElementById('fromfile').click()");
    await expect.poll(()=>view("document.querySelector('.ext h3 span')?.textContent")).toBe('Dex local archive fixture');
    const [row]=await invoke('dex:ext-list');
    expect(row).toMatchObject({name:'Dex local archive fixture',enabled:true,unpacked:false});
    expect(row.id).toMatch(/^[a-p]{32}$/);
    const runtimeId=()=>run.app.evaluate(({session},id)=>
      session.defaultSession.extensions.getExtension(id)?.id??null,row.id);
    await expect.poll(runtimeId).toBe(row.id);
    await run.app.close();
    run=null;
    await boot();
    await expect.poll(()=>invoke('dex:ext-list')).toEqual([expect.objectContaining({
      id:row.id,name:row.name,enabled:true,unpacked:false,
    })]);
    await expect.poll(runtimeId).toBe(row.id);
  } finally {
    try { await run?.app.close(); }
    finally {
      if(profile)fs.rmSync(profile,{recursive:true,force:true,maxRetries:6,retryDelay:150});
      fs.rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:150});
    }
  }
});

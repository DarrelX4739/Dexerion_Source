'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');

test('nested bookmark imports, native folder organization and HTML export retain account data through restart', async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'dex-s1mock-bookmarks-'));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'dex-s1mock-transfer-'));
  const chromium = path.join(__dirname,'fixtures','bookmarks-chromium.html');
  const firefox = path.join(__dirname,'fixtures','bookmarks-firefox.html');
  const output = path.join(dir,'roundtrip.html');
  const library = 'dexerion://bookmarks';
  const icon = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/9t8AAAAASUVORK5CYII=';
  let launched;
  const shell = (channel,...args) => launched.win.evaluate(([channel,args])=>window.dexerion.invoke(channel,...args),[channel,args]);
  const read = async () => (await shell('dex:get-state')).bookmarks;
  const view = code => launched.app.evaluate(({webContents},[library,code])=>{
    const wc = webContents.getAllWebContents().find(w=>w.getURL().startsWith(library)&&!w.isLoadingMainFrame());
    return wc?.executeJavaScript(code);
  },[library,code]);
  const waitForPage = () => expect.poll(()=>view('!!document.querySelector("#q")')).toBe(true);
  const choose = (selector,value) => view(`document.querySelector(${JSON.stringify(selector)}).value=${JSON.stringify(value)}; document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new Event('change'))`);
  const click = selector => view(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const selectSource = input => launched.app.evaluate(({dialog},input)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[input]});},input);
  const launch = () => launchDexerion({profile,chromiumSandbox:true,attempts:1,matchShell:true});
  try {
    launched = await launch();
    expect(await shell('dex:bookmark-add',{title:'Existing star',url:'https://bookmarks.example/local-original',favicon:icon})).toBe(true);
    await expect.poll(()=>read().then(x=>x.roots.other.length)).toBe(1);
    const previous = (await read()).roots.other[0];
    await expect(shell('dex:bookmark-transfer','import')).rejects.toThrow(/denied/);
    await shell('dex:new-tab',library,false);
    await waitForPage();
    await selectSource(chromium);
    await click('#import-bookmarks');
    await expect.poll(()=>view('document.querySelector("#action-status").textContent')).toBe('Imported 5 bookmarks and 4 folders.');
    await selectSource(firefox);
    await click('#import-bookmarks');
    await expect.poll(()=>view('document.querySelector("#action-status").textContent')).toBe('Imported 5 bookmarks and 3 folders.');
    let data = await read();
    expect(data.roots.other.find(x=>x.id===previous.id)).toMatchObject(previous);
    const toolbarFolder = data.tabFolders.find(f=>f.name==='Projects & Research'&&f.root==='bar');
    const deepFolder = data.tabFolders.find(f=>f.name==='Deep'&&f.parentId===toolbarFolder.id);
    const nestedRoute = library+'?folder='+encodeURIComponent(deepFolder.id);
    await shell('dex:navigate',null,nestedRoute);
    await expect.poll(()=>view('document.querySelector("#scope").value')).toBe(deepFolder.id);
    await expect.poll(()=>view('document.querySelector("#folder-path").textContent')).toBe('Bookmarks bar › Projects & Research › Deep');
    await expect.poll(()=>view('document.querySelector("#bar .dx-item .main b").textContent')).toBe('Nested toolbar link');
    await click('#new-folder');
    await view('document.querySelector("#organize-name").value="Specs"');
    await view('document.querySelector("#organize-form").requestSubmit()');
    await expect.poll(()=>view('document.querySelector("#action-status").textContent')).toBe('Folder created.');
    const created = (await read()).tabFolders.find(f=>f.name==='Specs'&&f.parentId===deepFolder.id);
    expect(created).toBeDefined();

    await choose('#scope','other');
    await expect.poll(()=>view('document.querySelector("#other .dx-item .main b").textContent')).toBe('Existing star');
    await click('#other .dx-item [data-action="organize"]');
    await choose('#organize-destination',created.id);
    await view('document.querySelector("#organize-form").requestSubmit()');
    await expect.poll(()=>read().then(b=>b.roots.bar.find(r=>r.id===previous.id)?.tabFolderId)).toBe(created.id);

    await launched.app.evaluate(({dialog},output)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:output});},output);
    await click('#export-bookmarks');
    await expect.poll(()=>view('document.querySelector("#action-status").textContent')).toBe('Bookmarks exported.');
    const exported = await fs.readFile(output,'utf8');
    expect(exported).toContain('<H3>Specs</H3>');
    expect(exported).toContain('https://bookmarks.example/local-original');
    expect(exported).toContain('Café');
    await selectSource(output);
    await click('#import-bookmarks');
    await expect.poll(()=>view('document.querySelector("#action-status").textContent')).toBe('No new bookmarks or folders in that file.');
    data = await read();
    expect(data.roots.bar.filter(r=>r.url==='https://bookmarks.example/inside')).toHaveLength(1);
    expect(data.roots.other.filter(r=>r.url==='https://bookmarks.example/inside')).toHaveLength(1);

    await launched.app.close();
    launched = null;
    launched = await launch();
    expect(await read()).toEqual(data);
    await shell('dex:new-tab',library+'?folder='+encodeURIComponent(created.id),false);
    await expect.poll(()=>view('document.querySelector("#scope").value')).toBe(created.id);
    await expect.poll(()=>view('document.querySelector("#bar .dx-item .main b").textContent')).toBe('Existing star');
  } finally {
    if(launched) await launched.app.close();
    await fs.rm(profile,{recursive:true,force:true,maxRetries:5});
    await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  }
});

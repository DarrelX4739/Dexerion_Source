'use strict';
// Production BrowserWindow, production IPC and a disposable local page/profile.
const fs = require('node:fs/promises');
const http = require('node:http');
const {once} = require('node:events');
const {test,expect} = require('@playwright/test');
const {launchDexerion,closeFixtureApp} = require('./app');

let durableStep = 0;
async function libraryShell(launched) {
  const {app, win} = launched;
  const shell = (ch, ...args) => win.evaluate(({ch,args}) =>
    window.dexerion.invoke(ch,...args),{ch,args});
  // The launcher selects the real shell and waits for DOMContentLoaded.
  // The generic load event can still be delayed by shell assets; readiness
  // here is the bootstrapped bridge, not a second navigation on that page.
  const shellUrl=new URL(win.url());
  expect(shellUrl.protocol).toBe('file:');
  expect(shellUrl.pathname).toMatch(/\/renderer\/shell\.html$/);
  await expect.poll(async()=> (await shell('dex:get-state')).account?.id).toBe('default');
  const internal = async (route, ch, ...args) => {
    const url = 'dexerion://'+route+'?durable-fixture='+process.pid+'-'+(++durableStep);
    await shell('dex:new-tab',url,false);
    const result = async () => app.evaluate(async ({webContents,session},{url,ch,args}) => {
      const wc = webContents.getAllWebContents().find(w=>w.session===session.defaultSession
        && w.getURL()===url && !w.isLoadingMainFrame());
      if (!wc) return { ready:false };
      const value = await wc.executeJavaScript('window.dexerion.invoke('+
        [ch,...args].map(v=>JSON.stringify(v)).join(',')+')');
      return { ready:true, value };
    },{url,ch,args});
    let response;
    await expect.poll(async () => (response=await result()).ready).toBe(true);
    return response.value;
  };
  return {shell,internal};
}

test('Library keeps the actual queue, named session and task reference after shutdown', async () => {
  const server = http.createServer((req,res)=>{
    res.setHeader('content-type','text/html; charset=utf-8');
    res.end('<!doctype html><title>Durable Library fixture</title>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url = 'http://127.0.0.1:'+server.address().port+'/fixture';
  let launched, tempProfile;
  let previousError;
  try {
    launched = await launchDexerion({chromiumSandbox:true,attempts:1,matchShell:true});
    tempProfile = launched.profile;
    const before = await libraryShell(launched);
    const tabId = await before.shell('dex:new-tab',url,false);
    await expect.poll(()=>launched.app.evaluate(({webContents},url)=>
      webContents.getAllWebContents().some(w=>w.getURL()===url&&!w.isLoadingMainFrame()),url)).toBe(true);
    expect(await before.shell('dex:reading-save-active')).toEqual({ok:true,added:true});
    const queue = await before.internal('read-later','dex:reading-list');
    const savedItem = queue.items.find(x=>x.url===url);
    expect(savedItem).toBeDefined();
    expect((await before.internal('read-later','dex:reading-mark',savedItem.id,true)).ok).toBe(true);
    const saved = await before.internal('sessions','dex:sessions-save','Durable window');
    expect(saved.ok).toBe(true);
    const date = new Date(Date.now()+7*86400000).toISOString().slice(0,10);
    const tasks = await before.shell('dex:tasks-add',{title:'Keep source after restart',priority:'high',date});
    const task = tasks.find(x=>x.title==='Keep source after restart');
    await before.shell('dex:activate-tab',tabId);
    expect((await before.shell('dex:task-references-stage')).ok).toBe(true);
    // Staging binds the source to this exact opened management tab. Use the
    // normal route chosen by the app so the action sees that staged source.
    const attached = await launched.app.evaluate(async ({webContents,session},id)=>{
      for(let i=0;i<80;i++){
        const wc=webContents.getAllWebContents().find(w=>w.session===session.defaultSession
          && w.getURL()==='dexerion://task-references'&&!w.isLoadingMainFrame());
        if(wc)return wc.executeJavaScript("window.dexerion.invoke('dex:task-reference-attach',"+JSON.stringify(id)+")");
        await new Promise(r=>setTimeout(r,50));
      }
      throw new Error('Task references did not load');
    },task.id);
    const reference = attached.tasks?.find(x=>x.id===task.id)?.references[0];
    expect(reference).toMatchObject({url});

    console.log('[durable-library] explicit reading, session and reference state saved; requesting graceful restart');
    launched = await launched.restart();
    console.log('[durable-library] replacement shell attached');
    expect(launched.profile).toBe(tempProfile);
    const after = await libraryShell(launched);
    const persisted = await after.internal('read-later','dex:reading-list');
    expect(persisted.items).toEqual([expect.objectContaining({id:savedItem.id,url,finished:true})]);
    const storedSession = await after.internal('sessions','dex:sessions-detail',saved.id);
    expect(storedSession.session).toMatchObject({
      name:'Durable window', tabs:[expect.objectContaining({url})]
    });
    const storedTasks = await after.internal('task-references','dex:task-references-list');
    expect(storedTasks.source).toBeFalsy();
    expect(storedTasks.tasks.find(x=>x.id===task.id).references).toEqual([reference]);
    console.log('[durable-library] all three stores verified after restart');

    const shellState=await after.shell('dex:get-state');
    const activeRoute=shellState.tabs.find(row=>row.id===shellState.active).url;
    const browser=launched.app;
    await expect.poll(()=>browser.evaluate(async({webContents},{route,id})=>{
      const view=webContents.getAllWebContents().find(w=>w.getURL()===route&&!w.isLoadingMainFrame());
      return view?.executeJavaScript('Array.from(document.querySelectorAll("#task option")).some(option=>option.value==='+JSON.stringify(id)+')')||false;
    },{route:activeRoute,id:task.id})).toBe(true);
    await browser.evaluate(async({webContents},{route,id})=>{
      const view=webContents.getAllWebContents().find(w=>w.getURL()===route);
      view.focus();
      await view.executeJavaScript('(() => {const chooser=document.getElementById("task");chooser.value='+
        JSON.stringify(id)+';chooser.dispatchEvent(new Event("change"));document.querySelector("[data-action=copy]").focus();})()');
      view.sendInputEvent({type:'keyDown',keyCode:'Space'});
      view.sendInputEvent({type:'keyUp',keyCode:'Space'});
    },{route:activeRoute,id:task.id});
    const copyProof=()=>browser.evaluate(async({webContents,clipboard},url)=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL()===url);
      const result=await wc.executeJavaScript(`(() => {
        const message=document.getElementById('feedback').textContent;
        const field=document.getElementById('ref-copy-text');
        return {copied:message==='Link copied.',manual:document.activeElement===field?
          field.value.slice(field.selectionStart,field.selectionEnd):null};
      })()`);
      return result.copied?clipboard.readText():result.manual;
    },activeRoute);
    await expect.poll(copyProof).toBe(url);
    expect((await after.shell('dex:get-state')).active).toBe(shellState.active);
  } catch (err) {
    previousError=err;
    throw err;
  } finally {
    try {
      if(launched&&launched.app.process().exitCode===null&&launched.app.process().signalCode===null){
        try { await closeFixtureApp(launched.app,'Durable Library test cleanup'); }
        catch (err) { if(!previousError)throw err; }
      }
    } finally {
      try {
        if(tempProfile) await fs.rm(tempProfile,{recursive:true,force:true,maxRetries:5});
      } finally {
        // These are test-server connections only. Chromium may leave a speculative
        // connection open even when no page is downloading content.
        await new Promise((resolve,reject)=>{
          server.close(err=>err?reject(err):resolve());
          server.closeAllConnections();
        });
      }
    }
  }
});

test('explicit Library recovery, session restore and task links stay inside their profile', async () => {
  const hits = [];
  const server=http.createServer((req,res)=>{
    hits.push(req.url);
    res.setHeader('content-type','text/html; charset=utf-8');
    const title=req.url==='/coast'?'S1 Coast notes':'S1 Archive notes';
    res.end('<!doctype html><title>'+title+'</title><main>'+title+'</main>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const site='http://127.0.0.1:'+server.address().port;
  let launched;
  try {
    launched=await launchDexerion({chromiumSandbox:true,attempts:1});
    const {app,win}=launched;
    const shell=(ch,...args)=>win.evaluate(({ch,args})=>window.dexerion.invoke(ch,...args),{ch,args});
    const state=()=>shell('dex:get-state');
    const page=(route,ch,...args)=>app.evaluate(async({webContents,session},{route,ch,args})=>{
      // Several profiles can have the same Library route open. Resolve the
      // original fixture's exact destination and profile, not a URL prefix.
      const wc=webContents.getAllWebContents().find(w=>
        w.session===session.defaultSession && w.getURL()==='dexerion://'+route);
      if (!wc) throw new Error('Missing first-party page '+route);
      const expression='window.dexerion.invoke('+[ch,...args].map(v=>JSON.stringify(v)).join(',')+')';
      return wc.executeJavaScript(expression);
    },{route,ch,args});
    const targetReady=url=>app.evaluate(({webContents},url)=>
      webContents.getAllWebContents().some(w=>w.getURL()===url&&!w.isLoadingMainFrame()),url);
    const open=async url=>{
      const id=await shell('dex:new-tab',url,false);
      await expect.poll(()=>targetReady(url)).toBe(true);
      return id;
    };
    const coast=site+'/coast', archive=site+'/archive';
    await win.waitForURL(u=>u.protocol==='file:'&&u.pathname.endsWith('/shell.html'));
    await expect(win.locator('.tab.active')).toBeVisible();
    const a=await open(coast), b=await open(archive);

    const invalidReading=await app.evaluate(({webContents},url)=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL()===url);
      return wc.executeJavaScript(`window.dexerion.invoke('dex:reading-list').then(()=>false,()=>true)`);
    },archive);
    expect(invalidReading).toBe(true);

    expect(await shell('dex:reading-save-active')).toEqual({ok:true,added:true});
    expect(await shell('dex:reading-save-active')).toEqual({ok:true,added:false});
    await open('dexerion://read-later');
    const queue=await page('read-later','dex:reading-list');
    expect(queue.ok).toBe(true);
    expect(queue.items.map(x=>x.url)).toEqual([archive]);
    expect((await page('read-later','dex:reading-mark',queue.items[0].id,true)).items[0].finished).toBe(true);

    await open('dexerion://sessions');
    const saved=await page('sessions','dex:sessions-save','Research window');
    expect(saved.ok).toBe(true);
    const detail=(await page('sessions','dex:sessions-detail',saved.id)).session;
    expect(detail.tabs.map(t=>t.url)).toEqual([coast,archive]);
    expect((await page('sessions','dex:sessions-rename',saved.id,'Reviewed window')).ok).toBe(true);
    const originalWindows=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().map(w=>w.id));
    const countsBefore=hits.filter(p=>p==='/archive').length;
    const existing=await state();
    expect((await page('sessions','dex:sessions-restore',saved.id)).ok).toBe(true);
    await expect.poll(()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length)).toBe(originalWindows.length+1);
    // A saved internal management page uses the first eligible link as active.
    // Wait for the new window's initial independent state before checking lazy.
    await expect.poll(()=>app.evaluate(async({BrowserWindow},url)=>{
      const shells=BrowserWindow.getAllWindows().filter(w=>w.webContents.getURL().endsWith('/shell.html'));
      const child=shells.find(w=>w.contentView.children.some(v=>v.webContents?.getURL()===url));
      return child?.contentView.children.some(v=>v.getVisible()&&v.webContents?.getURL()===url)??false;
    },coast)).toBe(true);
    expect(hits.filter(p=>p==='/archive').length).toBe(countsBefore);
    const restoredId=await app.evaluate(({BrowserWindow},ids)=>
      BrowserWindow.getAllWindows().find(w=>!ids.includes(w.id)&&w.webContents.getURL().endsWith('/shell.html'))?.id,originalWindows);
    expect(restoredId).toBeTruthy();
    const restoredState = () => app.evaluate(({BrowserWindow},id)=>
      BrowserWindow.fromId(id).webContents.executeJavaScript("window.dexerion.invoke('dex:get-state')"),restoredId);
    const deferred=(await restoredState()).tabs.find(t=>t.url===archive);
    expect(deferred).toBeDefined();
    await app.evaluate(({BrowserWindow},{wid,tab})=>BrowserWindow.fromId(wid).webContents.executeJavaScript(
      "window.dexerion.invoke('dex:activate-tab',"+JSON.stringify(tab)+")"),{wid:restoredId,tab:deferred.id});
    await expect.poll(async()=>{
      const updated=await restoredState();
      const active=updated.tabs.find(t=>t.id===updated.active);
      return [active?.id,active?.url,active?.loading];
    }).toEqual([deferred.id,archive,false]);
    expect(hits.filter(p=>p==='/archive').length).toBe(countsBefore+1);
    const still=await state();
    expect(still.active).toBe(existing.active);
    expect(still.tabs.map(t=>t.id)).toEqual(existing.tabs.map(t=>t.id));

    await shell('dex:close-tab',a);
    await shell('dex:close-tab',b);
    const closedTab=await open('dexerion://recently-closed');
    const recent=await page('recently-closed','dex:recently-closed-list');
    const idx=recent.find(x=>x.url===coast);
    expect(recent[0].url).toBe(archive);
    expect((await page('recently-closed','dex:recently-closed-restore',idx.id)).ok).toBe(true);
    await expect.poll(async()=>{ const value=await state(); return value.tabs.find(t=>t.id===value.active)?.url; }).toBe(coast);

    const restoredCoast=(await state()).active;
    // Reopen the remaining newest row through the real legacy accelerator
    // command, then remove its next closure without changing visit history.
    await shell('dex:activate-tab',closedTab);
    const closedRoute='dexerion://recently-closed';
    await expect.poll(async()=>app.evaluate(({BrowserWindow},url)=>{
      const host=BrowserWindow.getAllWindows().find(w=>w.contentView.children.some(v=>
        v.getVisible()&&v.webContents?.getURL()===url));
      host?.focus();
      return Boolean(host&&BrowserWindow.getFocusedWindow()===host);
    },closedRoute)).toBe(true);
    await app.evaluate(({BrowserWindow,Menu})=>{
      const entry=Menu.getApplicationMenu().items.find(i=>i.label==='File').submenu.items
        .find(i=>i.accelerator==='CmdOrCtrl+Shift+T');
      entry.click(entry,BrowserWindow.getFocusedWindow(),{triggeredByAccelerator:true});
    });
    await expect.poll(async()=> {
      const value=await state();
      const active=value.tabs.find(t=>t.id===value.active);
      return active?.url===archive && !active.loading;
    }).toBe(true);
    const visits=await shell('dex:history',site,50);
    expect(visits.map(visit=>visit.url)).toEqual(expect.arrayContaining([coast,archive]));
    await shell('dex:close-tab',(await state()).active);
    await shell('dex:activate-tab',closedTab);
    const secondClose=(await page('recently-closed','dex:recently-closed-list')).find(x=>x.url===archive);
    expect(secondClose).toBeDefined();
    expect((await page('recently-closed','dex:recently-closed-remove',secondClose.id)).ok).toBe(true);
    expect((await page('recently-closed','dex:recently-closed-list')).some(x=>x.id===secondClose.id)).toBe(false);
    expect(await shell('dex:history',site,50)).toEqual(visits);
    await shell('dex:activate-tab',restoredCoast);

    const date=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
    const tasks=await shell('dex:tasks-add',{title:'Prepare coastal brief',priority:'high',date});
    const task=tasks.find(x=>x.title==='Prepare coastal brief');
    const tasksBefore=await shell('dex:tasks-list');
    expect((await shell('dex:task-references-stage')).ok).toBe(true);
    await expect.poll(()=>targetReady('dexerion://task-references')).toBe(true);
    const refs=await page('task-references','dex:task-references-list');
    expect(refs.source.url).toBe(coast);
    const attached=await page('task-references','dex:task-reference-attach',task.id);
    expect(attached.tasks.find(x=>x.id===task.id).references[0].url).toBe(coast);
    expect((await page('task-references','dex:task-reference-attach',task.id)).reason).toBe('duplicate');
    expect(await shell('dex:tasks-list')).toEqual(tasksBefore);
    const entry=attached.tasks.find(x=>x.id===task.id).references[0];
    const taskRefTab=(await state()).active;
    expect((await page('task-references','dex:task-reference-open',task.id,entry.id)).ok).toBe(true);
    await expect.poll(async()=>{ const value=await state(); return value.tabs.find(t=>t.id===value.active)?.url; }).toBe(coast);
    await shell('dex:activate-tab',taskRefTab);
    expect(await shell('dex:tasks-list')).toEqual(tasksBefore);

    const other=await shell('dex:account-create',{name:'Independent fixture profile'});
    const windowOpened=app.waitForEvent('window');
    await shell('dex:account-switch',other.id);
    const otherWindow=await windowOpened;
    await otherWindow.waitForURL(u=>u.protocol==='file:'&&u.pathname.endsWith('/shell.html'));
    await expect.poll(()=>otherWindow.evaluate(async()=>(await window.dexerion.invoke('dex:get-state')).account?.id)).toBe(other.id);
    for (const [route,ch] of [['read-later','dex:reading-list'],['sessions','dex:sessions-list'],['recently-closed','dex:recently-closed-list'],['task-references','dex:task-references-list']]) {
      const result=await app.evaluate(async({BrowserWindow,webContents},{route,ch,id})=>{
        for (const candidate of BrowserWindow.getAllWindows()){
          if (!candidate.webContents.getURL().endsWith('/shell.html')) continue;
          const data=await candidate.webContents.executeJavaScript("window.dexerion.invoke('dex:get-state')");
          if (data.account?.id!==id) continue;
          const target='dexerion://'+route+'?isolated-test';
          await candidate.webContents.executeJavaScript("window.dexerion.invoke('dex:new-tab',"+JSON.stringify(target)+",false)");
          for(let i=0;i<80;i++){
            const internal=webContents.getAllWebContents().find(w=>w.getURL()===target&&!w.isLoadingMainFrame());
            if(internal)return internal.executeJavaScript('window.dexerion.invoke('+JSON.stringify(ch)+')');
            await new Promise(r=>setTimeout(r,50));
          }
        }
        return null;
      },{route,ch,id:other.id});
      expect(result).not.toBeNull();
      expect(result.items||result.sessions||result.tasks||result).toEqual([]);
    }
    expect((await page('task-references','dex:task-reference-remove',task.id,entry.id)).ok).toBe(true);
    expect(await shell('dex:tasks-list')).toEqual(tasksBefore);
  } finally {
    if(launched){try{await launched.app.close();}finally{await fs.rm(launched.profile,{recursive:true,force:true,maxRetries:5});}}
    await new Promise(resolve=>server.close(resolve));
  }
});

test('Bookmark Library removes only the selected duplicate and preserves toolbar order', async () => {
  let launched;
  try {
    launched=await launchDexerion({chromiumSandbox:true,attempts:1,matchShell:true});
    const {app,win}=launched;
    const shell=(ch,...args)=>win.evaluate(({ch,args})=>window.dexerion.invoke(ch,...args),{ch,args});
    const roots=async()=> (await shell('dex:get-state')).bookmarks.roots;
    const icon='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/9t8AAAAASUVORK5CYII=';
    const url='https://fixture.invalid/shared';
    const add=async(title,link,pin)=>{
      expect(await shell('dex:bookmark-add',{title,url:link,favicon:icon})).toBe(true);
      const row=(await roots()).other.find(b=>b.title===title);
      expect(row).toBeDefined();
      if(pin)expect(await shell('dex:bookmark-move',row.id,'bar')).toBe(true);
      return row.id;
    };
    await add('Unrelated first item','https://fixture.invalid/first',true);
    const pinned=await add('Pinned duplicate',url,true);
    const duplicate=await add('Other duplicate',url,false);
    expect(duplicate).not.toBe(pinned);
    const before=(await roots()).bar.map(b=>b.id);
    const route='dexerion://bookmarks?exact-row-test';
    await shell('dex:new-tab',route,false);
    await expect.poll(()=>app.evaluate(async({webContents},url)=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL()===url&&!w.isLoadingMainFrame());
      return wc ? wc.executeJavaScript("document.querySelectorAll('#other .dx-item').length") : 0;
    },route)).toBe(1);
    await app.evaluate(({webContents},url)=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL()===url);
      return wc.executeJavaScript("document.querySelector('#other [data-action=remove]').click()");
    },route);
    await expect.poll(async()=> (await roots()).other.some(row=>row.id===duplicate)).toBe(false);
    expect((await roots()).bar.map(b=>b.id)).toEqual(before);
    expect(await shell('dex:is-bookmarked',url)).toBe(true);
  } finally {
    if(launched)try{await launched.app.close();}finally{await fs.rm(launched.profile,{recursive:true,force:true,maxRetries:5});}
  }
});

test('Recently Closed and the legacy undo command keep the full newest long URL', async () => {
  const server=http.createServer((_request,response)=>{
    response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    response.end('<!doctype html><title>Closed tab fixture</title>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const older=origin+'/older';
  const newest=origin+'/article#'+'section-'.repeat(1025)+'target';
  const route='dexerion://recently-closed?long-closure-fixture';
  let launched;
  try {
    launched=await launchDexerion({chromiumSandbox:true,attempts:1,matchShell:true});
    const {app,win}=launched;
    const shell=(ch,...args)=>win.evaluate(({ch,args})=>window.dexerion.invoke(ch,...args),{ch,args});
    const active=async()=>{
      const state=await shell('dex:get-state');
      return state.tabs.find(t=>t.id===state.active);
    };
    const closeFixture=async url=>{
      const tab=await shell('dex:new-tab',url,false);
      await expect.poll(async()=>{const t=await active();return t?.id===tab&&t.url===url&&!t.loading;}).toBe(true);
      await shell('dex:close-tab',tab);
    };
    await closeFixture(older);
    await closeFixture(newest);
    await shell('dex:new-tab',route,false);
    const list=()=>app.evaluate(async ({webContents},url)=>{
      const wc=webContents.getAllWebContents().find(row=>row.getURL()===url&&!row.isLoadingMainFrame());
      return wc ? wc.executeJavaScript("window.dexerion.invoke('dex:recently-closed-list')") : null;
    },route);
    await expect.poll(async()=>(await list())?.slice(0,2).map(x=>x.url.length)).toEqual([newest.length,older.length]);
    expect((await list()).slice(0,2).every((x,i)=>x.url===[newest,older][i])).toBe(true);
    await app.evaluate(({BrowserWindow,Menu},url)=>{
      const host=BrowserWindow.getAllWindows().find(w=>w.contentView.children.some(v=>
        v.getVisible()&&v.webContents?.getURL()===url));
      if(!host)throw Error('Could not resolve the exact Recently Closed window');
      host.focus();
      const entry=Menu.getApplicationMenu().items.find(i=>i.label==='File').submenu.items
        .find(i=>i.accelerator==='CmdOrCtrl+Shift+T');
      entry.click(entry,host,{triggeredByAccelerator:true});
    },route);
    await expect.poll(async()=>{const t=await active();return t?.url===newest&&!t.loading;}).toBe(true);
    const routeTab=(await shell('dex:get-state')).tabs.find(row=>row.url===route);
    await shell('dex:activate-tab',routeTab.id);
    await expect.poll(async()=> (await list())?.map(x=>x.url)).toEqual([older]);
  } finally {
    try {
      if(launched)await closeFixtureApp(launched.app,'Long closure fixture cleanup');
    } finally {
      const finished=new Promise(resolve=>server.close(()=>resolve()));
      server.closeAllConnections();
      await finished;
      if(launched)await fs.rm(launched.profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    }
  }
});

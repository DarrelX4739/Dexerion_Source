'use strict';
const {test,expect}=require('@playwright/test');
const {launchDexerion}=require('./app');
const {trustedViewEnter}=require('./trusted-view-input');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
test('Library saves only the selected workspace without waking hidden tabs, and keeps exact long closed URLs',async()=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'dex-library-native-'));
  const account=path.join(profile,'Accounts','default');
  fs.mkdirSync(account,{recursive:true});
  const write=(file,body)=>fs.writeFileSync(file,JSON.stringify(body));
  const sessions='dexerion://sessions',recent='dexerion://recently-closed';
  const base='http://127.0.0.1:9/',other='608b5f94-b1a8-4be3-8959-000000000001';
  const long=base+'closed#'+'anchor-'.repeat(1200);
  write(path.join(profile,'settings.json'),{onboardingDecision:'finished',restoreSession:true,welcomeDaily:false});
  write(path.join(profile,'tabs.json'),{windows:[{
    activeIndex:3,activeWorkspace:'main',accountId:'default',workspaces:[{id:'main',name:'Main'},{id:other,name:'Other'}],
    tabs:[{url:base+'pinned',workspaceId:other,pinned:true},{url:base+'visible',workspaceId:'main'},
      {url:base+'hidden',workspaceId:other},{url:sessions,workspaceId:'main'}]
  }]});
  write(path.join(account,'closed-tabs.json'),[{url:long,title:'Long local anchor'}]);
  let run;
  try {
    run=await launchDexerion({profile,attempts:1});
    const {win,app}=run;
    const shell=(channel,...args)=>win.evaluate(([c,a])=>window.dexerion.invoke(c,...a),[channel,args]);
    const page=(url,js)=>app.evaluate(({webContents},{url,js})=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL()===url);
      return wc?.executeJavaScript(js,true)??null;
    },{url,js});
    await expect.poll(()=>page(sessions,'document.querySelector("#save-window")?.textContent')).toBe('Save this workspace');
    await page(sessions,`document.querySelector('#save-window').click();
      document.querySelector('#session-name').value='Evening work';
      document.querySelector('#save-session').requestSubmit();`);
    const file=path.join(account,'saved-sessions.json');
    const saved=()=>JSON.parse(fs.readFileSync(file,'utf8'));
    await expect.poll(()=>fs.existsSync(file)).toBe(true);
    expect(saved()[0].tabs.map(t=>t.url)).toEqual([base+'pinned',base+'visible']);
    expect(await app.evaluate(({webContents},u)=>webContents.getAllWebContents().some(w=>w.getURL()===u),base+'hidden')).toBe(false);
    expect(await page(sessions,"window.dexerion.invoke('dex:recently-closed-list').then(()=>false,()=>true)")).toBe(true);
    await shell('dex:new-tab',recent,false);
    await expect.poll(()=>page(recent,'document.getElementById("list")?.innerText')).toContain('Long local anchor');
    const [row]=await page(recent,"window.dexerion.invoke('dex:recently-closed-list')");
    expect(row.url).toBe(long);
    expect(await page(sessions,"window.dexerion.invoke('dex:sessions-list').then(()=>false,()=>true)")).toBe(true);
    expect(await page(recent,`window.dexerion.invoke('dex:recently-closed-remove', ${JSON.stringify(row.id)})`)).toEqual({ok:true});
    expect(JSON.parse(fs.readFileSync(path.join(account,'closed-tabs.json'),'utf8'))).toEqual([]);
    expect(saved()[0].name).toBe('Evening work');
    const duplicate=base+'starred',favicon='data:image/png;base64,iVBORw0KGgo=';
    await shell('dex:bookmark-add',{url:duplicate,title:'Bar copy',folder:'bar',favicon});
    await shell('dex:bookmark-add',{url:duplicate,title:'Other copy',folder:'other',favicon});
    await shell('dex:new-tab','dexerion://newtab',false);
    await expect.poll(()=>page('dexerion://newtab','document.querySelectorAll("#starred .tile").length')).toBe(2);
    await page('dexerion://newtab',`[...document.querySelectorAll("#starred .tile")]
      .find(t=>t.textContent.includes('Other copy')).querySelector('button.x').click()`);
    await expect.poll(async()=>(await shell('dex:get-state')).bookmarks.roots.other.length).toBe(0);
    expect((await shell('dex:get-state')).bookmarks.roots.bar.map(r=>r.title)).toEqual(['Bar copy']);
  } finally {
    if(run)await run.app.close();
    fs.rmSync(profile,{recursive:true,force:true});
  }
});

test('Reading List keyboard mutations keep the visible row control and the stored list aligned',async()=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'dex-reading-keyboard-'));
  const account=path.join(profile,'Accounts','default');
  const file=path.join(account,'readingList.json');
  const url='dexerion://reading';
  let run;
  try{
    fs.mkdirSync(account,{recursive:true});
    fs.writeFileSync(path.join(profile,'settings.json'),JSON.stringify({
      onboardingDecision:'finished',restoreSession:false,welcomeDaily:false,
    }));
    fs.writeFileSync(file,JSON.stringify(['Coastal guide','Trail plan'].map((title,i)=>({
      id:'record-'+i,title,url:'https://reading.example.test/'+i,read:false,addedAt:1795924800000-i,
    }))));
    run=await launchDexerion({profile,chromiumSandbox:true,attempts:2});
    const {app,win}=run;
    await win.evaluate(url=>window.dexerion.invoke('dex:new-tab',url,false),url);
    const read=code=>app.evaluate(({webContents},[url,code])=>
      webContents.getAllWebContents().find(wc=>wc.getURL()===url)?.executeJavaScript(code)??null,[url,code]);
    const focus=()=>read("document.activeElement.getAttribute('aria-label')||document.activeElement.id");
    const activate=async label=>{
      const moved=await read('(() => { const b=[...document.querySelectorAll("#list button")]'+
        '.find(b=>b.getAttribute("aria-label")==='+JSON.stringify(label)+'); b?.focus(); return b===document.activeElement; })()');
      expect(moved).toBe(true);
      await app.evaluate(trustedViewEnter,{url});
    };
    const saved=()=>JSON.parse(fs.readFileSync(file,'utf8')).map(row=>[row.id,row.read]);
    await expect.poll(()=>read("document.querySelectorAll('#list .dx-item').length")).toBe(2);
    await expect.poll(async()=>{
      await app.evaluate(({BrowserWindow,webContents},[shell,url])=>{
        const owner=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()===shell);
        if(owner?.isMinimized())owner.restore();
        if(owner&&!owner.isVisible())owner.show();
        if(owner&&!owner.isFocused())owner.focus();
        webContents.getAllWebContents().find(w=>w.getURL()===url)?.focus();
      },[win.url(),url]);
      return read('document.hasFocus()');
    }).toBe(true);
    await read(`window.readingEnterFixture=[];document.addEventListener('keydown',e=>{
      if(e.key==='Enter')window.readingEnterFixture.push([
        e.target.getAttribute('aria-label'),e.repeat,e.isTrusted,
      ]);
    },true)`);
    await activate('Mark read: Coastal guide');
    await expect.poll(focus).toBe('Mark unread: Coastal guide');
    expect(saved()).toEqual([['record-0',true],['record-1',false]]);
    await activate('Remove: Coastal guide');
    await expect.poll(focus).toBe('Remove: Trail plan');
    expect(saved()).toEqual([['record-1',false]]);
    await activate('Remove: Trail plan');
    await expect.poll(focus).toBe('filter');
    expect(saved()).toEqual([]);
    await expect.poll(()=>read('window.readingEnterFixture')).toEqual([
      ['Mark read: Coastal guide',false,true],['Remove: Coastal guide',false,true],['Remove: Trail plan',false,true],
    ]);
  }finally{
    try{if(run)await run.app.close();}
    finally{fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
  }
});

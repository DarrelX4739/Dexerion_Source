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
    await expect.poll(()=>page('dexerion://newtab','!!document.querySelector("#starred, #starred-title")')).toBe(false);
    const bookmarks='dexerion://bookmarks';
    await shell('dex:new-tab',bookmarks,false);
    const rows='[...document.querySelectorAll(".dx-item")].filter(t=>t.textContent.includes("Bar copy")||t.textContent.includes("Other copy"))';
    await expect.poll(()=>page(bookmarks,rows+'.length')).toBe(2);
    await page(bookmarks,`${rows}.find(t=>t.textContent.includes('Other copy')).querySelector('[data-bookmark-action="remove"]').click()`);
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

test('Reading List retries an unavailable account store in the same native view without saving',async()=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'dex-reading-recovery-'));
  const account=path.join(profile,'Accounts','default');
  const file=path.join(account,'readingList.json');
  const url='dexerion://reading';
  const malformed=Buffer.from('[{"id":"owned-incomplete"');
  const restored=Buffer.from('\uFEFF'+JSON.stringify([
    {id:'owned-read',title:'Already read',url:'https://reading.example.test/read',read:true},
    {id:'owned-unread',title:'Recovery field guide',url:'https://reading.example.test/unread',read:false},
  ],null,2)+'\n');
  let run;
  try{
    fs.mkdirSync(account,{recursive:true});
    fs.writeFileSync(path.join(profile,'settings.json'),JSON.stringify({
      onboardingDecision:'finished',restoreSession:false,welcomeDaily:false,
    }));
    fs.writeFileSync(file,malformed);
    run=await launchDexerion({profile,chromiumSandbox:true,attempts:2});
    const {app,win}=run;
    await win.evaluate(url=>window.dexerion.invoke('dex:new-tab',url,false),url);
    const read=expression=>app.evaluate(({BrowserWindow},{url,expression})=>{
      const targets=BrowserWindow.getAllWindows().flatMap(owner=>
        owner.isDestroyed()?[]:owner.contentView.children.filter(v=>v.getVisible()&&
          v.webContents&&!v.webContents.isDestroyed()&&v.webContents.getURL()===url)
          .map(view=>({owner,wc:view.webContents})));
      if(targets.length!==1)return null;
      const {owner,wc}=targets[0];
      if(expression==='fixture-owner'){
        if(owner.isMinimized())owner.restore();
        if(!owner.isVisible())owner.show();
        if(!owner.isFocused())owner.focus();
        wc.focus();
        return wc.executeJavaScript('document.hasFocus() && document.visibilityState === "visible"');
      }
      return expression===null?[process.pid,wc.id]:wc.executeJavaScript(expression);
    },{url,expression});
    const state=()=>read(`(() => {
      const list=document.querySelector('#list'),retry=document.querySelector('#retry-reading-list');
      const filter=document.querySelector('#filter'),status=document.querySelector('#status');
      if(!list||!retry||!filter||!status)return null;
      return {
        error:status.textContent.includes('Could not read your reading list. It was not changed.'),
        retry:!retry.hidden,busy:retry.hasAttribute('aria-disabled'),listHidden:list.hidden,
        emptyClaim:list.textContent.includes('No pages to show'),actions:list.querySelectorAll('.actions button').length,
        status:status.textContent,filter:filter.value,focus:document.activeElement.id,
        rows:[...list.querySelectorAll('.dx-item')].map(row=>[row.dataset.readingId,row.querySelector('.main button').textContent]),
      };
    })()`);
    const failed={
      error:true,retry:true,busy:false,listHidden:true,emptyClaim:false,actions:0,
    };
    const expectFailure=async()=>await expect.poll(async()=>{
      const s=await state();
      if(!s)return null;
      const {error,retry,busy,listHidden,emptyClaim,actions}=s;
      return {error,retry,busy,listHidden,emptyClaim,actions};
    }).toEqual(failed);
    await expectFailure();
    expect(fs.readFileSync(file)).toEqual(malformed);
    const identity=await read(null);
    expect(identity).toEqual([expect.any(Number),expect.any(Number)]);
    await expect.poll(()=>read('fixture-owner')).toBe(true);
    const witness=()=>read('window.readingRetryWitness');
    const activateRetry=async()=>{
      expect(await read("(() => {const b=document.querySelector('#retry-reading-list');"+
        "if(b.hidden||b.hasAttribute('aria-disabled'))return false;b.focus();return document.activeElement===b;})()")).toBe(true);
      await app.evaluate(trustedViewEnter,{url});
    };
    const enterAndClick=[['keydown',true,false],['click',true,null]];
    await test.step('Unreadable data stays hidden and selecting Unread does not save or retry',async()=>{
      expect(await read(`(() => {
        const retry=document.querySelector('#retry-reading-list'),filter=document.querySelector('#filter');
        const witness=window.readingRetryWitness={events:[],pending:[]};
        new MutationObserver(records=>{for(const record of records)
          witness.pending.push(record.oldValue===null?'busy':'settled');
        }).observe(retry,{attributeFilter:['aria-disabled'],attributeOldValue:true});
        retry.addEventListener('keydown',event=>{
          if(event.key==='Enter')witness.events.push(['keydown',event.isTrusted,event.repeat]);
        },true);
        retry.addEventListener('click',event=>witness.events.push(['click',event.isTrusted,null]),true);
        // Leave Retry without activating it. The DOM setup is not a keyboard
        // claim; the actual Retry presses use the guarded native child input.
        retry.focus();
        filter.focus();filter.value='unread';filter.dispatchEvent(new Event('change',{bubbles:true}));
        return [filter.value,document.activeElement.id];
      })()`)).toEqual(['unread','filter']);
      await expectFailure();
      expect(await witness()).toEqual({events:[],pending:[]});
      expect(fs.readFileSync(file)).toEqual(malformed);
    });
    await test.step('A trusted Retry against the missing file reports failure without recreating it',async()=>{
      fs.unlinkSync(file);
      await activateRetry();
      // The old error may still be visible between attempts. Require the new
      // trusted button activation and both busy-state transitions first.
      await expect.poll(witness).toEqual({events:enterAndClick,pending:['busy','settled']});
      await expectFailure();
      expect((await state()).filter).toBe('unread');
      expect(fs.existsSync(file)).toBe(false);
    });
    await test.step('The same account view rereads valid bytes and keeps Unread and keyboard focus',async()=>{
      fs.writeFileSync(file,restored);
      await activateRetry();
      await expect.poll(witness).toEqual({
        events:[...enterAndClick,...enterAndClick],pending:['busy','settled','busy','settled'],
      });
      await expect.poll(state).toEqual({
        error:false,retry:false,busy:false,listHidden:false,emptyClaim:false,actions:2,
        status:'',filter:'unread',focus:'filter',rows:[['owned-unread','Recovery field guide']],
      });
      expect(await read(null)).toEqual(identity);
      expect(fs.readFileSync(file)).toEqual(restored);
    });
  }finally{
    try{if(run)await run.app.close();}
    finally{fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
  }
});

'use strict';
const {test,expect}=require('@playwright/test');
const fs=require('node:fs/promises');
const http=require('node:http');
const os=require('node:os');
const path=require('node:path');
const {launchDexerion}=require('./app');
const {startAiMock}=require('./ai-mock');

test('natural provider tool calls can open filtered local History and set appearance only after same-window approval',async()=>{
  const history='Could you pull up my browsing history for wildlife?';
  const appearance='I would prefer that the browser use dark mode for the whole window';
  const both='I would prefer light mode instead of dark mode';
  const calls={
    [history]:{name:'open_browser_library',args:{section:'history',query:'wildlife'}},
    [appearance]:{name:'manage_browser_settings',args:{action:'set_theme',theme:'dark'}},
  };
  const server=http.createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<title>Hidden local fixture</title>History fixture');});
  const mock=await startAiMock({replyFor:body=>{
    const prompt=body.messages?.findLast(m=>m.role==='user')?.content;
    const chosen=calls[prompt];
    if(chosen && body.tools?.some(t=>t.function?.name===chosen.name)) return {toolCalls:[chosen]};
    return 'No browser action requested.';
  }});
  let fx;
  try {
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
    fx=await launchDexerion({aiBase:mock.url,chromiumSandbox:true,attempts:1});
    const {app,win}=fx;
    const rpc=(name,...a)=>win.evaluate(([k,a])=>window.dexerion.invoke(k,...a),[name,a]);
    const visit='http://127.0.0.1:'+server.address().port+'/wildlife';
    await rpc('dex:new-tab',visit,false);
    await expect.poll(async()=>(await rpc('dex:history','wildlife',30)).some(x=>x.url===visit)).toBe(true);
    await rpc('dex:settings-save',{theme:'light'});
    await rpc('dex:ai-key-set','nvapi-e2e-browser-tools-key');
    await rpc('dex:ai-open');
    const input=win.locator('#ai-input'), card=win.locator('#ai-ask'), thread=win.locator('#ai-messages');
    async function send(text){await input.fill(text);await input.press('Enter');}
    async function ready(){await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');}
    const filter=()=>app.evaluate(async ({webContents})=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith('dexerion://history'));
      if(!wc)return '';
      return wc.executeJavaScript('document.querySelector("#q")?.value || ""').catch(()=>'');
    });
    await send(history);
    await expect(card).toContainText('Open Browsing History?');
    await expect(card).toContainText('wildlife');
    await expect(win.locator('#ai-ask-always')).toBeHidden();
    expect(await filter()).toBe('');
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText('Opened Browsing History in Dexerion.');
    await expect.poll(filter).toBe('wildlife');
    await ready();
    await send(appearance);
    await expect(card).toContainText('Switch the browser to dark mode?');
    expect((await rpc('dex:settings')).theme).toBe('light');
    await win.click('#ai-ask-no');
    await expect(thread).toContainText('No browser action was taken.');
    await ready();
    expect((await rpc('dex:settings')).theme).toBe('light');
    await send(appearance);
    await expect(card).toContainText('Switch the browser to dark mode?');
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText('Switched all Dexerion windows to dark mode.');
    await expect(win.locator('#ai-sidebar')).toHaveCSS('color-scheme','dark');
    await ready();
    await send(both);
    await expect(thread).toContainText('No browser action requested.');
    await ready();
    expect((await rpc('dex:settings')).theme).toBe('dark');
    const wire=JSON.stringify(mock.requests);
    expect(wire).not.toContain(visit);
    expect(wire).not.toContain('Hidden local fixture');
  } finally {
    try {if(fx)await fx.app.close();} finally {
      if(fx)await fs.rm(fx.profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
      if(server.listening) await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
    }
  }
});

test('Dexi switches to a named workspace after confirmation and does not send workspace inventory to the provider',async()=>{
  const label='Project Rainforest';
  const secret='Private Unrelated Workspace';
  const direct='Could you take me to the Project Rainforest workspace?';
  const mock=await startAiMock({replyFor:body=>{
    const last=body.messages?.findLast(m=>m.role==='user')?.content;
    if(last===direct && body.tools?.some(t=>t.function?.name==='manage_browser_workspaces'))
      return {toolCalls:[{name:'manage_browser_workspaces',args:{action:'switch',name:label}}]};
    return 'No workspace action requested.';
  }});
  let fx;
  try {
    fx=await launchDexerion({aiBase:mock.url,chromiumSandbox:true,attempts:1});
    const {win}=fx;
    const rpc=(name,...a)=>win.evaluate(([k,a])=>window.dexerion.invoke(k,...a),[name,a]);
    await win.waitForURL(u=>u.protocol==='file:'&&u.pathname.endsWith('/shell.html'));
    const dest=await rpc('dex:workspace-create',label);
    expect(dest.id).toBeTruthy();
    expect((await rpc('dex:workspace-create',secret)).id).toBeTruthy();
    expect(await rpc('dex:workspace-switch','main')).toBe(true);
    await rpc('dex:ai-key-set','nvapi-e2e-workspace-key');
    await rpc('dex:ai-open');
    const input=win.locator('#ai-input'),card=win.locator('#ai-ask'),thread=win.locator('#ai-messages');
    await input.fill(direct);await input.press('Enter');
    await expect(card).toContainText('Switch to “'+label+'”?');
    await expect(win.locator('#ai-ask-always')).toBeHidden();
    expect((await rpc('dex:get-state')).activeWorkspace).toBe('main');
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText('Switched to “'+label+'”.');
    expect((await rpc('dex:get-state')).activeWorkspace).toBe(dest.id);
    expect(JSON.stringify(mock.requests)).not.toContain(secret);
  } finally {
    try {if(fx)await fx.app.close();} finally {
      if(fx)await fs.rm(fx.profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
    }
  }
});

test('Dexi saves a named session from ordinary language without waking or disclosing workspace tabs',async()=>{
  const typed='Please keep this group of tabs so I can pick up later. Name the saved session “Evening work”.';
  const mismatch='Keep this group of tabs for tomorrow under the name Work on Tuesday.';
  const label='Evening work', name='save_workspace_session';
  const mock=await startAiMock({replyFor:body=>{
    if ([typed,mismatch].includes(body.messages?.at(-1)?.content) && body.tools?.some(t=>t.function?.name===name))
      return {toolCalls:[{name,args:{name:label}}]};
    return 'No session action requested.';
  }});
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'dexerion-dexi-session-'));
  const shown='http://127.0.0.1:9/visible-private-fixture';
  const hidden='http://127.0.0.1:9/separate-workspace-fixture';
  const secret='http://127.0.0.1:9/excluded?access_token=sample-only';
  const other='142f0361-5f83-486d-b225-c7de88611967';
  let fx;
  try {
    await fs.writeFile(path.join(profile,'settings.json'),JSON.stringify({
      onboardingDecision:'finished',restoreSession:true,welcomeDaily:false,
    }));
    await fs.writeFile(path.join(profile,'tabs.json'),JSON.stringify({windows:[{
      activeIndex:3,activeWorkspace:'main',accountId:'default',workspaces:[{id:'main',name:'Main'},{id:other,name:'Other'}],
      tabs:[{url:shown,workspaceId:'main'},{url:hidden,workspaceId:other},
        {url:secret,workspaceId:'main'},{url:'dexerion://newtab',workspaceId:'main'}],
    }]}));
    fx=await launchDexerion({aiBase:mock.url,profile,chromiumSandbox:true,attempts:1});
    const {app,win}=fx;
    const rpc=(name,...a)=>win.evaluate(([k,a])=>window.dexerion.invoke(k,...a),[name,a]);
    const file=path.join(profile,'Accounts','default','saved-sessions.json');
    const input=win.locator('#ai-input'),card=win.locator('#ai-ask'),thread=win.locator('#ai-messages');
    await rpc('dex:ai-key-set','nvapi-e2e-saved-session-key');
    await rpc('dex:ai-open');
    async function send(){await input.fill(typed);await input.press('Enter');await expect(card).toContainText('Save session “'+label+'”?');}
    await input.fill(mismatch);
    await input.press('Enter');
    await expect(thread).toContainText('I couldn’t match that to one supported browser action.');
    await expect(card).toBeHidden();
    await expect(fs.stat(file)).rejects.toMatchObject({code:'ENOENT'});
    await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
    await send();
    await expect(card).toContainText('Save 1 eligible web tab');
    await expect(win.locator('#ai-ask-always')).toBeHidden();
    await win.click('#ai-ask-no');
    await expect(thread).toContainText('No browser action was taken.');
    await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
    await expect(fs.stat(file)).rejects.toMatchObject({code:'ENOENT'});
    await send();
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText('Saved “'+label+'” to Saved Sessions.');
    const saved=JSON.parse(await fs.readFile(file,'utf8'));
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({name:label,tabCount:1,tabs:[{url:shown}]});
    expect(await app.evaluate(({webContents},url)=>webContents.getAllWebContents().some(w=>w.getURL()===url),hidden)).toBe(false);
    const wire=JSON.stringify(mock.requests);
    expect(wire).not.toContain(shown);
    expect(wire).not.toContain(hidden);
    expect(wire).not.toContain(secret);
  } finally {
    try {if(fx)await fx.app.close();} finally {
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
    }
  }
});

test('the Dexi sidebar keeps explicit site, Reading List and workspace requests on the correct route',async()=>{
  const site='Make me a website that can show bookmarks';
  const reading='Could you save this to the reading list?';
  const workspace='Make a study workspace for me';
  const explicitSave='I’d like this page saved to my Reading List for later.';
  const title='Bookmark Display Fixture';
  const fixtureSite={kind:'site',title,description:'An example display with no saved bookmarks.',
    files:[{path:'index.html',content:'<!doctype html><html lang="en"><head><meta charset="utf-8"><title>'+title+'</title></head><body><main><h1>Bookmarks</h1><p>No private records are included.</p></main></body></html>'}]};
  const mock=await startAiMock({replyFor:body=>{
    const prompt=body.messages?.findLast(m=>m.role==='user')?.content;
    if(prompt===explicitSave && body.tools?.some(t=>t.function?.name==='save_to_reading_list')) {
      return {toolCalls:[{name:'save_to_reading_list',args:{}}]};
    }
    if(prompt!==site) return 'This request took the wrong path.';
    if(body.tools?.some(t=>t.function?.name==='manage_bookmarks')) {
      return {toolCalls:[{name:'manage_bookmarks',args:{action:'list'}}]};
    }
    return 'Here is the sample site.\n\n```dex-artifact\n'+JSON.stringify(fixtureSite)+'\n```';
  }});
  let fx;
  try {
    fx=await launchDexerion({aiBase:mock.url,chromiumSandbox:true,attempts:1});
    const {app,win}=fx;
    const rpc=(name,...args)=>win.evaluate(([name,args])=>window.dexerion.invoke(name,...args),[name,args]);
    await rpc('dex:ai-key-set','nvapi-e2e-dexi-route-key');
    await rpc('dex:ai-open');
    const input=win.locator('#ai-input'),thread=win.locator('#ai-messages'),card=win.locator('#ai-ask');
    async function send(text){await input.fill(text);await input.press('Enter');}
    async function ready(){await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');}
    await send(site);
    await expect(thread.locator('.dxa-card[data-kind="site"]').first()).toContainText(title);
    await expect(card).toBeHidden();
    await ready();
    await send(reading);
    await expect(thread).toContainText('Nothing was saved.');
    await expect(card).toBeHidden();
    await ready();
    await send(workspace);
    await expect(thread).toContainText('use the workspace menu in the sidebar. Nothing was created.');
    await expect(card).toBeHidden();
    await ready();
    await expect(thread.locator('.dxa-card[data-kind="report"]')).toHaveCount(0);
    const localPageOpened=await app.evaluate(({webContents})=>webContents.getAllWebContents()
      .some(w=>/^dexerion:\/\/(?:reading|bookmarks)(?:[/?#]|$)/.test(w.getURL())));
    expect(localPageOpened).toBe(false);
    // The ambiguous follow-up stayed local. A later unambiguous save still
    // calls the actual native provider tool, despite the earlier site card.
    const url=new URL('/article?local-reading-fixture',mock.url).href;
    const tab=await rpc('dex:new-tab',url,false);
    await expect.poll(async()=>(await rpc('dex:get-state')).tabs.find(t=>t.id===tab)?.loading).toBe(false);
    await send(explicitSave);
    await expect(card).toContainText('Save the current page to Reading List?');
    await win.click('#ai-ask-no');
    await expect(thread).toContainText('No browser action was taken.');
    await ready();
    const requests=mock.requests.map(({body})=>body);
    expect(requests.some(body=>body.messages?.some(m=>m.role==='user'&&m.content===site))).toBe(true);
    expect(requests.some(body=>body.messages?.at(-1)?.content===explicitSave &&
      body.tools?.some(t=>t.function?.name==='save_to_reading_list'))).toBe(true);
    expect(JSON.stringify(requests)).not.toContain('local-reading-fixture');
    for(const body of requests) {
      if(body.messages?.at(-1)?.content===site) expect(body.tools?.some(tool=>tool.function?.name==='manage_bookmarks')).not.toBe(true);
      expect(body.messages?.some(m=>m.role==='user'&&[reading,workspace].includes(m.content))).not.toBe(true);
    }
  } finally {
    try {if(fx)await fx.app.close();} finally {
      if(fx)await fs.rm(fx.profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
    }
  }
});

test('Dexi saves only the requested active article to Reading List after confirmation',async()=>{
  const typed='Could you save the page I’m on to my Reading List for later?';
  const skill='save_to_reading_list';
  const server=http.createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<title>Private reading fixture</title><article>Sample article</article>');});
  const mock=await startAiMock({replyFor:body=>
    body.messages?.at(-1)?.content===typed && body.tools?.some(t=>t.function?.name===skill)
      ? {toolCalls:[{name:skill,args:{}}]}:'Unexpected assistant route.'});
  let fx;
  try {
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
    fx=await launchDexerion({aiBase:mock.url,chromiumSandbox:true,attempts:1});
    const {app,win,profile}=fx;
    const url='http://127.0.0.1:'+server.address().port+'/current-article';
    const pathToList=path.join(profile,'Accounts','default','readingList.json');
    const rpc=(name,...a)=>win.evaluate(([k,a])=>window.dexerion.invoke(k,...a),[name,a]);
    await rpc('dex:new-tab',url,false);
    await expect.poll(()=>app.evaluate(({webContents},u)=>webContents.getAllWebContents()
      .some(w=>w.getURL()===u && w.getTitle()==='Private reading fixture' && !w.isLoadingMainFrame()),url)).toBe(true);
    await rpc('dex:ai-key-set','nvapi-e2e-reading-key');
    await rpc('dex:ai-open');
    const input=win.locator('#ai-input'),card=win.locator('#ai-ask'),thread=win.locator('#ai-messages');
    const send=async()=>{await input.fill(typed);await input.press('Enter');await expect(card).toContainText('Save the current page to Reading List?');};
    const saved=async()=>{try{return JSON.parse(await fs.readFile(pathToList,'utf8'));}catch(error){if(error.code==='ENOENT')return [];throw error;}};
    await send();
    await expect(win.locator('#ai-ask-always')).toBeHidden();
    expect(await saved()).toEqual([]);
    await win.click('#ai-ask-no');
    await expect(thread).toContainText('No browser action was taken.');
    await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
    expect(await saved()).toEqual([]);
    await send();
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText('Saved to reading list.');
    expect(await saved()).toMatchObject([{url,title:'Private reading fixture',read:false}]);
    const wire=JSON.stringify(mock.requests);
    expect(wire).not.toContain(url);
    expect(wire).not.toContain('Private reading fixture');
  } finally {
    try {if(fx)await fx.app.close();} finally {
      if(fx)await fs.rm(fx.profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
      if(server.listening)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
    }
  }
});

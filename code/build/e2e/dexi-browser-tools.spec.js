'use strict';
const {test,expect}=require('@playwright/test');
const fs=require('node:fs/promises');
const http=require('node:http');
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

'use strict';
const { test, expect }=require('@playwright/test');
const {createServer}=require('node:http');
const fs=require('node:fs/promises');
const {launchDexerion}=require('./app');

test('typed sidebar requests star only the current tab, keep existing stars and open local bookmarks without a key',async()=>{
  const server=createServer((req,res)=>{res.setHeader('content-type','text/html');res.end('<title>My bookmark fixture</title>Dexi bookmark test');});
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/page';
  let fixture;
  try {
    fixture=await launchDexerion({chromiumSandbox:true,attempts:1});
    const {app,win}=fixture, rpc=(name,...args)=>win.evaluate(([k,a])=>window.dexerion.invoke(k,...a),[name,args]);
    await win.waitForURL(u=>u.protocol==='file:' && u.pathname.endsWith('/shell.html'));
    await rpc('dex:new-tab',url,false);
    await expect.poll(()=>app.evaluate(({webContents},url)=>webContents.getAllWebContents().some(w=>w.getURL()===url && !w.isLoadingMainFrame()),url)).toBe(true);
    expect(await rpc('dex:is-bookmarked',url)).toBe(false);
    await rpc('dex:ai-open');
    async function ask(text,result){
      const input=win.locator('#ai-input');await input.fill(text);await input.press('Enter');
      await expect(win.locator('#ai-messages')).toContainText(result);
      await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
    }
    await ask('Can you star this page in the sidebar?','Starred this page in your bookmarks.');
    expect(await rpc('dex:is-bookmarked',url)).toBe(true);
    await ask('Add this page to my bookmarks','This page is already starred');
    expect(await rpc('dex:is-bookmarked',url)).toBe(true);
    const drive='https://drive.google.com/drive/u/0/my-drive';
    await rpc('dex:bookmark-add',{url:drive,title:'My Drive',favicon:'data:image/png;base64,AA=='});
    expect(await rpc('dex:is-bookmarked',drive)).toBe(true);
    await ask('could you help me remove the google drive starred tab?','Removed the matching star from your Dexerion bookmarks.');
    expect(await rpc('dex:is-bookmarked',drive)).toBe(false);
    expect(await rpc('dex:is-bookmarked',url)).toBe(true);
    await expect.poll(()=>app.evaluate(({webContents},url)=>webContents.getAllWebContents().some(w=>w.getURL()===url),url)).toBe(true);
    await ask('Show me my starred pages','Opened your Bookmarks library.');
    await expect.poll(()=>app.evaluate(({webContents})=>webContents.getAllWebContents().some(w=>w.getURL().startsWith('dexerion://bookmarks')))).toBe(true);
  } finally {
    try {if(fixture) await fixture.app.close();} finally {
      if(fixture)await fs.rm(fixture.profile,{recursive:true,force:true,maxRetries:5});
      await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
    }
  }
});

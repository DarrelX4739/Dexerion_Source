'use strict';
const {test,expect}=require('@playwright/test');
const {createServer}=require('node:http');
const fs=require('node:fs/promises');
const {launchDexerion}=require('./app');

test('Dexi clears only browsing history and only after an explicit one-time approval',async()=>{
  const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<title>Browsing history fixture</title>Local test');});
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/test-history';
  let fixture;
  try {
    fixture=await launchDexerion({chromiumSandbox:true,attempts:1});
    const {app,win}=fixture;
    const rpc=(name,...args)=>win.evaluate(([key,p])=>window.dexerion.invoke(key,...p),[name,args]);
    await win.waitForURL(u=>u.protocol==='file:'&&u.pathname.endsWith('/shell.html'));
    expect((await rpc('dex:ai-status')).hasKey).toBe(false);
    await rpc('dex:new-tab',url,false);
    const hasHistory=async()=>(await rpc('dex:history','',200)).some(row=>row.url===url);
    await expect.poll(hasHistory).toBe(true);
    await rpc('dex:bookmark-add',{title:'History fixture bookmark',url,favicon:'data:image/png;base64,AA=='});
    await rpc('dex:new-tab','dexerion://history',false);
    const historyPage=()=>app.evaluate(async ({webContents})=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL()==='dexerion://history');
      if (!wc) return '';
      return wc.executeJavaScript('document.getElementById("list")?.textContent || ""').catch(()=>'');
    });
    await expect.poll(historyPage).toContain(url);
    await rpc('dex:ai-open');
    const input=win.locator('#ai-input'),card=win.locator('#ai-ask'),thread=win.locator('#ai-messages');
    async function ask() {
      await input.fill('ok can you go into my history and clear everything?');
      await input.press('Enter');
      await expect(card).toBeVisible();
      await expect(card).toContainText(/clear.*history/i);
      await expect(win.locator('#ai-ask-always')).toBeHidden();
      await expect(win.locator('#ai-ask-no')).toBeFocused();
      expect(await hasHistory()).toBe(true);
    }
    await ask();
    await win.click('#ai-ask-no');
    await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
    expect(await hasHistory()).toBe(true);
    await ask();
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText(/(?:cleared .*history|history (?:was|has been) cleared)/i);
    await expect.poll(hasHistory).toBe(false);
    await expect.poll(historyPage).toContain('No history yet');
    expect(await rpc('dex:is-bookmarked',url)).toBe(true);
    expect(await app.evaluate(({webContents},url)=>webContents.getAllWebContents().some(w=>w.getURL()===url),url)).toBe(true);
  } finally {
    try {if(fixture) await fixture.app.close();} finally {
      if(fixture)await fs.rm(fixture.profile,{recursive:true,force:true,maxRetries:5});
      await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
    }
  }
});

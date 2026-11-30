'use strict';
const {test,expect}=require('@playwright/test');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {launchDexerion}=require('./app');

test('Dexi lists local extension status and opens their manager without a provider or changing any extension',async()=>{
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'dexi-extension-composer-'));
  let app;
  try {
    // Seed disabled inventory only. No installed code is run, copied or fetched.
    const mockName='Local disabled fixture';
    const privateDiagnostic='hidden-test-extension-filesystem-path';
    await fs.writeFile(path.join(profile,'extensions.json'),JSON.stringify([
      {name:mockName,managementId:'fixture-only',enabled:false,path:privateDiagnostic,version:'1.0',manifestVersion:3},
    ]));
    const fixture=await launchDexerion({profile,chromiumSandbox:true,attempts:1});
    app=fixture.app;
    const {win}=fixture;
    const rpc=(channel,...args)=>win.evaluate(([channel,args])=>window.dexerion.invoke(channel,...args),[channel,args]);
    await win.waitForURL(url=>url.protocol==='file:' && url.pathname.endsWith('/shell.html'));
    expect((await rpc('dex:ai-status')).hasKey).toBe(false);
    await rpc('dex:ai-open');
    const input=win.locator('#ai-input'),thread=win.locator('#ai-messages');
    const ask=async(text,reply)=>{
      await input.fill(text);
      await input.press('Enter');
      await expect(thread).toContainText(reply);
      await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
    };
    await ask('Which browser extensions do I have installed?',mockName+': Disabled');
    await expect(thread).not.toContainText(privateDiagnostic);
    await ask('Open the extension manager','Opened Extensions settings.');
    await expect.poll(()=>app.evaluate(({webContents})=>webContents.getAllWebContents()
      .some(w=>/^dexerion:\/\/extensions\/?$/.test(w.getURL())))).toBe(true);
    expect((await rpc('dex:ext-list')).map(x=>[x.name,x.enabled])).toEqual([[mockName,false]]);
  } finally {
    try {if(app)await app.close();}
    finally {await fs.rm(profile,{recursive:true,force:true,maxRetries:5});}
  }
});

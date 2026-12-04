'use strict';
const {test,expect}=require('@playwright/test');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {launchDexerion}=require('./app');
const {startAiMock}=require('./ai-mock');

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

test('a connected Dexi chooses extension tools in chat and keeps inventory local',async()=>{
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'dexi-extension-provider-'));
  const fixtureName='Connected extension fixture', fixturePath='fixture-only-extension-path';
  const list='Could you tell me which plug-ins this browser has?';
  const open='Take me to where I can manage the browser plug-ins.';
  const follow='Thanks, that is all for now.';
  const mock=await startAiMock({replyFor(body){
    const prompt=body.messages?.findLast(m=>m.role==='user')?.content;
    if (prompt===follow) return 'Ordinary chat still works.';
    const offered=body.tools?.map(x=>x.function?.name)??[];
    if (![list,open].includes(prompt) || !['manage_extensions','make_report','make_site'].every(n=>offered.includes(n)))
      return 'No extension tool selected.';
    return {toolCalls:[{name:'manage_extensions',args:{action:prompt===open?'open':'list'}}]};
  }});
  let app;
  try {
    const file=path.join(profile,'extensions.json');
    // Seed the stored form so the normal restore-time save is byte-stable.
    // Comparing an early snapshot of unnormalized bytes races that save.
    const initial=JSON.stringify([
      {name:fixtureName,managementId:'connected-fixture-only',enabled:false,path:fixturePath,version:'1.0',manifestVersion:3,ids:{}},
    ],null,2);
    await fs.writeFile(file,initial);
    const fx=await launchDexerion({profile,aiBase:mock.url,chromiumSandbox:true,attempts:1});
    app=fx.app;
    expect(await fs.readFile(file,'utf8')).toBe(initial);
    const win=fx.win,rpc=(channel,...args)=>win.evaluate(([channel,args])=>window.dexerion.invoke(channel,...args),[channel,args]);
    await rpc('dex:ai-key-set','nvapi-e2e-extensions-inventory');
    await rpc('dex:ai-open');
    const input=win.locator('#ai-input'),thread=win.locator('#ai-messages'),card=win.locator('#ai-ask');
    const say=async(text)=>{
      await input.fill(text);
      await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
      await input.press('Enter');
    };
    const manager=()=>app.evaluate(({webContents})=>webContents.getAllWebContents()
      .some(w=>/^dexerion:\/\/extensions\/?$/.test(w.getURL())));
    await say(list);
    await expect(card).toContainText('Show installed extensions here?');
    await expect(win.locator('#ai-ask-always')).toBeHidden();
    await expect(thread).not.toContainText(fixtureName);
    await win.click('#ai-ask-no');
    await expect(thread).toContainText('No browser action was taken.');
    await expect(thread).not.toContainText(fixtureName);
    await say(list);
    await expect(card).toContainText('Show installed extensions here?');
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText(fixtureName+': Disabled');
    await expect(thread).not.toContainText(fixturePath);
    await say(open);
    await expect(card).toContainText('Open the Extensions manager?');
    expect(await manager()).toBe(false);
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText('Opened Extensions settings.');
    await expect.poll(manager).toBe(true);
    await say(follow);
    await expect(thread).toContainText('Ordinary chat still works.');
    const wire=JSON.stringify(mock.requests);
    expect(wire).not.toContain(fixtureName);
    expect(wire).not.toContain(fixturePath);
    expect(await fs.readFile(file,'utf8')).toBe(initial);
    expect((await rpc('dex:ext-list')).map(x=>[x.name,x.enabled])).toEqual([[fixtureName,false]]);
  } finally {
    try {if(app)await app.close();}
    finally {
      try {await fs.rm(profile,{recursive:true,force:true,maxRetries:5});}
      finally {await mock.close();}
    }
  }
});

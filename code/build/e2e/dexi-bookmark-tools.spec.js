'use strict';
const {test,expect}=require('@playwright/test');
const fs=require('node:fs/promises');
const {launchDexerion}=require('./app');
const {startAiMock}=require('./ai-mock');

test('provider function call shows local bookmarks after confirmation, never returning bookmark data or accepting an arbitrary URL',async()=>{
  const prompt='Could you give me a quick rundown of the websites I saved in my bookmarks?';
  const unsafe='Could you pull up the work bookmark that I saved?';
  const followup='What is the capital of Italy?';
  const title='Very Private Bookmark Fixture';
  const secret='https://example.test/local-profile-only?key=demo-secret';
  const mock=await startAiMock({replyFor:body=>{
    const user=body.messages?.findLast(m=>m.role==='user');
    if(user?.content===prompt) {
      if(!body.tools?.some(t=>t.function?.name==='manage_bookmarks')) return 'Bookmark tool is not registered.';
      return {toolCalls:[{name:'manage_bookmarks',args:{action:'list'}}]};
    }
    if(user?.content===unsafe) return {toolCalls:[{name:'manage_bookmarks',args:{action:'open_saved',name:'https://example.test/unapproved'}}]};
    if(user?.content===followup) return 'Rome.';
    return 'No action.';
  }});
  let fixture;
  try {
    fixture=await launchDexerion({aiBase:mock.url,chromiumSandbox:true,attempts:1});
    const {win}=fixture;
    const rpc=(name,...args)=>win.evaluate(([k,a])=>window.dexerion.invoke(k,...a),[name,args]);
    await rpc('dex:ai-key-set','nvapi-e2e-bookmarks-key');
    await rpc('dex:bookmark-add',{url:secret,title,favicon:'data:image/png;base64,AA=='});
    await rpc('dex:ai-open');
    const input=win.locator('#ai-input'),card=win.locator('#ai-ask'),thread=win.locator('#ai-messages');
    async function ask(text) {await input.fill(text);await input.press('Enter');}
    await ask(prompt);
    await expect(card).toContainText('Show your recent starred pages here?');
    await expect(win.locator('#ai-ask-always')).toBeHidden();
    await expect(thread).not.toContainText(title);
    const sent=mock.requests.filter(req=>req.body.messages?.some(m=>m.content===prompt));
    expect(sent).toHaveLength(1);
    expect(sent[0].body.messages.filter(m=>m.role==='user').map(m=>m.content)).toEqual([prompt]);
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText(title);
    await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
    const before=await rpc('dex:get-state');
    await ask(unsafe);
    await expect.poll(()=>mock.requests.some(req=>req.body.messages?.some(m=>m.content===unsafe))).toBe(true);
    await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
    await expect(card).toBeHidden();
    expect((await rpc('dex:get-state')).tabs).toEqual(before.tabs);
    await ask(followup);
    await expect(thread).toContainText('Rome.');
    const providerWire=JSON.stringify(mock.requests);
    expect(providerWire).not.toContain(secret);
    expect(providerWire).not.toContain(title);
  } finally {
    try { if(fixture) await fixture.app.close(); } finally {
      if(fixture) await fs.rm(fixture.profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
    }
  }
});

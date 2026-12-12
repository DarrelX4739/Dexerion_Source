'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launchDexerion } = require('./app');

test('Dexi task confirmation requires a fresh press after sending with Enter', async ({}, info) => {
  // A disposable keyless Tasks profile; no provider requests or production
  // data. Playwright generates trusted Chromium key events in the owned shell;
  // this is a regression on button consent, not an OS or physical input claim.
  const { app, win, profile } = await launchDexerion({ chromiumSandbox:true, attempts:2 });
  let owner, enterHeld = false;
  const receipt = [];
  try {
    const rpc = (channel,...args) => win.evaluate(([name,params])=>window.dexerion.invoke(name,...params),[channel,args]);
    expect((await rpc('dex:ai-status')).hasKey).toBe(false);
    owner = await app.browserWindow(win);
    expect(await win.evaluate(()=>window.DexSidebarRailSettings.apply({railMode:'compact',railAnimate:false}))).toBe(true);
    await rpc('dex:ai-open');
    const composer=win.locator('#ai-input'), card=win.locator('#ai-ask'), accept=win.locator('#ai-ask-yes');
    const messages=win.locator('#ai-messages .ai-message.model');
    const taskFile=path.join(profile,'Accounts','default','tasks.json');
    const taskBytes=()=>fs.readFile(taskFile,'utf8').catch(e=>{ if(e.code==='ENOENT')return null;throw e; });
    for(const [width,suffix] of [[520,'notebook'],[1100,'folder']]) await test.step('A held Enter cannot accept the focused Tasks card at '+width+' CSS px',async()=>{
      await owner.evaluate((w,x)=>w.setContentSize(x,640),width);
      await expect.poll(()=>win.evaluate(()=>innerWidth)).toBe(width);
      await expect(card).toBeHidden();
      await expect(composer).toBeEditable();
      const tasksBefore=await rpc('dex:tasks-list'), bytesBefore=await taskBytes(), replies=await messages.count();
      const first='Review the '+suffix, second='Pack the '+suffix;
      await composer.fill('Add a task due 2032-05-03 at 09:30 local time called '+first+
        ' and add another task called '+second+' due 2032-05-04 at 19:00');
      await expect(composer).toBeFocused();
      const observed=await win.evaluateHandle(()=>{
        const records=[],controller=new AbortController();
        const collect=e=>{
          const id=e.target?.id;
          if (!['ai-input','ai-ask-yes'].includes(id)) return;
          if (e.type==='click'||e.key==='Enter') records.push([e.type,id,e.isTrusted,!!e.repeat]);
        };
        for(const type of ['keydown','keyup','click']) window.addEventListener(type,collect,{capture:true,signal:controller.signal});
        return {records,controller};
      });
      const keys = () => observed.evaluate(o=>o.records);
      try {
        await win.keyboard.down('Enter');
        enterHeld=true;
        await expect(card).toBeVisible();
        await expect(card).toContainText('Add these 2 tasks?');
        await expect(card).toContainText(first);
        await expect(card).toContainText(second);
        await expect(accept).toBeFocused();
        // Continue holding the first gesture; never focus or click Allow
        // in the negative phase. The browser delivers repeat:true after the
        // genuine focus transfer from composer to dialog.
        for(let n=0;n<3;n++) await win.keyboard.down('Enter');
        await win.keyboard.up('Enter');
        enterHeld=false;
        expect(await keys()).toEqual([
          ['keydown','ai-input',true,false],
          ['keydown','ai-ask-yes',true,true], ['keydown','ai-ask-yes',true,true], ['keydown','ai-ask-yes',true,true],
          ['keyup','ai-ask-yes',true,false],
        ]);
        await expect(card).toBeVisible();
        await expect(accept).toBeFocused();
        expect(await rpc('dex:tasks-list')).toEqual(tasksBefore);
        expect(await taskBytes()).toBe(bytesBefore);

        // The deliberate post-release keydown is a separate user gesture,
        // preserving keyboard accessibility. Focus is still app-selected.
        await win.keyboard.press('Enter');
        await expect(card).toBeHidden();
        await expect(messages).toHaveCount(replies+1);
        await expect(messages.last()).toContainText('Added 2 tasks to Dexerion');
        const tasks=await rpc('dex:tasks-list');
        expect(tasks).toHaveLength(tasksBefore.length+2);
        expect(tasks.filter(t=>!tasksBefore.some(seed=>seed.id===t.id)).map(t=>t.title).sort())
          .toEqual([first,second].sort());
        expect((await keys()).filter(x=>x[0]==='keydown').at(-1)).toEqual(['keydown','ai-ask-yes',true,false]);
        const afterBytes=await taskBytes();
        expect(afterBytes).not.toBe(bytesBefore);
        expect(JSON.parse(afterBytes).map(t=>t.id).sort()).toEqual(tasks.map(t=>t.id).sort());
        receipt.push({width,trustedComposerPress:true,trustedRepeatsOnFocusedConsent:3,
          consentStayedOpenAfterRelease:true,writesBeforeFreshPress:0,exactWritesAfterFreshPress:2,verifiedDisk:true});
      } finally {
        if(enterHeld){await win.keyboard.up('Enter').catch(()=>{});enterHeld=false;}
        try{await observed.evaluate(o=>o.controller.abort());}finally{await observed.dispose();}
      }
    });
  } finally {
    try {
      if(owner)await owner.dispose().catch(()=>{});
      await app.close().catch(()=>{});
    } finally {
      await info.attach('dexi-consent-fresh-keyboard-gesture',{contentType:'application/json',body:JSON.stringify(receipt)});
    }
  }
});

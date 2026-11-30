'use strict';
const { test, expect }=require('@playwright/test');
const fs=require('node:fs/promises');
const { launchDexerion }=require('./app');

test('Dexi chat directly controls native account tasks and the focus timer without a provider',async()=>{
  const {app,win,profile}=await launchDexerion({chromiumSandbox:true,attempts:1});
  const rpc=(channel,...args)=>win.evaluate(([name,params])=>window.dexerion.invoke(name,...params),[channel,args]);
  try {
    await win.waitForURL(u=>u.protocol==='file:'&&u.pathname.endsWith('/shell.html'));
    expect((await rpc('dex:ai-status')).hasKey).toBe(false);
    await rpc('dex:ai-open');
    const thread=win.locator('#ai-messages');
    const input=win.locator('#ai-input');
    async function ask(text,reply){
      await input.fill(text);
      await input.press('Enter');
      await expect(thread).toContainText(reply);
      await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
    }
    await ask('Add a task to pack my bag due 2030-01-01 at 09:30 with high priority','Added pack my bag to your tasks for 2030-01-01 at 09:30.');
    let tasks=await rpc('dex:tasks-list');
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({title:'pack my bag',priority:'high',hasTime:true,done:false});
    await ask('List my tasks','Your open tasks:');
    await ask('Complete task pack my bag','Completed pack my bag.');
    expect((await rpc('dex:tasks-list'))[0].done).toBe(true);
    await ask('Reopen task pack my bag','Reopened pack my bag.');
    expect((await rpc('dex:tasks-list'))[0].done).toBe(false);

    const request='Can you help me make a task for going to the band camp info session tomorrow due at 1230 high priority also add another task due today at 7pm called pack for band camp high priority as well';
    const card=win.locator('#ai-ask');
    await input.fill(request);
    await input.press('Enter');
    await expect(card).toContainText('Add these 2 tasks?');
    await expect(card).toContainText('12:30');
    await expect(card).toContainText('19:00');
    await expect(card).toContainText('high priority');
    expect(await rpc('dex:tasks-list')).toHaveLength(1);
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText('Added 2 tasks to Dexerion');
    const batchRows=(await rpc('dex:tasks-list')).filter(t=>t.title.includes('band camp'));
    expect(batchRows).toHaveLength(2);
    expect(batchRows.map(t=>[t.title,t.priority,new Date(t.dueMs).getHours(),new Date(t.dueMs).getMinutes()]))
      .toEqual([['pack for band camp','high',19,0],['going to the band camp info session','high',12,30]]);
    await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
    await ask('add them in dexerion','no recent unsubmitted task list');
    expect(await rpc('dex:tasks-list')).toHaveLength(3);

    await ask('ok can you please dont make a new task for sunning hte clothes due 7 pm','No task was added.');
    expect(await rpc('dex:tasks-list')).toHaveLength(3);

    const before=await rpc('dex:pomo-state');
    await ask('Start a 20-minute Pomodoro','The work timer is running with');
    const started=await rpc('dex:pomo-state');
    expect(started).toMatchObject({phase:'work',running:true,workMin:before.workMin});
    await ask('Pause my Pomodoro','The work timer is paused with');
    expect((await rpc('dex:pomo-state')).running).toBe(false);
    await ask('Resume my Pomodoro','The work timer is running with');
    expect((await rpc('dex:pomo-state')).running).toBe(true);
    await ask('Stop my Pomodoro','The Pomodoro timer is idle.');
    expect(await rpc('dex:pomo-state')).toMatchObject({phase:'idle',running:false});

    // Privileged internal pages are not the top-level chat composer.
    await rpc('dex:new-tab','dexerion://settings',false);
    await expect.poll(()=>app.evaluate(({webContents})=>{
      const page=webContents.getAllWebContents().find(w=>w.getURL().startsWith('dexerion://settings'));
      return page?.executeJavaScript(`window.dexerion.invoke('dex:ai-native-action',{text:'Start a Pomodoro',preview:true}).then(()=>false,()=>true)`).catch(()=>false);
    })).toBe(true);
    expect((await rpc('dex:pomo-state')).phase).toBe('idle');
  } finally {
    try {await app.close();} finally {await fs.rm(profile,{recursive:true,force:true,maxRetries:5});}
  }
});

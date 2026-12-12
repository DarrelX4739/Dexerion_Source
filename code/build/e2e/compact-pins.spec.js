'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const http = require('node:http');
const fs = require('node:fs/promises');

test('compact pin rail discloses without widening or waking, reuses tabs and safely unpins across restart', async ({}, info) => {
  const visits = new Map();
  const titles = { ordinary:'Ordinary', origin:'First pin', moved:'First pin moved', calm:'Sleeping pin', spare:'Unopened pin', saved:'Saved only' };
  const fixture = http.createServer((req,res) => {
    const key = new URL(req.url,'http://localhost').pathname.slice(1);
    if (titles[key]) visits.set(key,(visits.get(key)||0)+1);
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    res.end('<!doctype html><title>'+(titles[key]||'Fixture')+'</title><input id="outside" aria-label="Native page input" style="margin:16px">');
  });
  await new Promise(resolve => fixture.listen(0,'127.0.0.1',resolve));
  const base = 'http://127.0.0.1:'+fixture.address().port+'/';
  const visitsFor = key => visits.get(key) || 0;
  let run, profile;
  const invoke = (name,...args) => run.win.evaluate(([op,a]) => window.dexerion.invoke(op,...a),[name,args]);
  const state = () => invoke('dex:get-state');
  const active = async () => (await state()).active;
  const at = async url => (await state()).tabs.find(t => t.url===base+url);
  const byId = async id => (await state()).tabs.find(t => t.id===id);
  const rows = id => run.win.locator('#tabs > .tab[data-tab-id="'+id+'"]');
  const rail = () => run.win.locator('#tabstrip');
  const toggle = () => run.win.locator('#compact-pin-toggle');
  const tray = () => run.win.locator('#compact-pin-items');
  const entry = id => tray().locator('[data-key="'+id+'"] .compact-pin-button');
  const liveWebContents = path => run.app.evaluate(({webContents},url)=>webContents.getAllWebContents().filter(w=>w.getURL()===url).map(w=>w.id),base+path);
  const mode = async railMode => {
    await run.win.evaluate(railMode=>window.DexSidebarRailSettings.apply({railMode}),railMode);
    await expect(rail()).toHaveCSS('width','54px');
  };
  const theme = async theme => {
    await invoke('dex:settings-save',{theme});
    await expect(run.win.locator('html')).toHaveAttribute('data-theme',theme);
  };
  const newPage = async key => {
    const id=await invoke('dex:new-tab',base+key,false);
    await expect.poll(async()=> (await byId(id))?.title).toBe(titles[key]);
    return id;
  };
  const openTray = async () => {
    await toggle().press('Enter');
    await expect(tray()).toBeVisible();
    await expect(toggle()).toHaveAttribute('aria-expanded','true');
    await expect(rail()).toHaveCSS('width','54px');
  };
  const captureRail = name => rail().screenshot({path:info.outputPath('appearance-compact-pins-'+name+'.png'),
    animations:'disabled',caret:'hide',timeout:5000});

  try {
    run=await launchDexerion({attempts:1});
    profile=run.profile;
    await expect.poll(async()=> Boolean(await active())).toBe(true);
    await mode('compact');
    await expect(toggle()).toBeHidden();
    const origin=await newPage('origin');
    expect(await invoke('dex:tab-pin',origin,true)).toBe(true);
    await expect(toggle()).toHaveAttribute('aria-current','page');
    await expect(toggle()).toHaveAccessibleName(/Current pinned tab: First pin/);
    await expect(rows(origin)).toHaveCount(0);
    const ordinary=await newPage('ordinary');
    await openTray();
    await expect(tray().locator(':scope > li')).toHaveCount(1);
    await run.win.keyboard.press('Tab');
    await expect(entry(origin)).toBeFocused();
    await run.win.keyboard.press('Escape');
    await expect(toggle()).toBeFocused();
    await expect(tray()).toBeHidden();

    // A continued click at the old tray position must not hit a tab or New
    // Tab that moves under the pointer after the first click.
    const beforeGesture=(await state()).tabs.map(t=>t.id).sort();
    await openTray();
    await entry(origin).dblclick();
    await expect.poll(active).toBe(origin);
    await expect(tray()).toBeHidden();
    expect((await state()).tabs.map(t=>t.id).sort()).toEqual(beforeGesture);
    await invoke('dex:activate-tab',ordinary);

    // Pin directly, then navigate the retained tab: its original bookmark is
    // represented by its tab ID, not by another visible shortcut.
    await invoke('dex:navigate',origin,base+'moved');
    await expect.poll(async()=> (await byId(origin))?.title).toBe(titles.moved);
    expect((await byId(origin)).sidebarBookmarkUrl).toBe(base+'origin');
    const calm=await newPage('calm');
    const spare=await newPage('spare');
    expect(await invoke('dex:tab-pin',calm,true)).toBe(true);
    expect(await invoke('dex:tab-pin',spare,true)).toBe(true);
    for(const name of ['saved','other-one','other-two','other-three','other-four','other-five','other-six']){
      await invoke('dex:bookmark-add',{url:base+name,title:name==='saved'?'Saved only':name,folder:'other'});
    }
    await invoke('dex:activate-tab',ordinary);
    await expect.poll(active).toBe(ordinary);
    await run.app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/shell.html')).setContentSize(640,420));
    await run.win.mouse.move(380,200);
    await mode('auto');
    // Any area now expands Auto, including the pin. Explicit Compact still
    // gives the same vertical tray without activating a sleeping item.
    await toggle().hover();
    await expect(rail()).toHaveClass(/rail-open/);
    await run.win.mouse.move(380,200);
    await expect(rail()).toHaveCSS('width','54px');
    await mode('compact');
    await toggle().click();
    await expect(tray()).toBeVisible();
    await expect(tray().locator('[data-kind=pin]')).toHaveCount(3);
    await expect(tray().locator('[data-key="'+base+'origin'+'"]')).toHaveCount(0);
    await expect(tray().getByRole('button',{name:'Open starred bookmark: Saved only'})).toHaveCount(1);
    await expect.poll(()=>tray().evaluate(list=>list.scrollHeight>list.clientHeight)).toBe(true);
    await captureRail('dark-open');
    // Focus and clicks go to the native webpage's real sibling WebContents.
    await run.app.evaluate(async ({webContents},url)=>{
      const page=webContents.getAllWebContents().find(w=>w.getURL()===url);
      page.focus();
      const point=await page.executeJavaScript('(()=>{const r=document.querySelector("#outside").getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()');
      page.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
      page.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});
    },base+'ordinary');
    await expect(tray()).toBeHidden();
    await expect.poll(()=>run.app.evaluate(({webContents},url)=>webContents.getAllWebContents().find(w=>w.getURL()===url)
      .executeJavaScript('document.activeElement.id'),base+'ordinary')).toBe('outside');

    // The single selection retains the page's session and WebContents.
    await mode('compact');
    await theme('light');
    const idSet=(await state()).tabs.map(t=>t.id).sort();
    const backing=await liveWebContents('moved');
    expect(backing).toHaveLength(1);
    await openTray();
    await toggle().press('ArrowDown');
    await expect(entry(origin)).toBeFocused();
    await run.win.keyboard.press('Enter');
    await expect.poll(active).toBe(origin);
    await expect(toggle()).toBeFocused();
    await expect(toggle()).toHaveAttribute('aria-current','page');
    expect(await liveWebContents('moved')).toEqual(backing);
    await expect(rows(origin)).toHaveCount(0);
    await captureRail('light-current');
    await openTray();
    await entry(origin).press('Enter');
    expect((await state()).tabs.map(t=>t.id).sort()).toEqual(idSet);
    await expect(tray()).toBeHidden();
    await openTray();
    await run.win.locator('#newtab-btn').focus();
    await expect(tray()).toBeHidden();
    await expect(run.win.locator('#newtab-btn')).toBeFocused();
    await run.win.locator('#compact-pin-unpin').press('Space');
    await expect(rows(origin).locator('.tab-select')).toBeFocused();
    expect(await active()).toBe(origin);
    expect(await liveWebContents('moved')).toEqual(backing);
    expect(await byId(origin)).toMatchObject({url:base+'moved',canBack:true,pinned:false});
    expect((await state()).starredShortcuts.rows.some(row=>row.url===base+'origin')).toBe(false);
    expect(Object.values((await state()).bookmarks.roots).flat().some(row=>row.url===base+'origin')).toBe(true);

    // Persist one ordinary active tab and two dormant pins. A click on the
    // compact disclosure itself, including after a restart, is never a wake.
    await invoke('dex:activate-tab',ordinary);
    await expect.poll(active).toBe(ordinary);
    await invoke('dex:debloat-set-idle',{ageMs:3600000});
    expect((await invoke('dex:debloat-sweep'))?.ok).toBe(true);
    await expect.poll(async()=>[(await byId(calm))?.sleeping,(await byId(spare))?.sleeping]).toEqual([true,true]);
    expect(await liveWebContents('calm')).toEqual([]);
    expect(await liveWebContents('spare')).toEqual([]);
    await run.app.close();
    run=null;
    visits.clear();
    run=await launchDexerion({attempts:1,profile});
    await expect.poll(async()=> (await at('ordinary'))?.id===await active()).toBe(true);
    const dormant=await at('calm'), unopened=await at('spare');
    expect(dormant).toMatchObject({pinned:true,lazy:true});
    expect(unopened).toMatchObject({pinned:true,lazy:true});
    await openTray();
    await expect(tray().getByRole('button',{name:'Open starred bookmark: First pin',exact:true})).toHaveCount(0);
    expect(Object.values((await state()).bookmarks.roots).flat().some(row=>row.url===base+'origin')).toBe(true);
    await expect(entry(dormant.id)).toHaveAccessibleName('Wake pinned tab: Sleeping pin');
    await expect(entry(unopened.id)).toHaveAccessibleName('Wake pinned tab: Unopened pin');
    await toggle().press('Escape');
    await openTray();
    expect(await liveWebContents('calm')).toEqual([]);
    expect(await liveWebContents('spare')).toEqual([]);
    expect([visitsFor('calm'),visitsFor('spare')]).toEqual([0,0]);
    await entry(dormant.id).press('Enter');
    await expect.poll(active).toBe(dormant.id);
    await expect.poll(()=>visitsFor('calm')).toBe(1);
    const sessionTabs=(await state()).tabs.map(t=>t.id).sort();
    await openTray();
    await entry(dormant.id).press('Enter');
    expect(visitsFor('calm')).toBe(1);
    await openTray();
    await tray().getByRole('button',{name:'Unpin tab: Unopened pin',exact:true}).press('Enter');
    await expect(rows(unopened.id).locator('.tab-select')).toBeFocused();
    expect(await active()).toBe(dormant.id);
    expect(await liveWebContents('spare')).toEqual([]);
    expect(visitsFor('spare')).toBe(0);
    expect(await byId(unopened.id)).toMatchObject({ url:base+'spare',pinned:false });
    expect((await state()).tabs.map(t=>t.id).sort()).toEqual(sessionTabs);
    await openTray();
    await expect(tray().getByRole('button',{name:'Open starred bookmark: Unopened pin'})).toHaveCount(0);
    await expect(tray().getByRole('button',{name:'Open starred bookmark: First pin'})).toHaveCount(0);
    await expect(tray().getByRole('button',{name:'Unpin tab: Unopened pin'})).toHaveCount(0);

    const saved=tray().getByRole('button',{name:'Open starred bookmark: Saved only',exact:true});
    expect(await liveWebContents('saved')).toEqual([]);
    expect(visitsFor('saved')).toBe(0);
    await saved.press('Enter');
    await expect.poll(async()=> (await at('saved'))?.pinned).toBe(true);
    await expect.poll(()=>visitsFor('saved')).toBe(1);
    const savedId=(await at('saved')).id;
    await expect.poll(active).toBe(savedId);
    await expect(rows(savedId)).toHaveCount(0);
    expect((await state()).tabs).toHaveLength(sessionTabs.length+1);
    await openTray();
    await expect(saved).toHaveCount(0);
    await entry(savedId).press('Enter');
    expect((await state()).tabs.filter(t=>t.url===base+'saved').map(t=>t.id)).toEqual([savedId]);
    expect(visitsFor('saved')).toBe(1);
  } finally {
    try { if(run) await run.app.close(); }
    finally {
      if(profile) await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
      fixture.closeAllConnections();
      await new Promise(resolve=>fixture.close(resolve));
    }
  }
});

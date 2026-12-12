'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const http = require('node:http');
const { launchDexerion } = require('./app');

test('duplicate tabs have no visible numbers and rail search preserves their state', async ({}, info) => {
  const requests = [];
  const server = http.createServer((req,res) => {
    const id = Number(/^\/tab\/(\d+)$/.exec(req.url)?.[1]);
    if (!Number.isInteger(id)) { res.writeHead(404).end(); return; }
    requests.push(id);
    const title = id < 3 ? 'Project overview' : 'Reference ' + id;
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    res.end('<!doctype html><title>'+title+'</title><p>Local fixture</p>');
  });
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',resolve);
  });
  let run;
  try {
    run = await launchDexerion({attempts:1});
    const { app, win } = run;
    const invoke = (name,...args) => win.evaluate(([name,args])=>window.dexerion.invoke(name,...args),[name,args]);
    const state = () => invoke('dex:get-state');
    await expect.poll(()=>win.evaluate(()=>Boolean(window.DexSidebarRailSettings))).toBe(true);
    await expect.poll(async()=>Boolean((await state()).active)).toBe(true);
    const startingIds=(await state()).tabs.map(t=>t.id), ids=[];
    for (let i=0;i<15;i++) ids.push(await invoke('dex:new-tab','http://127.0.0.1:'+server.address().port+'/tab/'+i,i!==0));
    for (const id of startingIds) await invoke('dex:close-tab',id);
    await expect.poll(async()=>(await state()).tabs.map(t=>[t.title,t.loading])).toEqual(
      ids.map((_,i)=>[i<3?'Project overview':'Reference '+i,false]));
    const signature = async () => {
      const s = await state();
      return { active:s.active,tabs:s.tabs.map(t=>[t.id,t.url,t.pinned,t.sleeping]), requests:requests.slice() };
    };
    const before = await signature();
    const owner=await app.browserWindow(win);
    try { await owner.evaluate(w=>w.setContentSize(760,510)); } finally { await owner.dispose(); }
    await win.evaluate(()=>window.DexSidebarRailSettings.apply({railMode:'expanded',railWidth:176}));
    const rail=win.locator('#tabstrip'), launcher=win.locator('#rail-tab-search');
    await expect(rail).toHaveClass(/rail-open/);
    const button=win.locator('.tab[data-tab-id="'+ids[0]+'"] .tab-select');
    await expect(button).toHaveAccessibleName('Project overview (127.0.0.1, tab 1)');
    await expect(button).toHaveAttribute('aria-current','page');
    await expect(button.locator('.tab-context')).toBeHidden();
    await expect(rail.locator('.tab-context-number')).toHaveCount(0);
    const titleBudget = await button.evaluate(element => {
      const title = element.querySelector('.t'), context = element.querySelector('.tab-context');
      const actual = title.getBoundingClientRect().width;
      const old = context.style.display;
      try {
        context.style.display='none';
        return { actual, withoutContext:title.getBoundingClientRect().width };
      } finally { context.style.display=old; }
    });
    expect(titleBudget.actual).toBeGreaterThan(0);
    expect(titleBudget.actual).toBeCloseTo(titleBudget.withoutContext, 4);
    await expect(launcher).toBeVisible();
    const bounds = await win.evaluate(() => {
      const rect = sel => document.querySelector(sel).getBoundingClientRect().toJSON();
      const view = document.querySelector('#rail-head');
      return {search:rect('#rail-tab-search'),workspace:rect('#workspace-btn'),head:rect('#rail-head'),
        row:rect('#tabs > .tab'),rail:rect('#tabstrip'),overflow:view.scrollWidth>view.clientWidth};
    });
    expect(bounds.search.width).toBeGreaterThanOrEqual(24);
    expect(bounds.search.height).toBeGreaterThanOrEqual(24);
    expect(bounds.workspace.width).toBeGreaterThanOrEqual(64);
    expect(bounds.workspace.right).toBeLessThanOrEqual(bounds.rail.right);
    expect(bounds.overflow).toBe(false);
    await launcher.focus();
    await win.keyboard.press('Enter');
    const search=win.getByRole('dialog',{name:'Search open tabs'});
    await expect(search.getByRole('combobox')).toBeFocused();
    await win.keyboard.press('Escape');
    await expect(search).toBeHidden();
    await expect(launcher).toBeFocused();
    expect(await signature()).toEqual(before);
    for (const theme of ['dark','light']) {
      await invoke('dex:settings-save',{theme});
      await expect.poll(()=>win.evaluate(()=>document.documentElement.dataset.theme)).toBe(theme);
      await win.screenshot({path:info.outputPath('rail-duplicate-context-'+theme+'.png'),scale:'css'});
    }
    await win.evaluate(()=>window.DexSidebarRailSettings.apply({railMode:'expanded',railWidth:248}));
    await expect(button.locator('.tab-context-host')).toBeVisible();
    await expect(button.locator('.tab-context')).toHaveText('127.0.0.1');
    await expect(rail.locator('.tab-context-number')).toHaveCount(0);
    await win.screenshot({path:info.outputPath('rail-duplicate-context-wide.png'),scale:'css'});
    await win.evaluate(()=>window.DexSidebarRailSettings.apply({railMode:'compact'}));
    await expect(rail).toHaveClass(/rail-collapsed/);
    await expect(launcher).toBeHidden();
    await expect(button.locator('.tab-context')).toBeHidden();
    await expect(rail.locator('.tab-context-number')).toHaveCount(0);
    await expect(button).toHaveAccessibleName('Project overview (127.0.0.1, tab 1)');
    expect(await signature()).toEqual(before);
    await win.screenshot({path:info.outputPath('rail-duplicate-context-compact.png'),scale:'css'});
    await info.attach('rail-context-bounds',{body:JSON.stringify({ ...bounds, titleBudget }),contentType:'application/json'});
  } finally {
    try { if (run) await run.app.close(); } finally {
      if (run) await fs.rm(run.profile,{recursive:true,force:true,maxRetries:5,retryDelay:75});
      await new Promise(resolve=>server.close(resolve));
    }
  }
});

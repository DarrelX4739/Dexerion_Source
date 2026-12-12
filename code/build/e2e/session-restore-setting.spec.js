'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { launchDexerion } = require('./app');

test('startup restore defaults on, can be turned off and back on, and keeps bookmarks and named sessions', async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'dex-restore-choice-'));
  const server = http.createServer((_req,res)=>res.end('<title>Session restart fixture</title>'));
  let run;
  const launch = () => launchDexerion({profile,attempts:2,chromiumSandbox:true});
  const rpc = (channel,...args)=>run.win.evaluate(([name,params])=>window.dexerion.invoke(name,...params),[channel,args]);
  const state = ()=>rpc('dex:get-state');
  const readSettings = ()=>fs.readFile(path.join(profile,'settings.json'),'utf8').then(JSON.parse);
  const settingsA='dexerion://settings#startup', settingsB='dexerion://settings?fixture=other#startup';
  const sessions='dexerion://sessions';
  const inside = (url, exp)=>run.app.evaluate(({webContents},[target,source])=>{
    const page=webContents.getAllWebContents().find(w=>!w.isDestroyed()&&w.getURL()===target);
    return page ? page.executeJavaScript(source) : null;
  },[url,exp]);
  async function open(url) {
    await rpc('dex:new-tab',url,false);
    await expect.poll(()=>inside(url,'document.readyState')).toBe('complete');
  }
  const pref = "document.getElementById('restore-session')";
  const checked = (url,want)=>expect.poll(()=>inside(url,pref+'?.disabled===false && '+pref+'.checked==='+want)).toBe(true);
  const tabUrls = async()=>(await state()).tabs.map(t=>t.url);

  try {
    await new Promise((resolve,reject)=>{
      server.once('error',reject);
      server.listen(0,'127.0.0.1',resolve);
    });
    const base='http://127.0.0.1:'+server.address().port;
    const original=base+'/old', next=base+'/after-enabling';
    await fs.writeFile(path.join(profile,'settings.json'),JSON.stringify({welcomeDaily:false}));
    await fs.writeFile(path.join(profile,'tabs.json'),JSON.stringify({windows:[{
      accountId:'default',activeIndex:0,tabs:[{url:original,title:'Session restart fixture'}],
    }]}));

    run=await launch();
    await expect.poll(tabUrls).toEqual([original]);
    await expect.poll(()=>inside(original,'document.title')).toBe('Session restart fixture');
    await rpc('dex:bookmark-add',{title:'Durable fixture',url:original,
      favicon:'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E'});
    await open(sessions);
    expect(await inside(sessions,"window.dexerion.invoke('dex:sessions-save','Keep this named session')")).toMatchObject({ok:true});
    await open(settingsA);
    await checked(settingsA,true);
    expect(await inside(settingsA,pref+".getAttribute('aria-label')")).toBe('Restore previous session');
    await open(settingsB);
    await checked(settingsB,true);
    // Both Settings tabs deliberately loaded the old state before any
    // changes. Updating the second page must not overwrite the first.
    await inside(settingsA,"document.getElementById('bar').click()");
    await expect.poll(async()=>(await readSettings()).showBookmarksBar).toBe(true);
    await inside(settingsB,`(() => {
      const choice=document.getElementById('se');choice.value='duckduckgo';
      choice.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await expect.poll(async()=>await readSettings()).toMatchObject({searchEngine:'duckduckgo',showBookmarksBar:true});
    await inside(settingsB,pref+'.click()');
    await checked(settingsA,false); // other open Settings uses the same committed preference
    await checked(settingsB,false);
    expect((await readSettings()).restoreSession).toBe(false);
    await expect.poll(tabUrls).toContain(original); // off does not immediately close current tabs
    await run.app.close();
    run=null;

    run=await launch();
    await expect.poll(tabUrls).toEqual(['dexerion://newtab']);
    await open(settingsA);
    await checked(settingsA,false);
    await open(sessions);
    expect(await inside(sessions,"window.dexerion.invoke('dex:sessions-list')")).toMatchObject({
      ok:true,sessions:[{name:'Keep this named session'}],
    });
    expect(await rpc('dex:is-bookmarked',original)).toBe(true);
    await rpc('dex:activate-tab',(await state()).tabs.find(t=>t.url===settingsA).id);
    await inside(settingsA,pref+'.click()');
    await checked(settingsA,true);
    expect((await readSettings()).restoreSession).toBe(true);
    await open(next);
    await run.app.close();
    run=null;

    run=await launch();
    await expect.poll(tabUrls).toContain(next);
    await expect.poll(async()=>{const s=await state();return s.tabs.find(t=>t.id===s.active)?.url;}).toBe(next);
    expect(await tabUrls()).not.toContain(original);
    expect(await rpc('dex:is-bookmarked',original)).toBe(true);
  } finally {
    try { await run?.app.close(); }
    finally {
      await fs.rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:175});
      server.closeAllConnections();
      if (server.listening) await new Promise(resolve=>server.close(resolve));
    }
  }
});

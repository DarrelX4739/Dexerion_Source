'use strict';
const {test,expect}=require('@playwright/test');
const fs=require('node:fs/promises');
const http=require('node:http');
const {launchDexerion}=require('./app');

test('the typed compound Focus request drives the clock, next break, website guard and bundled soundtrack together',async()=>{
  const {app,win,profile}=await launchDexerion({chromiumSandbox:true,attempts:1});
  let requests=0;
  const server=http.createServer((_req,res)=>{requests++;res.end('local focus fixture');});
  const rpc=(name,...args)=>win.evaluate(([c,a])=>window.dexerion.invoke(c,...a),[name,args]);
  try {
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
    await win.waitForURL(u=>u.protocol==='file:'&&u.pathname.endsWith('/shell.html'));
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('shell.html')).focus());
    expect((await rpc('dex:ai-status')).hasKey).toBe(false);
    await rpc('dex:pomo-block-add','127.0.0.1');
    const before=await rpc('dex:pomo-state');
    await rpc('dex:ai-open');
    const input=win.locator('#ai-input');
    await input.fill('can you start my timer for 40 min work 10 min break block facebook isntagram and youtube play drizzlo or gidelo');
    await input.press('Enter');
    await expect(win.locator('#ai-messages')).toContainText('Started a 40-minute work timer with a 10-minute break.');
    const live=await rpc('dex:pomo-state');
    expect(live).toMatchObject({phase:'work',running:true,blocking:true,workMin:40,breakMin:10,sound:'drizzlo',
      blocklist:['127.0.0.1','facebook.com','instagram.com','youtube.com']});
    expect(live.remainMs).toBeGreaterThan(39*60000);
    expect(live.remainMs).toBeLessThanOrEqual(40*60000);
    await expect(win.locator('#rt-sound')).toHaveValue('drizzlo');
    // Verify the actual local Web Audio player, not just the saved selection.
    await expect.poll(()=>win.evaluate(()=>Boolean(lofiPlayer?.playing && lofiPlayer.song===LOFI_SONGS.drizzlo))).toBe(true);

    // A pre-existing local rule must already be in effect on the first
    // navigation. No social-media requests, and no external traffic needed.
    const url='http://127.0.0.1:'+server.address().port+'/native-focus-test';
    await rpc('dex:new-tab',url,false);
    await expect.poll(()=>app.evaluate(({webContents},target)=>webContents.getAllWebContents().some(w=>{
      const current=new URL(w.getURL()||'about:blank');
      return current.protocol==='dexerion:' && current.host==='blocked' && current.searchParams.get('url')===target;
    }),url)).toBe(true);
    expect(requests).toBe(0);
    const blockedClock=()=>app.evaluate(async ({webContents})=>{
      const blocked=webContents.getAllWebContents().find(w=>w.getURL().startsWith('dexerion://blocked?'));
      return blocked ? blocked.executeJavaScript("document.querySelector('#count-tx')?.textContent") : null;
    });
    await expect.poll(blockedClock).toMatch(/^Back in /);
    const paused=await rpc('dex:pomo-pause');
    const secs=paused.remainMs/1000;
    const label='Paused at '+Math.floor(secs/60)+':'+String(secs%60).padStart(2,'0');
    await expect.poll(blockedClock).toBe(label);
    // Wait through a countdown tick to verify the paused label stays fixed.
    await require('node:timers/promises').setTimeout(1100);
    expect(await blockedClock()).toBe(label);
    expect((await rpc('dex:pomo-toggle')).running).toBe(true);
    await expect.poll(blockedClock).toMatch(/^Back in /);
    const next=await rpc('dex:pomo-skip');
    expect(next).toMatchObject({phase:'break',running:false,blocking:false,remainMs:10*60000});
    await expect.poll(()=>requests).toBeGreaterThan(0);
    const reset=await rpc('dex:pomo-reset');
    expect(reset).toMatchObject({phase:'idle',running:false,workMin:before.workMin,breakMin:before.breakMin,sound:before.sound,blocklist:before.blocklist});
  } finally {
    try {await app.close();} finally {
      server.closeAllConnections();
      if (server.listening) await new Promise(resolve=>server.close(resolve));
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5});
    }
  }
});

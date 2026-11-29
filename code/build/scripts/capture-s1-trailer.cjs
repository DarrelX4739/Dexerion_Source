'use strict';
// One private trailer capture, with synthetic project data and ephemeral app profile.
const fs=require('node:fs'), path=require('node:path'), http=require('node:http');
const {spawn,execFileSync}=require('node:child_process'), {once}=require('node:events');
const assert=require('node:assert/strict'),{expect}=require('@playwright/test');
const {launchDexerion}=require('../e2e/app');
const out=process.env.DEX_TRAILER_OUTPUT;
assert(out&&path.isAbsolute(out));
const sleep=(n=475)=>new Promise(r=>setTimeout(r,n));
const pages={
'/':['Aperture Field Notes','01 / COASTAL EDITION','Where land<br>meets water.','Anchor the day in one clear observation. A working notebook for the maps, tide windows and photographs of the southern shore.'],
'/tides':['Tide Windows','02 / FIELD REFERENCE','Read the<br>changing tide.','At low water, rocky terraces open onto small, sun-warmed pools.'],
'/gear':['Field Checklist','03 / FIELD KIT','Pack for<br>the shore.','Notebook. Tide chart. Camera. Layers.'],
'/archive':['Coastal Atlas','04 / WORKING MAPS','Draw a<br>longer line.','The coast changes every time the sea returns.']
};
const art='<svg viewBox="0 0 920 454" preserveAspectRatio="xMidYMid slice" aria-label="Layered coastal topography"><defs><linearGradient id="sea" x2="1" y2="1"><stop stop-color="#173e51"/><stop offset="1" stop-color="#338981"/></linearGradient><pattern id="lines" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M0 48L48 0" stroke="#d1e5d2" stroke-opacity=".18"/></pattern></defs><path fill="url(#sea)" d="M0 0h920v454H0z"/><path fill="url(#lines)" d="M0 0h920v454H0z"/><circle cx="684" cy="124" r="57" fill="#e3d6a0"/><path d="M0 188c220 170 230 -90 438 1s252 182 482 45v220H0z" fill="#8eb5a5"/><path d="M0 263c187 137 286 -70 468 16s295 130 452 49v126H0z" fill="#418782"/><path d="M0 332c211 107 299 -52 480 12s286 84 440 43v67H0z" fill="#276469"/><path d="M0 395c208 65 329 -51 534 -2s271 48 386 13" fill="none" opacity=".8" stroke="#b5d2c7" stroke-width="1.6"/></svg>';
const server=http.createServer((req,res)=>{
 const d=pages[req.url];if(!d)return res.writeHead(404).end();
 res.writeHead(200,{'content-type':'text/html;charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'none';style-src 'unsafe-inline'"});
 res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>${d[0]}</title><style>*{box-sizing:border-box}body{margin:0;background:#ebeee4;color:#233b37;font-family:Arial,sans-serif}main{max-width:1240px;margin:auto;padding:38px 46px}header{display:flex;align-items:baseline;justify-content:space-between;border-bottom:1px solid #9daea4;padding-bottom:18px}header strong{font:700 25px Georgia,serif}nav{display:flex;gap:24px;font-size:13px}a{color:inherit;text-decoration:none}.body{display:grid;align-items:center;grid-template-columns:.9fr 1.1fr;gap:26px;padding:54px 0 38px}small{font:600 11px monospace;letter-spacing:.15em;color:#477667}h1{font:500 clamp(52px,6vw,105px)/.9 Georgia,serif;letter-spacing:-.07em;margin:14px 0 20px}p{font:17px/1.6 Georgia,serif;max-width:25em}figure{margin:0}svg{width:100%;height:355px;border-radius:3px}figcaption{font:600 10px monospace;letter-spacing:.13em;padding-top:10px;color:#437061}.tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:20px}.tiles div{border-top:1px solid #aab9af;padding:14px 0}.tiles a{font:22px Georgia,serif;display:block;margin-top:5px}@media(max-width:850px){main{padding:24px}.body{padding-top:26px;gap:16px}svg{height:250px}}</style><main><header><strong>Aperture Field Notes</strong><nav><a href="/">Journal</a><a href="/tides">Tides</a><a href="/archive">Atlas</a></nav></header><section class="body"><div><small>${d[1]}</small><h1>${d[2]}</h1><p>${d[3]}</p></div><figure>${art}<figcaption>FIG 01 / THE SOUTHERN SHORE</figcaption></figure></section><section class="tiles"><div><small>01 / JOURNAL</small><a href="/">Coast notes</a></div><div><small>02 / DATA</small><a href="/tides">Tide table</a></div><div><small>03 / PACKING</small><a href="/gear">Field checklist</a></div></section></main></html>`);
});
(async()=>{
 server.listen(0,'127.0.0.1'); await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port;
 let opened;
 try{
  opened=await launchDexerion({chromiumSandbox:true,attempts:1});
  const {app,win}=opened;
  await win.waitForURL(u=>u.pathname.endsWith('/shell.html'));
  const pkg=await app.evaluate(({app,BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.setFullScreen(true);w.focus();return {version:app.getVersion(),electron:process.versions.electron,flags:process.argv.filter(a=>/^--(?:no-sandbox|disable-web-security|disable-setuid-sandbox)/.test(a))};});
  assert.equal(pkg.version,'1.0.0');assert.deepEqual(pkg.flags,[]);
  fs.writeFileSync(path.join(out,'source.json'),JSON.stringify({sha:process.env.GITHUB_SHA,...pkg,environment:'Linux sandboxed Electron/Xvfb; exact runtime; synthetic project data'},null,2));
  const rpc=(ch,...args)=>win.evaluate(([n,a])=>window.dexerion.invoke(n,...a),[ch,args]), state=()=>rpc('dex:get-state');
  const set=async (name,fn)=>{try{await fn();}catch(e){console.warn('Skipped scene '+name,e.message);}};
  const snap=async name=>{await sleep();execFileSync('import',['-window','root',path.join(out,name+'.png')],{timeout:10000});console.log('CAPTURED',name);};
  const movie=async(name,fn)=>{
   const p=spawn('ffmpeg',['-nostdin','-hide_banner','-loglevel','error','-y','-f','x11grab','-draw_mouse','0','-framerate','25','-video_size','1600x900','-i',process.env.DISPLAY,'-an','-c:v','libx264','-threads','2','-preset','ultrafast','-crf','20','-t','6','-pix_fmt','yuv420p','-movflags','+faststart',path.join(out,name+'.mp4')],{stdio:'inherit'});
   const done=once(p,'exit');try{await sleep(900);await fn();}finally{const [code]=await done;assert.equal(code,0);}
  };
  const wcExec=(fragment,code)=>app.evaluate(({webContents},[needle,js])=>webContents.getAllWebContents().find(w=>!w.isDestroyed()&&w.getURL().includes(needle))?.executeJavaScript(js).catch(()=>null),[fragment,code]);
  const current=async()=>{const s=await state();return s.tabs.find(x=>x.id===s.active);};
  await expect.poll(async()=>Boolean((await state()).active)).toBe(true);
  await rpc('dex:settings-save',{theme:'dark',fontSize:'medium',welcomeDaily:false,memorySaver:true});
  assert.equal((await rpc('dex:ai-status')).hasKey,false);
  const home=(await state()).active;
  await set('welcome',async()=>{await rpc('dex:navigate',home,'dexerion://welcome?first=1');await expect.poll(async()=> (await current()).url).toContain('dexerion://welcome');await snap('00-welcome');});
  await rpc('dex:navigate',home,origin+'/');await expect.poll(async()=> (await current()).title).toBe(pages['/'][0]);
  await rpc('dex:new-tab',origin+'/tides',true);await rpc('dex:new-tab',origin+'/gear',true);await rpc('dex:new-tab',origin+'/archive',true);
  await expect.poll(async()=> (await state()).tabs.filter(t=>t.url.startsWith(origin)&&!t.loading).length).toBe(4);
  const tabs=(await state()).tabs;const id=s=>tabs.find(t=>t.url===origin+s).id;
  await rpc('dex:tab-group',id('/gear'),id('/tides'));const group=(await state()).groups[0];
  if(group?.id)await rpc('dex:group-add',id('/archive'),group.id);
  await snap('01-workspace');
  await rpc('dex:ai-open');
  const input=win.locator('#ai-input'), thread=win.locator('#ai-messages');
  async function ask(query,answer){await expect(input).toBeVisible();await input.pressSequentially(query,{delay:28});await sleep(250);await input.press('Enter');await expect(thread).toContainText(answer);}
  await set('Dexi',async()=>{
   await movie('02-dexi-task',()=>ask('Add a task to review the coastline notes tomorrow','Added review the coastline notes to your tasks'));
   assert.equal((await rpc('dex:tasks-list'))[0].title,'review the coastline notes');await snap('02-dexi-task');
  });
  await set('Pomodoro',async()=>{
   await movie('03-pomodoro',()=>ask('Start a Pomodoro','The work timer is running with'));
   assert.equal((await rpc('dex:pomo-state')).running,true);await snap('03-pomodoro');
  });
  await rpc('dex:ai-toggle');await snap('03b-focus-rail');
  await set('Snip',async()=>{
   await win.locator('#snip-btn').click();await expect.poll(()=>wcExec('/snip.html','Boolean(document.querySelector("#stage"))')).toBe(true);
   await snap('04-snip');
   await movie('04-snip',async()=>{
    const rect=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children.find(c=>c.webContents?.getURL()?.includes('/snip.html'))?.getBounds());
    assert(rect?.width>450&&rect?.height>400);
    const mouse=(type,x,y)=>app.evaluate(({webContents},[type,x,y])=>{const w=webContents.getAllWebContents().find(c=>c.getURL().includes('/snip.html'));w.focus();w.sendInputEvent({type,button:'left',clickCount:1,x,y});},[type,x,y]);
    await mouse('mouseDown',Math.round(rect.width*.4),170);
    for(let i=1;i<=18;i++){await mouse('mouseMove',Math.round(rect.width*(.4+i*.023)),170+i*16);await sleep(35);}
    await mouse('mouseUp',Math.round(rect.width*.814),458);
   });
   await snap('04b-snip-selection');
   await wcExec('/snip.html','document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));true;');
  });
  for(const [name,url,id] of [['05-performance','dexerion://settings#performance','memsaver'],['05b-privacy','dexerion://settings#privacy','privacy'],['05c-extensions','dexerion://extensions',null],['06-about','dexerion://settings#about','about-release']]){
   await set(name,async()=>{
    await rpc('dex:new-tab',url,false);
    await expect.poll(async()=> (await current()).url).toContain(url);
    if(id)await expect.poll(()=>wcExec(url,`Boolean(document.getElementById('${id}')?.getClientRects().length)`)).toBe(true);
    if(name==='06-about')assert.equal(await wcExec(url,'document.getElementById("about-release").textContent'),'Dexerion S1');
    await snap(name);
   });
  }
 }finally{if(opened){await opened.app.close().catch(()=>{});fs.rmSync(opened.profile,{recursive:true,force:true});}server.closeAllConnections();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1});

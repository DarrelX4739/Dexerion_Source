'use strict';
const {test,expect}=require('@playwright/test');
const fs=require('node:fs/promises');
const http=require('node:http');
const {launchDexerion}=require('./app');

// Native qualification must run on the already authorized, disposable
// sandboxed test host. No account, external site, or user data is needed.
test('Appearance Sizing changes native element bounds, preserves site zoom and survives restart',async()=>{
  const fixture=http.createServer((_request,res)=>{
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end('<title>Zoom isolation fixture</title><label for="fixture">Synthetic site</label><input id="fixture"><svg width="40" height="20"></svg>');
  });
  let run,profile;
  const settingsUrl='dexerion://settings#appearance';
  const rpc=(name,...args)=>run.win.evaluate(([k,a])=>window.dexerion.invoke(k,...a),[name,args]);
  const settingsEval=(expression)=>run.app.evaluate(({webContents},source)=>{
    const wc=webContents.getAllWebContents().find(w=>!w.isDestroyed()&&w.getURL().startsWith('dexerion://settings'));
    return wc?wc.executeJavaScript(source):null;
  },expression);
  const key=(keyCode)=>run.app.evaluate(async({webContents},keyCode)=>{
    const wc=webContents.getAllWebContents().find(w=>!w.isDestroyed()&&w.getURL().startsWith('dexerion://settings'));
    if(!wc)return false;
    wc.focus();
    await wc.executeJavaScript("document.getElementById('ui-zoom').focus()");
    wc.sendInputEvent({type:'keyDown',keyCode});
    wc.sendInputEvent({type:'keyUp',keyCode});
    return true;
  },keyCode);
  const siteZoom=url=>run.app.evaluate(({webContents},url)=>{
    const w=webContents.getAllWebContents().find(w=>!w.isDestroyed()&&w.getURL()===url);
    return w?.getZoomFactor();
  },url);
  const shellLevel=()=>run.win.locator('html').getAttribute('data-ui-zoom');
  const setRail=async railMode=>{
    await run.win.evaluate(railMode=>window.DexSidebarRailSettings.apply({railMode,railWidth:190,railAnimate:false}),railMode);
    await expect(run.win.locator('#tabstrip')).toHaveClass(railMode==='expanded'?/rail-open/:/rail-collapsed/);
  };
  async function checkRailParity(regularId,pinId,returnTo){
    await rpc('dex:activate-tab',pinId);
    const metrics=compact=>run.win.evaluate(({compact,regularId})=>{
      const row=document.querySelector('#tabs > .tab[data-tab-id="'+regularId+'"]');
      const pin=compact?'#compact-pin-toggle':'#rail-active-pin .tab-select';
      const unpin=compact?'#compact-pin-unpin':'#rail-active-pin .tab-unpin-btn';
      const rect=el=>el.getBoundingClientRect();
      const width=q=>rect(document.querySelector(q)).width;
      const height=q=>rect(document.querySelector(q)).height;
      const tabSelect=rect(row.querySelector('.tab-select'));
      const favicon=rect(row.querySelector('.fav'));
      return {
        width:width('#tabstrip'),
        tabLabel:getComputedStyle(row.querySelector('.t')).display!=='none',
        newLabel:getComputedStyle(document.querySelector('#newtab-btn .newtab-label')).display!=='none',
        metrics:{
          row:rect(row).height, rowTarget:tabSelect.height,
          favicon:favicon.height, faviconWidth:favicon.width,
          faviconCenter:favicon.top+favicon.height/2-rect(row).top,
          newTab:height('#newtab-btn'), newGlyph:height('#newtab-btn svg'),
          settings:width('#rail-settings-btn'), settingsGlyph:height('#rail-settings-btn svg'),
          keepExpanded:width('#rail-pin'), workspace:height('#workspace-btn'),
          pin:height(compact?pin:'#rail-active-pin .tab.pinned'),
          pinIcon:height(pin+(compact?' .compact-pin-icon':' .fav')),
          unpin:height(unpin), unpinWidth:width(unpin), unpinGlyph:height(unpin+' svg'),
        },
      };
    },{compact,regularId});
    await expect(run.win.locator('#compact-pin-toggle')).toHaveAttribute('aria-current','page');
    const compact=await metrics(true);
    await setRail('expanded');
    await expect(run.win.locator('#rail-active-pin .tab-select')).toBeVisible();
    const expanded=await metrics(false);
    expect(expanded.width).toBeGreaterThan(compact.width);
    expect([compact.tabLabel,compact.newLabel,expanded.tabLabel,expanded.newLabel]).toEqual([false,false,true,true]);
    for(const [key,size] of Object.entries(compact.metrics)){
      expect(size,key+' should be visible').toBeGreaterThan(0);
      expect(Math.abs(size-expanded.metrics[key]),key+' parity').toBeLessThanOrEqual(1);
    }
    expect(Math.abs(expanded.metrics.rowTarget-expanded.metrics.row),'ordinary tab covers its row').toBeLessThanOrEqual(3);
    await setRail('compact');
    await rpc('dex:activate-tab',returnTo);
  }
  async function readFit(target,kind='tab') {
    const owner=await run.app.browserWindow(run.win);
    const id=await owner.evaluate(window=>window.id);
    const shell=await run.win.evaluate(()=>{
      const rail=document.querySelector('#tabstrip').getBoundingClientRect();
      const toolbar=document.querySelector('#toolbar').getBoundingClientRect();
      const ai=document.querySelector('#ai-sidebar');
      return {rail:Math.round(rail.right),top:Math.round(toolbar.bottom),zoom:[getComputedStyle(document.documentElement).zoom,getComputedStyle(document.body).zoom],right:
        ai.hidden?innerWidth:Math.round(ai.getBoundingClientRect().left),level:document.documentElement.dataset.uiZoom};
    });
    const targetResult=await run.app.evaluate(async({BrowserWindow},[id,target,kind])=>{
      const w=BrowserWindow.fromId(id);
      const v=w?.contentView.children.find(v=>v.getVisible()&&v.webContents?.getURL()?.startsWith(target));
      if(!v)return null;
      const b=v.getBounds();
      const detail=kind==='newtab' ? await v.webContents.executeJavaScript(
        "(() => {const mark=document.querySelector('.crest img').getBoundingClientRect(),input=document.querySelector('#q'),r=input.getBoundingClientRect(); return {mark:mark.height,hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===input};})()") : null;
      return {x:b.x,y:b.y,right:b.x+b.width,width:b.width,detail};
    },[id,target,kind]);
    return targetResult?{shell,...targetResult}:null;
  }
  try {
    await new Promise((resolve,reject)=>fixture.once('error',reject).listen(0,'127.0.0.1',resolve));
    const website='http://127.0.0.1:'+fixture.address().port+'/fixture';
    run=await launchDexerion({attempts:1,chromiumSandbox:true}); profile=run.profile;
    const own=await run.app.browserWindow(run.win);
    await own.evaluate(w=>w.setContentSize(1200,800));
    await expect.poll(()=>run.win.evaluate(()=>Boolean(window.DexSidebarRailSettings))).toBe(true);
    await setRail('compact');
    await rpc('dex:settings-save',{showBookmarksBar:false});
    const regularId=await rpc('dex:new-tab',website,false);
    await expect.poll(()=>siteZoom(website)).toBe(1);
    expect(await run.app.evaluate(({app})=>app.commandLine.hasSwitch('no-sandbox')||
      app.commandLine.hasSwitch('disable-setuid-sandbox')||Boolean(process.env.ELECTRON_DISABLE_SANDBOX))).toBe(false);
    if(process.platform==='win32'){
      await expect.poll(()=>run.app.evaluate(({app,webContents},url)=>{
        const wc=webContents.getAllWebContents().find(w=>!w.isDestroyed()&&w.getURL()===url);
        const pid=wc?.getOSProcessId();
        return Boolean(pid&&app.getAppMetrics().some(m=>m.pid===pid&&m.sandboxed===true));
      },website)).toBe(true);
    }
    await rpc('dex:browser-command','zoom-in');
    await expect.poll(()=>siteZoom(website)).toBeCloseTo(1.1,1);
    const pinId=await rpc('dex:new-tab',website+'-pinned',false);
    expect(await rpc('dex:tab-pin',pinId,true)).toBe(true);
    const settingsId=await rpc('dex:new-tab',settingsUrl,false);
    await expect.poll(()=>settingsEval("document.getElementById('ui-zoom')?.disabled")).toBe(false);
    await expect.poll(()=>settingsEval("document.getElementById('ui-zoom')?.value")).toBe('5');
    // Same Settings tab, real keys. Percent endpoints and window/tab native
    // extents must track the committed level, not stale renderer pixels.
    const fits=[];
    for(const [button,level] of [['Home',0],['End',10]]) {
      await rpc('dex:activate-tab',settingsId);
      expect(await key(button)).toBe(true);
      await expect.poll(shellLevel).toBe(String(level));
      await expect.poll(()=>settingsEval("document.getElementById('ui-zoom')?.value")).toBe(String(level));
      const newTabId=await rpc('dex:new-tab','dexerion://newtab',false);
      await checkRailParity(regularId,pinId,newTabId);
      let good;
      await expect.poll(async()=>{
        good=await readFit('dexerion://newtab','newtab');
        return Boolean(good&&Math.abs(good.x-good.shell.rail)<=2&&Math.abs(good.y-good.shell.top)<=2&&
          Math.abs(good.right-good.shell.right)<=2&&good.width>=176&&good.detail?.hit);
      }).toBe(true);
      fits.push(good);
      await expect.poll(()=>siteZoom(website)).toBeCloseTo(1.1,1);
    }
    expect(fits[1].detail.mark).toBeGreaterThan(fits[0].detail.mark);
    expect(fits[1].shell.rail).toBeGreaterThan(fits[0].shell.rail);
    await rpc('dex:activate-tab',settingsId);
    expect(await key('Left')).toBe(true);
    await expect.poll(shellLevel).toBe('9');
    await settingsEval("document.getElementById('ui-zoom-reset').click()");
    await expect.poll(shellLevel).toBe('5');
    await checkRailParity(regularId,pinId,settingsId);
    let baseFit;
    await expect.poll(async()=>{
      baseFit=await readFit('dexerion://settings');
      return Boolean(baseFit&&Math.abs(baseFit.x-baseFit.shell.rail)<=2&&Math.abs(baseFit.y-baseFit.shell.top)<=2);
    }).toBe(true);
    expect(baseFit.shell.rail).toBe(54);
    const address=run.win.locator('#omnibox');
    await address.click();
    await address.fill('synthetic editable address');
    await expect(address).toHaveValue('synthetic editable address');
    await address.press('Escape');
    await rpc('dex:activate-tab',settingsId);
    expect(await key('Home')).toBe(true);
    await expect.poll(shellLevel).toBe('0');

    await run.app.close();
    run=null;
    run=await launchDexerion({attempts:1,profile,chromiumSandbox:true});
    await expect.poll(shellLevel).toBe('0');
    await rpc('dex:new-tab',settingsUrl,false);
    await expect.poll(()=>settingsEval("document.getElementById('ui-zoom')?.value")).toBe('0');
  } finally {
    try { if(run)await run.app.close(); }
    finally {
      if(profile)await fs.rm(profile,{recursive:true,force:true,maxRetries:5});
      fixture.closeAllConnections();
      await new Promise(resolve=>fixture.close(resolve));
    }
  }
});

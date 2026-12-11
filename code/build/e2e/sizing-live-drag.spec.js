'use strict';
const { test, expect }=require('@playwright/test');
const fs=require('node:fs/promises');
const http=require('node:http');
const {launchDexerion}=require('./app');

test('native held Sizing stays in its row, previews live, and persists only on release',async()=>{
  test.skip(process.env.DEX_E2E_APPROVED_NATIVE_SIZING!=='1','Requires an approved interactive desktop');
  const fixture=http.createServer((_req,res)=>{
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end('<!doctype html><title>Disposable live-sizing fixture</title><h1>Measuring live sizing</h1>');
  });
  const run=await launchDexerion({attempts:1,chromiumSandbox:true});
  const profile=run.profile;
  let pointer;
  const route='dexerion://settings#appearance';
  const owner=await run.app.browserWindow(run.win);
  const ownerId=await owner.evaluate(w=>w.id);
  const shell=()=>run.win.locator('html').getAttribute('data-ui-zoom');
  const seams=()=>run.win.evaluate(()=>{
    const rect=id=>document.getElementById(id).getBoundingClientRect();
    const toolbar=rect('toolbar'),rail=rect('tabstrip'),address=rect('omnibox');
    return {left:Math.round(rail.right),top:Math.round(toolbar.bottom),
      addressFits:address.y>=toolbar.y&&address.bottom<=toolbar.bottom+1};
  });
  const rpc=(key,...args)=>run.win.evaluate(([key,args])=>window.dexerion.invoke(key,...args),[key,args]);
  const settings=()=>run.app.evaluate(async({BrowserWindow,app,screen},id)=>{
    const w=BrowserWindow.fromId(id);
    const view=w?.contentView.children.find(view=>view.getVisible()&&
      /^dexerion:\/\/settings\/?#appearance$/.test(view.webContents?.getURL()||''));
    if(!view)return null;
    const wc=view.webContents, pid=wc.getOSProcessId();
    const page=await wc.executeJavaScript(`(async()=>{
      const s=document.getElementById('ui-zoom'), r=s?.getBoundingClientRect();
      const saved=(await window.dexerion.invoke('dex:settings')).uiZoom;
      const controls=s?.closest('.ui-zoom-controls')?.getBoundingClientRect();
      const row=s?.closest('.dx-row')?.getBoundingClientRect();
      const tiles=document.querySelector('#appearance .themes')?.getBoundingClientRect();
      const inFlow=controls&&row&&tiles&&controls.top>=tiles.bottom-1&&
        controls.top>=row.top-1&&controls.bottom<=row.bottom+1&&
        controls.left>=row.left-1&&controls.right<=row.right+1;
      return r?{x:r.x,y:r.y,width:r.width,height:r.height,current:s.value,inFlow,
        saved,level:document.documentElement.dataset.uiZoom,dpr:devicePixelRatio,disabled:s.disabled,
        appearanceTitle:parseFloat(getComputedStyle(document.querySelector('#appearance h3')).fontSize),
        pageFocused:document.hasFocus(),hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.id,
        anchored:s.closest('.ui-zoom-slot').hasAttribute('data-sizing-anchor')}:null;
    })()`);
    return page&&{...page,windowFocused:w.isFocused(),view:view.getBounds(),scale:screen.getDisplayMatching(w.getBounds()).scaleFactor,
      sandboxed:app.getAppMetrics().some(m=>m.pid===pid&&m.sandboxed===true)&&!app.commandLine.hasSwitch('no-sandbox')};
  },ownerId);
  const command=(op,point)=>run.app.evaluate(async({BrowserWindow},[id,op,point])=>{
    const w=BrowserWindow.fromId(id);
    const view=w?.contentView.children.find(view=>view.getVisible()&&
      /^dexerion:\/\/settings\/?#appearance$/.test(view.webContents?.getURL()||''));
    if(!view)return false;
    const wc=view.webContents;
    if(op==='prepare') {
      w.focus();wc.focus();
      await wc.executeJavaScript("document.getElementById('ui-zoom').scrollIntoView({block:'center',behavior:'instant'}); true");
    } else if(op==='settle') {
      await wc.executeJavaScript("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    } else {
      await wc.sendInputEvent({type:op,x:point.x,y:point.y,button:'left',
        clickCount:op==='mouseMove'?0:1,...(op==='mouseMove'?{modifiers:['leftbuttondown']}: {})});
    }
    return true;
  },[ownerId,op,point]);
  const site=(id,url)=>run.app.evaluate(async({BrowserWindow},[id,url])=>{
    const w=BrowserWindow.fromId(id);
    const view=w?.contentView.children.find(v=>v.getVisible()&&v.webContents?.getURL()===url);
    const wc=view?.webContents;
    if(!wc) return null;
    const d=await wc.executeJavaScript('({title:document.title,dpr:devicePixelRatio})');
    return {factor:wc.getZoomFactor(),...d};
  },[id,url]);
  const close=async()=>{try{await run.app.close();}finally{await fs.rm(profile,{recursive:true,force:true,maxRetries:5});}};
  try{
    await new Promise((resolve,reject)=>fixture.once('error',reject).listen(0,'127.0.0.1',resolve));
    const pageUrl='http://127.0.0.1:'+fixture.address().port+'/sizing';
    const second=await rpc('dex:new-window',pageUrl);
    await expect.poll(()=>site(second,pageUrl)).toMatchObject({factor:1,title:'Disposable live-sizing fixture'});
    const siteBefore=await site(second,pageUrl);
    await owner.evaluate(w=>{w.setContentSize(760,510);w.focus();});
    await rpc('dex:new-tab',route,false);
    await expect.poll(settings).toMatchObject({disabled:false,saved:5});
    const sandboxDisabled=await run.app.evaluate(({app})=>app.commandLine.hasSwitch('no-sandbox')||
      app.commandLine.hasSwitch('disable-setuid-sandbox')||Boolean(process.env.ELECTRON_DISABLE_SANDBOX));
    expect(sandboxDisabled).toBe(false);
    if(process.platform==='win32') expect((await settings()).sandboxed).toBe(true);
    expect(await command('prepare')).toBe(true);
    await expect.poll(settings).toMatchObject({windowFocused:true,pageFocused:true,hit:'ui-zoom'});
    const before=await settings(), originalSeams=await seams();
    expect(before?.width).toBeGreaterThan(90);
    const at=fraction=>({x:Math.round(before.x+1+(before.width-2)*fraction),y:Math.round(before.y+before.height/2)});
    pointer=at(.5);expect(await command('mouseDown',pointer)).toBe(true);
    await expect.poll(settings).toMatchObject({anchored:true,pageFocused:true});
    for(const [level,fraction,factor] of [[0,0,.8],[10,1,1.32],[2,.22,.88]]){
      pointer=at(fraction);expect(await command('mouseMove',pointer)).toBe(true);
      await expect.poll(shell).toBe(String(level));
      await expect.poll(seams).toEqual({...originalSeams,addressFits:true});
      await expect.poll(settings).toMatchObject({current:String(level),saved:5,level:String(level),view:before.view});
      const current=await settings();
      expect(current.inFlow,'Sizing control stays in its own row').toBe(true);
      expect(current.width,'Slider stays reachable').toBeGreaterThan(90);
      expect(current.pageFocused,'Focus remains on the Settings view').toBe(true);
      expect(Math.abs(current.appearanceTitle-before.appearanceTitle*factor)).toBeLessThan(1);
      await expect.poll(async()=>Math.round(((await site(second,pageUrl))?.factor||0)*100)).toBe(Math.round(factor*100));
      await expect.poll(async()=>Math.round((((await site(second,pageUrl))?.dpr||0)/siteBefore.dpr)*100)).toBe(Math.round(factor*100));
    }
    // Keep the original physical horizontal anchor, not a point recomputed
    // from the new Settings row. A tiny vertical move must not change sizing.
    pointer={x:pointer.x,y:pointer.y+4};
    expect(await command('mouseMove',pointer)).toBe(true);
    expect(await command('settle')).toBe(true);
    await expect.poll(settings).toMatchObject({current:'2',saved:5,level:'2',inFlow:true});
    await expect.poll(shell).toBe('2');
    expect(await command('mouseUp',pointer)).toBe(true);
    pointer=null;
    await expect.poll(shell).toBe('2');
    await expect.poll(settings).toMatchObject({saved:2,current:'2',level:'2',anchored:false,inFlow:true});
  } finally {
    if(pointer)try{await command('mouseUp',pointer);}catch{}
    try{await close();}finally{fixture.closeAllConnections();await new Promise(resolve=>fixture.close(resolve));}
  }
});

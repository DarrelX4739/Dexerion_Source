'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const http = require('node:http');
const fs = require('node:fs');
test('installed browser follows loopback navigation, back, forward, reload and tab close',async()=>{
  const hits = new Map();
  const server = http.createServer((req,res)=>{
    hits.set(req.url,(hits.get(req.url)||0)+1);
    res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});
    res.end('<!doctype html><title>'+({'/a':'Alpha','/b':'Beta','/c':'Gamma'}[req.url]||'Other')+'</title>');
  });
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
  let run;
  try {
    const base='http://127.0.0.1:'+server.address().port;
    run=await launchDexerion({chromiumSandbox:true,args:[base+'/a'],attempts:1});
    const call=(method,...args)=>run.win.evaluate(([name,params])=>window.dexerion.invoke(name,...params),[method,args]);
    const state=()=>call('dex:get-state');
    async function active(path,title){
      await expect.poll(async()=>{
        const s=await state(),tab=s.tabs.find(t=>t.id===s.active);
        return tab && !tab.loading && [tab.url,tab.title];
      },{timeout:25000}).toEqual([base+path,title]);
      return (await state()).active;
    }
    const first=await active('/a','Alpha');
    await call('dex:navigate',first,base+'/b');
    await active('/b','Beta');
    await call('dex:nav',first,'back');
    await active('/a','Alpha');
    await call('dex:nav',first,'forward');
    await active('/b','Beta');
    const count=hits.get('/b');
    await call('dex:nav',first,'reload');
    await expect.poll(()=>hits.get('/b')).toBeGreaterThan(count);
    await active('/b','Beta');
    await call('dex:new-tab',base+'/c',false);
    const second=await active('/c','Gamma');
    expect(second).not.toBe(first);
    await call('dex:close-tab',second);
    expect(await active('/b','Beta')).toBe(first);
    expect((await state()).tabs.some(t=>t.id===second)).toBe(false);
  } finally {
    server.closeAllConnections();
    server.close();
    if(run) {
      try { await run.app.close(); }
      finally { fs.rmSync(run.profile,{recursive:true,force:true}); }
    }
  }
});

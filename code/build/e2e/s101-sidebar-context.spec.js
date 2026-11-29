'use strict';

const fs=require('node:fs/promises');
const http=require('node:http');
const {once}=require('node:events');
const {test,expect}=require('@playwright/test');
const {launchDexerion}=require('./app');
const {startAiMock}=require('./ai-mock');

test('Sidebar forwards the relevant current-page excerpt, not another open tab',async ({},testInfo)=>{
  const background=Array.from({length:72},(_,i)=>
    '<p>'+('Reference appendix '+i+' contains general process notes and unrelated descriptive background. ').repeat(10)+'</p>');
  const fixture=http.createServer((req,res)=>{
    if(req.url==='/other'){
      res.writeHead(200,{'Content-Type':'text/html'});
      return res.end('<title>Other fixture</title><article>UNRELATED_OPEN_TAB_SENTINEL</article>');
    }
    if(!req.url.startsWith('/calibration'))return res.writeHead(404).end();
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    res.end('<!doctype html><title>Cedar field calibration</title><article><h1>Calibration report</h1>'+
      background.slice(0,36).join('')+'<p>The cedar seasonal correction is exactly 7.5 millimetres.</p>'+
      background.slice(36).join('')+'</article>');
  });
  fixture.listen(0,'127.0.0.1');
  await once(fixture,'listening');
  const base='http://127.0.0.1:'+fixture.address().port;
  const mock=await startAiMock({reply:'The fixture reports 7.5 millimetres.'});
  let launched;
  try{
    launched=await launchDexerion({chromiumSandbox:true,aiBase:mock.url,attempts:1,matchShell:true});
    const {win}=launched;
    const call=(ch,...args)=>win.evaluate(([ch,args])=>window.dexerion.invoke(ch,...args),[ch,args]);
    const nav=async(url,title)=>{
      const id=await call('dex:new-tab',url,false);
      await expect.poll(async()=>{
        const state=await call('dex:get-state');
        const row=state.tabs.find(t=>t.id===id);
        return [row?.title,row?.loading,state.active];
      }).toEqual([title,false,id]);
      return id;
    };
    await call('dex:ai-key-set','nvapi-e2e-sidebar-grounding');
    const other=await nav(base+'/other','Other fixture');
    const current=await nav(base+'/calibration?q=report','Cedar field calibration');
    await call('dex:ai-page-set',{usePage:true,fullPage:false,useSelection:true,contextChars:1400});
    await call('dex:ai-open');
    const sourceLabel=win.locator('#ai-page-label');
    await expect(sourceLabel).toContainText('Cedar field calibration');
    await call('dex:activate-tab',other);
    await expect(sourceLabel).toContainText('Other fixture');
    await call('dex:activate-tab',current);
    await expect(sourceLabel).toContainText('Cedar field calibration');
    // Saving a mock key can prewarm the transport with a fixed, empty
    // probe. Opening/switching the sidebar must not send page information.
    expect(mock.requests.every(({body})=>body.max_tokens===1&&
      body.messages?.length===2&&body.messages[0]?.content===''&&body.messages[1]?.content==='hi')).toBe(true);
    await win.screenshot({path:testInfo.outputPath('sidebar-context-source.png')});
    const prompt=win.locator('#ai-input');
    await prompt.fill('What is the cedar seasonal correction?');
    await prompt.press('Enter');
    await expect(win.locator('#ai-messages')).toContainText('The fixture reports 7.5 millimetres.');
    const evidence=mock.requests.map(call=> JSON.stringify(call.body)).filter(body=>body.includes('<page_context>'));
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toContain('Question-relevant excerpts');
    expect(evidence[0]).toContain('cedar seasonal correction is exactly 7.5 millimetres');
    expect(evidence[0]).not.toContain('UNRELATED_OPEN_TAB_SENTINEL');
    await win.screenshot({path:testInfo.outputPath('sidebar-context-answer.png')});
  }finally{
    try{if(launched)await launched.app.close();}
    finally{
      if(launched)await fs.rm(launched.profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
      fixture.closeAllConnections();
      await new Promise(resolve=>fixture.close(resolve));
    }
  }
});

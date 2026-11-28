'use strict';
// Actual report HTML and rendering assets, with a disposable chat and the
// production draft validator. No external requests or real chats.
const assert = require('node:assert/strict');
const { readFile, mkdir } = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { applyReportEdit } = require('../../code/src/main/ai-artifact-edit');
const root = path.resolve(__dirname, '../../code');
const args = require('node:util').parseArgs({options:{browser:{type:'string'},output:{type:'string'}}}).values;
const url = 'https://dex.test/src/renderer/pages/report.html?chat=fixture&i=0&edit=1';
let stored = {kind:'report', title:'North Coast Field Brief', theme:'clean', paper:'paper', font:'neutral', version:1,
  blocks:[
    {type:'heading',level:2,text:'Observation'},
    {type:'paragraph',text:'The **original** _italics_ and [a source](https://sources.example/article) [1] stay intact.'},
    {type:'table',headers:['Name','Value'],rows:[['Field','Sample']]},
  ],
  references:[{title:'Source note',url:'https://sources.example/reference'}],
};
const valid = {group:'blocks',index:0,field:'text',before:'Observation',value:'New observations'};
assert(!applyReportEdit(stored,{changes:[valid,{...valid,value:'Duplicate edit'}]}).ok);
assert(!applyReportEdit(stored,{changes:[valid,{...valid,index:2,before:'',value:'not a table edit'}]}).ok);
assert(!applyReportEdit(stored,{changes:[{...valid,before:'stale text'}]}).ok);
assert(!applyReportEdit(stored,{changes:[{...valid,value:'<script>alert(1)</script>'}]}).ok);
assert.equal(stored.blocks[0].text,'Observation');

(async () => {
  const browser = await chromium.launch({chromiumSandbox:true,...(args.browser?{executablePath:args.browser}:{})});
  try {
    const page = await browser.newPage({viewport:{width:950,height:740},reducedMotion:'reduce'});
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url());
      if(u.host!=='dex.test')return route.abort();
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      const data=await readFile(f).catch(()=>null);
      if(!data)return route.fulfill({status:404,body:''});
      const type={'.html':'text/html','.css':'text/css','.js':'application/javascript','.woff2':'font/woff2','.png':'image/png'}[path.extname(f)]||'application/octet-stream';
      return route.fulfill({body:/html|css/.test(type)?data.toString().replaceAll('dexerion://assets/','https://dex.test/assets/'):data,contentType:type});
    });
    await page.exposeFunction('fixtureInvoke', async (key,payload) => {
      if(key==='dex:ai-chat-open')return {id:'fixture',messages:[{artifact:stored}]};
      if(key==='dex:get-state')return {ui:{theme:'dark',accent:'#1f6f6b',fontSize:'small'}};
      if(key==='dex:ai-report-edit'){
        assert.equal(payload.chatId,'fixture');assert.equal(payload.index,0);
        const result=applyReportEdit(stored,payload);
        if(result.ok)stored=result.artifact;
        return result;
      }
      return null;
    });
    await page.addInitScript(()=>{window.dexerion={invoke:window.fixtureInvoke,on(){},onRendererEvent(){}}});
    await page.goto(url);
    await page.getByRole('button',{name:'Save changes'}).waitFor();
    const h1=page.locator('.dxa-report-title');
    const body=page.locator('[data-report-edit="blocks:1:text:rich"]');
    assert.equal(await h1.getAttribute('contenteditable'),'plaintext-only');
    assert.equal(await body.getAttribute('contenteditable'),'true');
    assert.equal(await body.locator('strong').innerText(),'original');
    await h1.fill('North Coast: Revised Brief');
    await body.locator('.md-p').evaluate(el=>{
      const range=document.createRange();
      range.setStart(el.firstChild,0);range.setEnd(el.firstChild,3);
      el.parentElement.focus();
      const sel=getSelection();sel.removeAllRanges();sel.addRange(range);
    });
    await page.getByRole('button',{name:'Bold'}).click();
    assert.equal(await body.locator('b,strong').first().innerText(),'The');
    if(args.output){
      await mkdir(args.output,{recursive:true});
      await page.screenshot({path:path.join(args.output,'Dexerion-Report-Editor.png')});
    }
    await page.getByRole('button',{name:'Save changes'}).click();
    await page.getByRole('button',{name:'Edit',exact:true}).waitFor();
    assert.equal(stored.title,'North Coast: Revised Brief');
    assert.equal(stored.version,2);
    assert.equal(stored.history.length,1);
    assert.equal(stored.blocks[1].text,'**The** **original** _italics_ and [a source](https://sources.example/article) [1] stay intact.');
    assert.equal(await body.locator('strong').count(),2);
    assert.equal(await body.locator('.dxa-cite').innerText(),'[1]');
    await page.getByRole('button',{name:'Edit',exact:true}).click();
    await h1.fill('Unsaved title');
    await page.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.equal(await h1.innerText(),'North Coast: Revised Brief');
    assert.equal(stored.version,2);
    assert.deepEqual(errors,[]);
    console.log('Report preview: direct edits, visible bold, unchanged italics/links/citation, atomic save, reloadable data, Cancel and stale/invalid checks passed.');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});

'use strict';
// Run with the repository's Playwright dependency. Never loads external URLs.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../../code');
const argv=require('node:util').parseArgs({options:{browser:{type:'string'},output:{type:'string'}}}).values;
async function main(){
 const out=argv.output && path.resolve(argv.output);
 if(out) await fs.mkdir(out,{recursive:true});
 const b=await chromium.launch({chromiumSandbox:true,...(argv.browser?{executablePath:argv.browser}:{})});
 try{
  for(const [width,platform] of [[1200,'desktop'],[760,'tablet'],[480,'narrow'],[360,'compact']]){
   const ctx=await b.newContext({viewport:{width,height:width<=480?510:800},reducedMotion:'reduce'});
   await ctx.route('**/*',async r=>{
    const u=new URL(r.request().url());if(u.host!=='dex.test')return r.abort();
    const f=path.resolve(root,'.'+u.pathname);if(!f.startsWith(root+path.sep))return r.abort();
    let data; try{data=await fs.readFile(f);}catch{return r.fulfill({status:404,body:''});}
    const type={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.woff2':'font/woff2'}[path.extname(f)]||'application/octet-stream';
    if(type==='text/html'||type==='text/css')data=data.toString().replaceAll('dexerion://assets/','https://dex.test/assets/');
    return r.fulfill({body:data,contentType:type});
   });
   await ctx.addInitScript(()=>{
    const ui={theme:'dark',accent:'#1f6f6b',skin:'dexerion',fontSize:'small'};const events=new Map();
    window.calls=[];window.changeSize=value=>{ui.fontSize=value;(events.get('dex:ui-theme')||[]).forEach(fn=>fn({...ui}));};
    window.dexerion={on(key,fn){events.set(key,[...(events.get(key)||[]),fn]);},async invoke(key,arg){
     window.calls.push([key,arg]);if(key==='dex:get-state')return {ui,account:{id:'test'}};
     if(key==='dex:settings')return {...ui,showBookmarksBar:true};
     if(key==='dex:settings-save'){if(arg.fontSize)window.changeSize(arg.fontSize);return {...ui};}
     if(key==='dex:update-status')return {supported:true,build:250};
     return [];
    }};
   });
   const p=await ctx.newPage(),errors=[];p.on('pageerror',e=>errors.push(String(e)));
   const url='https://dex.test/src/renderer/pages/settings.html';
   await p.goto(url);
   const visibleCards=p.locator('.dx-card:visible');
   assert.equal(await visibleCards.count(),1);
   assert.equal(await visibleCards.getAttribute('id'),'search-settings');
   const index=p.locator('.settings-index details');
   if(width<980)await index.locator('summary').click();
   await p.getByRole('link',{name:'Appearance',exact:true}).click();
   await p.waitForURL(u=>u.searchParams.get('section')==='appearance');
   assert.equal(new URL(p.url()).searchParams.get('section'),'appearance');
   assert.equal(await visibleCards.count(),1);
   assert.equal(await visibleCards.getAttribute('id'),'appearance');
   assert.equal(await p.getByRole('link',{name:'Appearance',exact:true,includeHidden:true}).getAttribute('aria-current'),'page');
   assert.equal(await p.evaluate(()=>document.activeElement.textContent),'Appearance');
   await p.goBack();
   assert.equal(await visibleCards.getAttribute('id'),'search-settings');
   await p.goForward();
   assert.equal(await visibleCards.getAttribute('id'),'appearance');
   if(width===1200){
    const links=await p.locator('.settings-links a').all();
    assert.equal(links.length,11);
    for(const link of links){
     const href=await link.getAttribute('href');
     await link.click();
     await p.waitForURL(new URL(href,url).href);
     assert.equal(await visibleCards.count(),1);
     assert.equal(await visibleCards.getAttribute('id'),new URL(href,url).searchParams.get('section'));
     if(new URL(href,url).searchParams.get('section')==='performance'){
      assert.equal(await p.getByText('Adaptive GPU',{exact:true}).count(),0);
      assert(await p.getByRole('checkbox',{name:'Memory Saver'}).isVisible());
      assert(await p.getByRole('combobox',{name:'Memory cap'}).isVisible());
     }
    }
    await p.goto(url+'#assistant');
    assert.equal(await visibleCards.getAttribute('id'),'assistant');
    await p.goto(url+'?section=unknown');
    assert.equal(await visibleCards.getAttribute('id'),'search-settings');
   }
   await p.goto(url+'?section=appearance');await p.evaluate(()=>document.fonts.ready);
   const choices=p.getByRole('group',{name:'Font size'});const small=choices.getByRole('radio',{name:'Small'});const medium=choices.getByRole('radio',{name:'Medium'}),large=choices.getByRole('radio',{name:'Large'});
   await small.waitFor({state:'attached'});assert(await small.isChecked());await choices.scrollIntoViewIfNeeded();
   const widthOf=()=>p.locator('#font-size-label').evaluate(n=>{const r=document.createRange();r.selectNodeContents(n);return r.getBoundingClientRect().width;});
   const waitForPaintedWidth=([min,max])=>p.waitForFunction(([lo,hi])=>{
    const r=document.createRange();r.selectNodeContents(document.querySelector('#font-size-label'));
    const w=r.getBoundingClientRect().width;return w>=lo&&w<=hi;
   },[min,max],{timeout:3000}); // paint can follow the attribute by one frame
   await p.evaluate(()=>document.fonts.ready);const orig=await widthOf();await small.focus();await p.keyboard.press('ArrowRight');
   await p.waitForFunction(()=>document.documentElement.dataset.textSize==='medium');assert(await medium.isChecked());await waitForPaintedWidth([orig*1.08,orig*1.22]);{const px=await widthOf();assert(px>orig*1.08,JSON.stringify({width,orig,px,kind:'medium'}));}
   await p.keyboard.press('ArrowRight');await p.waitForFunction(()=>document.documentElement.dataset.textSize==='large');assert(await large.isChecked());await waitForPaintedWidth([orig*1.20,orig*1.48]);{const px=await widthOf();assert(px>orig*1.20,JSON.stringify({width,orig,px,kind:'large',info:await p.locator('#font-size-label').evaluate(n=>[getComputedStyle(n).fontFamily,getComputedStyle(n).fontSizeAdjust,n.parentElement.clientWidth,n.offsetHeight])}));}
   const metric=await p.evaluate(()=>({w:document.documentElement.scrollWidth,viewport:innerWidth,focus:document.activeElement?.value,
       targets:[...document.querySelectorAll('.type-choice span')].map(n=>[n.offsetWidth,n.offsetHeight])}));
   assert.equal(metric.focus,'large');assert(metric.w<=metric.viewport,JSON.stringify(metric));assert(metric.targets.every(([w,h])=>w>=24&&h>=24));
   // An external settings window's live change updates our control, without
   // any save originating from this window or loading another document.
   await p.evaluate(()=>changeSize('medium'));assert(await medium.isChecked());
   await p.getByText('Small',{exact:true}).last().click();await p.waitForFunction(()=>document.documentElement.dataset.textSize==='small');await waitForPaintedWidth([orig,orig]);assert.equal(await widthOf(),orig);
   const writes=await p.evaluate(()=>calls.filter(c=>c[0]==='dex:settings-save').map(c=>c[1]));assert.deepEqual(writes,[{fontSize:'medium'},{fontSize:'large'},{fontSize:'small'}]);
   if(out){for(const size of ['small','large']){
    await p.evaluate(v=>changeSize(v),size);await choices.scrollIntoViewIfNeeded();
    // Align the section to show the actual hierarchy rather than a random offset.
    await p.locator('.dx-card').filter({has:choices}).evaluate(n=>n.scrollIntoView({block:'start'}));
    await p.screenshot({path:path.join(out,platform+'-'+size+'-appearance.png')});
   }}
   assert.deepEqual(errors,[]);await ctx.close();console.log(platform,metric);
  }
 }finally{await b.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});

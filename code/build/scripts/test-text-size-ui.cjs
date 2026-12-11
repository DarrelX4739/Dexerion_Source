'use strict';
// Trusted Appearance's visual zoom controls in real Chromium. Route only app-owned
// package files under a synthetic origin. No live website or browser profile.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const root=path.resolve(__dirname,'../../code');
const argv=require('node:util').parseArgs({options:{browser:{type:'string'},output:{type:'string'}}}).values;
async function main() {
  const out=argv.output&&path.resolve(argv.output);
  if(out)await fs.mkdir(out,{recursive:true});
  const browser=await chromium.launch({chromiumSandbox:true,...(argv.browser?{executablePath:argv.browser}:{})});
  try {
    for(const [width,platform] of [[1200,'desktop'],[760,'tablet'],[480,'narrow'],[360,'compact']]) {
      const context=await browser.newContext({viewport:{width,height:width<=480?510:800},reducedMotion:'reduce'});
      await context.route('**/*',async route=>{
        const u=new URL(route.request().url());
        if(u.host!=='dex.test')return route.abort();
        const file=path.resolve(root,'.'+u.pathname);
        if(!file.startsWith(root+path.sep))return route.abort();
        let body;try{body=await fs.readFile(file);}catch{return route.fulfill({status:404,body:''});}
        const type={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.woff2':'font/woff2'}[path.extname(file)]||'application/octet-stream';
        if(type==='text/html'||type==='text/css')body=body.toString().replaceAll('dexerion://assets/','https://dex.test/assets/');
        return route.fulfill({body,contentType:type});
      });
      await context.addInitScript(()=>{
        const ui={theme:'dark',accent:'#1f6f6b',skin:'dexerion',fontSize:'medium',uiZoom:5};
        const events=new Map();
        window.calls=[];
        window.publishZoom=value=>{ui.uiZoom=value;(events.get('dex:ui-theme')||[]).forEach(fn=>fn({...ui}));};
        window.dexerion={on(key,fn){events.set(key,[...(events.get(key)||[]),fn]);},async invoke(key,arg){
          window.calls.push([key,arg]);
          if(key==='dex:get-state')return {ui,account:{id:'test'}};
          if(key==='dex:settings')return {...ui,showBookmarksBar:true};
          if(key==='dex:settings-save'){if(Number.isInteger(arg.uiZoom))window.publishZoom(arg.uiZoom);return {...ui};}
          if(key==='dex:update-status')return {supported:true,build:250};
          return [];
        }};
      });
      const p=await context.newPage(),errors=[];p.on('pageerror',e=>errors.push(String(e)));
      await p.goto('https://dex.test/src/renderer/pages/settings.html');
      await p.evaluate(()=>document.fonts.ready);
      const slider=p.getByRole('slider',{name:'Sizing'});
      await slider.focus();
      const geometry=()=>slider.evaluate(node=>{
        const label=node.labels[0], range=document.createRange();range.selectNodeContents(label);
        const g=range.getBoundingClientRect(),s=node.getBoundingClientRect();
        return {glyph:g.height||g.width,w:s.width,h:s.height,level:node.value,
          painted:document.documentElement.dataset.uiZoom,focus:document.activeElement===node,read:node.getAttribute('aria-valuetext')};
      });
      const loaded=await geometry();
      assert.equal(loaded.level,'5');
      const apply=async(key,level)=>{
        await p.keyboard.press(key);
        await p.waitForFunction(n=>document.documentElement.dataset.uiZoom===String(n),level);
        const r=await geometry();
        assert.equal(r.level,String(level));
        assert(r.focus);
        return r;
      };
      const small=await apply('Home',0), step=await apply('ArrowRight',1), large=await apply('End',10);
      assert(small.glyph<loaded.glyph&&large.glyph>loaded.glyph,JSON.stringify({width,small,loaded,large}));
      assert(small.read==='Level 0 of 10'&&step.read==='Level 1 of 10'&&large.read==='Level 10 of 10');
      assert(large.w>0&&large.h>0);
      if(out) {
        await slider.scrollIntoViewIfNeeded();
        await p.screenshot({path:path.join(out,platform+'-132-appearance.png')});
      }
      await p.evaluate(()=>publishZoom(8));
      assert.equal(await slider.inputValue(),'8');
      await p.getByRole('button',{name:'Reset sizing to level 5'}).click();
      await p.waitForFunction(()=>document.documentElement.dataset.uiZoom==='5');
      assert.equal(await slider.inputValue(),'5');
      assert.equal((await geometry()).glyph,loaded.glyph);
      const writes=await p.evaluate(()=>calls.filter(c=>c[0]==='dex:settings-save').map(c=>c[1]));
      assert.deepEqual(writes,[{uiZoom:0},{uiZoom:1},{uiZoom:10},{uiZoom:5}]);
      assert.deepEqual(errors,[]);
      await context.close();console.log(platform,{small,loaded,large});
    }
  } finally { await browser.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});

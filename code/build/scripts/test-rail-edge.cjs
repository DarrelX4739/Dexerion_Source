'use strict';
// Pixel test of the shipped rail styles. The page-colored sibling stands in for
// the native WebContentsView; the fixture does not measure OS compositor timing.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const opts = require('node:util').parseArgs({options:{ browser:{type:'string'}, css:{type:'string'}, output:{type:'string'} }}).values;
const root = path.resolve(__dirname,'../../code');
const sentinel = [35,65,95];
(async()=>{
 const cssPath=opts.css||path.join(root,'src/renderer/shell.css');
 const css=await fs.readFile(cssPath,'utf8');
 const tokens=await fs.readFile(path.join(root,'assets/tokens.css'),'utf8');
 const browser=await chromium.launch({executablePath:opts.browser,chromiumSandbox:true});
 try {
  for(const scale of [1,1.25,1.5,2]){
   const page=await browser.newPage({viewport:{width:520,height:320},deviceScaleFactor:scale,reducedMotion:'reduce'});
   for(const theme of ['dark','light']) for(const collapsed of [true,false]){
    await page.setContent(`<!doctype html><html data-theme="${theme}"><style>${tokens}
     ${css.replace(/@import[^;]*;/,'')}
     #web-contents{flex:1;background:rgb(${sentinel.join(',')});height:100vh}
     </style><body class="vertical">
     <div id="tabstrip" class="${collapsed?'rail-collapsed':'rail-open'}"><div id="tabs">
       <div class="tab active"><span class="fav">D</span><button class="t">New Tab</button></div>
       <button id="newtab-btn" type="button">+</button>
     </div></div><main id="web-contents"></main></body></html>`);
    const geometry=await page.evaluate(()=>{
      const rect=s=>document.querySelector(s).getBoundingClientRect();
      return {x:rect('#tabstrip').right,pageX:rect('#web-contents').left,
       y:[1,Math.floor((rect('.tab').top+rect('.tab').bottom)/2),Math.floor((rect('#newtab-btn').top+rect('#newtab-btn').bottom)/2),310]};
    });
    if(collapsed)assert.equal(geometry.x,60);else assert(geometry.x>=168&&geometry.x<=256);
    assert.equal(geometry.pageX,geometry.x);
    const shot=await page.screenshot();
    if(opts.output&&theme==='dark'&&collapsed&&scale===1.25)await fs.writeFile(opts.output,shot);
    const pixels=await page.evaluate(async({shot,geometry,scale})=>{
      const im=new Image();im.src='data:image/png;base64,'+shot;await im.decode();
      const c=document.createElement('canvas');c.width=im.width;c.height=im.height;
      const cx=c.getContext('2d');cx.drawImage(im,0,0);
      const x=Math.round(geometry.x*scale);
      return geometry.y.map(y=>[x-1,x].map(px=>[...cx.getImageData(px,Math.floor(y*scale),1,1).data.slice(0,3)]));
    },{shot:shot.toString('base64'),geometry,scale});
    for(const [edge,content] of pixels){
      assert.deepEqual(edge,pixels[0][0],`interrupted divider at ${scale}, ${theme}, collapsed=${collapsed}`);
      assert.deepEqual(content,sentinel,'divider must not paint over the page');
    }
    assert.notDeepEqual(pixels[0][0],sentinel);
   }
   await page.close();
  }
  console.log('Continuous one-pixel rail divider and clean page edge at four scales, in both themes and rail states.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

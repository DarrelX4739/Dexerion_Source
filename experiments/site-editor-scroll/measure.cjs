'use strict';
// Renderer-only scroll allocation microbenchmark; no native browser or resource comparison.
const fs = require('node:fs'), path=require('node:path'), {performance}=require('node:perf_hooks');
const repo=path.resolve(__dirname,'../..');
const {JSDOM}=require(repo+'/code/build/node_modules/jsdom');
const html=fs.readFileSync(repo+'/code/code/src/renderer/pages/site-editor.html','utf8');
const script=fs.readFileSync(process.argv[2] || path.join(repo,'code/code/assets/site-editor.js'),'utf8');
async function run() {
 const dom = new JSDOM(html,{runScripts:'outside-only',url:'https://example.invalid/'});
 const w=dom.window,d=w.document;let callback;
 w.requestAnimationFrame=f=>{callback=f;return 1};
 w.dexerion={invoke:async(ch)=>ch==='dex:site-editor-load'?{artifact:{kind:'site',title:'Fixture',files:[{path:'app.js',content:Array.from({length:1200},(_,i)=>'const index'+i+' = "A long generated line"; // item '+i).join('\n')}]}}:{ok:true,id:'1234abcd',entry:'index.html',pages:['index.html']}};
 Object.defineProperty(d.getElementById('code'),'clientHeight',{value:600});
 w.eval(script);await new Promise(r=>setImmediate(r));callback();
 const a=d.querySelector('textarea');let spans=0,rows=0;
 const orig=d.createElement.bind(d);d.createElement=(tag,...args)=>{if(tag==='span')++spans;return orig(tag,...args)};
 const high=d.getElementById('highlight');const replace=high.replaceChildren.bind(high);high.replaceChildren=(...args)=>{++rows;replace(...args)};
 const t=performance.now();
 for(let i=0;i<160;i++){a.scrollLeft=i%80; a.scrollTop=20*Math.floor(i/20);a.dispatchEvent(new w.Event('scroll'));callback();}
 const time=performance.now()-t;dom.window.close();return {ms:+time.toFixed(1),spans,highlightUpdates:rows};
}
(async()=>{const rows=[];for(let i=0;i<4;i++)rows.push(await run());console.log(JSON.stringify(rows));})();

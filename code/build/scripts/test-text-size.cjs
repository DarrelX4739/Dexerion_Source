'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {validSize,normalizeSize,applyToContents,applyToTabs,bindTabDocuments}=require('../../code/src/main/text-size');

function fixture(url='https://reader.example/') {
  const author={};const document={contentType:'text/html',adoptedStyleSheets:[author]};
  const context=vm.createContext({document,location:new URL(url),CSSStyleSheet:class{replaceSync(css){this.css=css;}}});
  const calls={css:[],scripts:[]};const events={};
  const wc={isDestroyed:()=>false,getURL:()=>url,on:(name,fn)=>{events[name]=fn;},
    async insertCSS(css,options){calls.css.push([css,options]);return 'key';},
    mainFrame:{async executeJavaScript(s){calls.scripts.push(s);return vm.runInContext(s,context);}}};
  return {document,author,wc,calls,events};
}
test('finite options, invalid disk state is Small',()=>{
 for(const v of ['small','medium','large'])assert.ok(validSize(v));
 for(const v of [undefined,null,{},'LARGE','constructor','__proto__','large; @import','']){assert.ok(!validSize(v));assert.equal(normalizeSize(v),'small');}
});
test('default no-op, one normal USER sheet/document; exact marker removal and author sheet preserved',async()=>{
 const {document,author,wc,calls}=fixture();
 assert.ok(await applyToContents(wc,'small'));assert.deepEqual(calls,{css:[],scripts:[]});
 assert.ok(await applyToContents(wc,'medium'));assert.equal(calls.css.length,1);
 const [css,opts]=calls.css[0];assert.deepEqual(opts,{cssOrigin:'user'});assert.doesNotMatch(css,/!important|font-size-adjust|zoom\s*:/);
 assert.match(css,/@media screen/);assert.match(css,/font-size: 116%/);assert.match(css,/font-size: 132%/);assert.match(css,/contenteditable/);
 const first=document.adoptedStyleSheets[1];assert.match(first.css,/: medium;/);
 assert.ok(await applyToContents(wc,'large'));assert.equal(document.adoptedStyleSheets[1],first);assert.match(first.css,/: large;/);
 assert.ok(await applyToContents(wc,'small'));assert.equal(document.adoptedStyleSheets.length,1);assert.equal(document.adoptedStyleSheets[0],author);
 assert.equal(calls.css.length,1);
});
test('internal, file and viewer URLs get no website rules; detached or declined documents fail closed',async()=>{
 for(const url of ['chrome-extension://viewer/','file:///local.html','dexerion://settings','data:text/html,','devtools://inspect','about:blank']){
  const {wc,calls}=fixture(url);assert.equal(await applyToContents(wc,'large'),false);assert.deepEqual(calls,{css:[],scripts:[]});
 }
 const {wc}=fixture();wc.mainFrame.executeJavaScript=async()=>{throw new Error('gone');};assert.equal(await applyToContents(wc,'large'),false);
});
test('live contents in two windows update; no discarded tab is woken or subframe accessed',async()=>{
 const a=fixture(),b=fixture();let discarded=0;
 const windows=new Map([['A',{tabs:new Map([[1,{view:{webContents:a.wc}}],[2,{view:null,sleeping:true}]])}],
  ['B',{tabs:new Map([[3,{view:{webContents:b.wc}}],[4,{view:{webContents:{isDestroyed:()=>true,mainFrame:{executeJavaScript:()=>discarded++}}}}]])}]]);
 await applyToTabs(windows,'medium');assert.equal(a.calls.scripts.length,1);assert.equal(b.calls.scripts.length,1);assert.equal(discarded,0);
});
test('under rapid changes the current request wins; a new document is not assigned a previous preference',async()=>{
 const {wc,calls,document,events}=fixture();let release;
 wc.insertCSS=()=>new Promise(r=>{release=r;});
 const old=applyToContents(wc,'large');const next=applyToContents(wc,'small');release('key');
 assert.equal(await old,false);assert.ok(await next);assert.equal(calls.scripts.length,1);assert.equal(document.adoptedStyleSheets.length,1);
 bindTabDocuments(wc,()=> 'small');events['dom-ready']();await applyToContents(wc,'small');assert.equal(calls.scripts.length,1);
});

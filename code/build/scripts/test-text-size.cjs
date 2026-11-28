'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {validSize,normalizeSize,applyToFrame,applyToTabs} = require('../../code/src/main/text-size');

function makeFrame(url, parent) {
  const document = {contentType:'text/html',adoptedStyleSheets:[]};
  const context = vm.createContext({document,CSSStyleSheet:class {replaceSync(v){this.css=v;}}});
  const frame = {url,parent,calls:0, async executeJavaScript(script) { this.calls++; return vm.runInContext(script,context); }};
  return {document,frame};
}
test('only three finite fixed presentation options; invalid disk state is Small',()=>{
  for(const v of ['small','medium','large']) assert.ok(validSize(v));
  for(const v of [undefined,null,{},'LARGE','constructor','__proto__','medium; @import','']) {assert.ok(!validSize(v));assert.equal(normalizeSize(v),'small');}
});
test('same sheet updates in place without affecting author sheets; exact removal on Small', async()=>{
  const {document,frame}=makeFrame('https://a.example/');
  const siteSheet={};document.adoptedStyleSheets.push(siteSheet);
  await applyToFrame(frame,'medium');const ours=document.adoptedStyleSheets[1];
  assert.match(ours.css,/ic-height 1\.16/);assert.match(ours.css,/@media screen/);
  await applyToFrame(frame,'large');assert.equal(ours,document.adoptedStyleSheets[1]);assert.equal(document.adoptedStyleSheets.length,2);assert.match(ours.css,/ic-height 1\.32/);
  await applyToFrame(frame,'small');assert.equal(document.adoptedStyleSheets.length,1);assert.equal(document.adoptedStyleSheets[0],siteSheet);
});
test('eligible embedded HTML follows HTTP(S) ancestry only; viewers and nested internal docs are not reached',async()=>{
  const {frame}=makeFrame('https://b.test/');let f=makeFrame('about:srcdoc',makeFrame('about:blank',frame).frame).frame;
  assert.ok(await applyToFrame(f,'large'));assert.equal(f.calls,1);
  for(const url of ['chrome-extension://pdf/viewer','file:///personal.html','dexerion://settings','data:text/html,','devtools://inspect','about:blank','chrome://settings/']) {
    const u=makeFrame(url).frame;assert.equal(await applyToFrame(u,'large'),false);assert.equal(u.calls,0);
  }
});
test('all live frames in separate windows get the preference without waking sleeping or discarded tabs',async()=>{
 const a=makeFrame('https://a.test/').frame,b=makeFrame('https://b.test/',a).frame,c=makeFrame('https://c.test/').frame;
 a.framesInSubtree=[a,b]; c.framesInSubtree=[c];const live=f=>({view:{webContents:{isDestroyed:()=>false,mainFrame:f}}});
 const windows=new Map([['one',{tabs:new Map([[1,live(a)],[2,{view:null,sleeping:true}]])}],['two',{tabs:new Map([[3,live(c)],[4,{view:{webContents:{isDestroyed:()=>true}}}]])}]]);
 await applyToTabs(windows,'medium');assert.deepEqual([a.calls,b.calls,c.calls],[1,1,1]);
 const gone=makeFrame('https://example.test').frame;gone.executeJavaScript=async()=>{throw new Error('detached');};assert.equal(await applyToFrame(gone,'large'),false);
});

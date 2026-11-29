'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {EventEmitter}=require('node:events');
const {createContext,runInContext}=require('node:vm');
const {captureSidebarContext,focusedExcerpts,safeSource}=require('../../code/src/main/ai-sidebar-context');
const aiPage=require('../../code/src/main/ai-page');
const scope=require('../../code/src/main/ai-sidebar-context');
const filler=Array.from({length:60},(_,i)=>('Ordinary background section '+i+' is intentionally unrelated to the sample question. ').repeat(5));
const middle='The cedar estimator uses a 7.5 mm seasonal correction. Factor the March calibration into the baseline.';
const content=[...filler.slice(0,30),middle,...filler.slice(30)].join('\n');
const url='https://fixture.invalid/field';
const snapshot={ok:true,url,title:'Cedar calibration reference',description:'Field group notes',text:content,fullText:'Footer and navigation\n'+content,selection:''};

test('finds a relevant middle passage inside the exact configured budget without adding the question',()=>{
  const context=captureSidebarContext(snapshot,{contextChars:1000},'What is the cedar seasonal correction?');
  assert.equal(context.kind,'page');
  assert.match(context.text,/Question-relevant excerpts/);
  assert.match(context.text,/7\.5 mm seasonal correction/);
  assert.doesNotMatch(context.text,/What is the cedar seasonal correction/);
  assert(context.text.length<=1000);
  assert.match(context.text,/<\/page_text>\n<\/page_context>$/);
});
test('no match or short source does not invent relevance; explicit Full page keeps its scope',()=>{
  const irrelevant=focusedExcerpts(content,'photographic pigment',600);
  assert.equal(irrelevant.focused,false);
  assert.match(irrelevant.text,/excerpt continues/);
  assert.equal(focusedExcerpts('Short line','photographic pigment',600).text,'Short line');
  const full=captureSidebarContext({...snapshot,fullText:'All article text, links, and navigation'}, {fullPage:true}, 'cedar');
  assert.match(full.label,/^Full page/);
  assert.match(full.text,/All article text, links, and navigation/);
  assert.doesNotMatch(full.text,/Question-relevant excerpts/);
});
test('short meaningful selection is evidence by itself; selection opt-out always wins',()=>{
  const context=captureSidebarContext({...snapshot,selection:'7.5 mm seasonal correction'}, {},'What does the selected text mean?');
  assert.equal(context.kind,'selection');
  assert.match(context.text,/<selection>\n7\.5 mm seasonal correction\n<\/selection>/);
  assert.doesNotMatch(context.text,/Ordinary background|Outline/);
  assert.equal(captureSidebarContext({...snapshot,selection:'ABC'}, {},'Explain selected text').kind,'selection');
  assert.equal(captureSidebarContext({...snapshot,selection:'ABC'}, {},'Explain the page').kind,'page');
  assert.equal(captureSidebarContext({...snapshot,selection:'calibration selection'}, {useSelection:false}).kind,'page');
  assert.equal(captureSidebarContext({title:'An empty page',url,text:'   '},{}),null);
});
test('source metadata stays bounded and strips recognized credential values',()=>{
  assert.equal(safeSource('https://person:secret@fixture.invalid/page?access_token=value&q=a#tab'),
    'https://fixture.invalid/page?q=a#tab');
  assert.equal(safeSource('https://fixture.invalid/page#route?client_secret=hidden'),'https://fixture.invalid/page');
  assert.equal(safeSource('file:///tmp/fictional'),'');
  const context=captureSidebarContext({...snapshot,title:'A'.repeat(5000),description:'D'.repeat(5000),outline:'O'.repeat(5000)},
    {contextChars:1000},'cedar');
  assert(context.text.length<=1000);
  assert(context.label.length<=240);
  assert.match(context.text,/7\.5 mm/);
});

function integration() {
  const source=readFileSync(require.resolve('../../code/src/main/browser'),'utf8');
  const code=source.slice(source.indexOf('  async function readActivePage('),source.indexOf('  // Read-button/typed inspection'));
  const account={usePage:true,off:false};
  const calls=[];
  const installed=new Map();
  const wc=new EventEmitter();
  let loaded=url, alive=true, doDuring=null;
  Object.assign(wc,{
    isDestroyed:()=>!alive,getURL:()=>loaded,getTitle:()=>snapshot.title,
    async executeJavaScript(js){
      calls.push(js);
      await doDuring?.(calls.length);
      return {...snapshot,url:loaded};
    },
  });
  const win={id:1,active:'active',win:{isDestroyed:()=>false},tabs:new Map([['active',{url,view:{webContents:wc}}]])};
  const env=createContext({
    Set, Map, aiPage, windows:new Map([[1,win]]), require:()=>scope,
    Aof:()=>({st:win,A:account}), pagePrefs:()=>({usePage:account.usePage,contextChars:1000}),
    ipcMain:{handle:(name,fn)=>installed.set(name,fn)},setTimeout,clearTimeout,
    siteHost:u=>new URL(u).hostname,siteAiOff:()=>account.off,
  });
  runInContext(code,env);
  return {account,calls,wc,read:(options={sidebar:true,question:'cedar correction'})=>installed.get('dex:ai-read-page')({},options),
    meta:()=>installed.get('dex:ai-current-page-source')({}), during:f=>{doDuring=f;},
    move:(target,notify=true)=>{loaded=target;if(notify)wc.emit('did-start-navigation',{isMainFrame:true});},
    close:()=>{alive=false;}};
}
test('metadata preview does not traverse, wake or extract a tab',()=>{
  const f=integration();
  assert.equal(f.meta().title,snapshot.title);
  assert.equal(f.calls.length,0);
  f.account.off=true;
  assert.equal(f.meta().ok,false);
  f.account.off=false;f.account.usePage=false;
  assert.equal(f.meta().ok,false);
  assert.equal(f.calls.length,0);
});
test('sidebar refuses off-setting and discards any navigation or replacement while reading',async()=>{
  const disabled=integration();disabled.account.usePage=false;
  assert.equal((await disabled.read()).ok,false);
  assert.equal(disabled.calls.length,0);
  for(const change of [
    f=>f.move('https://replacement.invalid/page'),
    f=>f.move(url), // same-address main-frame reload is still a new document
    f=>f.move('https://replacement.invalid/page',false),
    f=>{f.account.off=true;},
    f=>{f.account.usePage=false;},
    f=>f.close(),
  ]){
    const f=integration();
    f.during(n=>{if(n===2)change(f);});
    const ret=await f.read();
    assert.equal(ret.ok,false);
    assert.equal(ret.context,undefined);
    if(!/closed/i.test(ret.error))assert.equal(f.wc.listenerCount('did-start-navigation'),0);
  }
});
test('normal sidebar sends a bounded, relevant captured passage and unregisters its monitor',async()=>{
  const f=integration();
  const result=await f.read();
  assert.equal(result.ok,true);
  assert.equal(result.context.kind,'page');
  assert.match(result.context.text,/7\.5 mm/);
  assert.equal(f.wc.listenerCount('did-start-navigation'),0);
  assert.equal(f.calls.length,2);
});

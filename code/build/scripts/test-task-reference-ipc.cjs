'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { createRequire } = require('node:module');
const { registerTaskReferences } = require('../../code/src/main/task-reference-ipc');

const SHELL = 'file:///app/src/renderer/shell.html';
const PAGE = 'dexerion://task-references';
const DATA = 'https://site.example/read?q=1#p';
const task = { id:'t1', title:'Release research', dueMs:2012345678901, hasTime:true, createdAt:123 };
const callback = name => 'dex:task-reference-' + name;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'dex-ref-ipc-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const filename = require.resolve('../../code/src/main/profile'), mod = {exports:{}};
  const local = createRequire(filename);
  new Function('require','module','__dirname',fs.readFileSync(filename,'utf8'))(
    id=>id==='electron' ? {app:{getPath:()=>root}} : local(id), mod, path.dirname(filename));
  const profile = new mod.exports.ProfileStore(), windows = new Map();
  const handlers = new Map(), identities = new WeakMap(), tasks = new Map(), ids = new Set();
  let time = 10_000, seq = 0, breakWrite = false;
  function wc(url) {
    return {mainFrame:{url},getURL(){return this.mainFrame.url;},getTitle:()=>'<b>Web title</b>',isDestroyed:()=>false,isLoadingMainFrame:()=>false};
  }
  function newTab(winId,url) {
    const st=windows.get(winId), id='tab'+(++seq);
    const w = wc(url); st.tabs.set(id,{view:{webContents:w}});
    identities.set(w,{st,internal:url.startsWith('dexerion:'),shell:false,tab:id});
    st.active=id; return id;
  }
  function createWin(id,accountId) {
    ids.add(accountId);
    const sw=wc(SHELL), st={id,accountId,win:{webContents:sw},tabs:new Map()};
    windows.set(id,st); identities.set(sw,{st,shell:true,internal:true,tab:null});
    if(!tasks.has(accountId)) tasks.set(accountId,[structuredClone(task)]);
    return st;
  }
  registerTaskReferences({
    ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},
    chromeSender:e=>identities.get(e.sender)||{},
    isShell:(e,st)=> e.sender===st.win.webContents && e.senderFrame.url===SHELL,
    accountDir:id=>profile.accountDir(id),getAccountMeta:id=>ids.has(id),getTasks:id=>tasks.get(id),
    writeJsonAtomic:(p,value)=>{if(breakWrite)throw Error('test write');mod.exports.writeJsonAtomic(p,value);},newTab,now:()=>time,
  });
  function call(w,name,...args) {return handlers.get(name)({sender:w,senderFrame:w.mainFrame},...args);}
  const page=st=>st.tabs.get(st.active).view.webContents;
  return {call,createWin,newTab,page,handlers,tasks,ids,wc,
    file:st=>path.join(profile.accountDir(st.accountId),'task-references.json'),
    advance:ms=>time+=ms,breakWrite:v=>breakWrite=v};
}

test('active tab explicitly staged by shell, exact account isolation across windows/reload, URL chosen by main',t=>{
  const f=fixture(t), a=f.createWin('w1','A'), b=f.createWin('w2','B');
  f.newTab(a.id,DATA); const unchanged=structuredClone(f.tasks.get('A'));
  assert.deepEqual(f.call(a.win.webContents,'dex:task-references-stage'),{ok:true});
  const target=f.page(a), id=a.active, list=()=>f.call(target,'dex:task-references-list');
  assert.equal(list().source.url,DATA); assert.equal(fs.existsSync(f.file(a)),false);
  const row=f.call(target,callback('attach'),'t1','https://not-the-source.example/');
  const ref=row.tasks[0].references[0];
  assert.equal(ref.url,DATA); assert.equal(row.ok,true);
  assert.equal(f.call(target,callback('attach'),'t1').reason,'duplicate');
  const sibling=f.createWin('w3','A'); f.newTab(sibling.id,PAGE);
  const siblingPage=f.page(sibling); const same=f.call(siblingPage,'dex:task-references-list');
  assert.equal(same.source,null); assert.equal(same.tasks[0].references[0].id,ref.id);
  f.newTab(b.id,PAGE); const other=f.page(b);
  assert.deepEqual(f.call(other,'dex:task-references-list').tasks[0].references,[]);
  assert.equal(f.call(other,callback('open'),'t1',ref.id).reason,'stale');
  assert.equal(f.call(other,callback('remove'),'t1',ref.id).reason,'stale');
  assert.equal(fs.existsSync(f.file(b)),false);
  assert.equal(f.call(target,callback('open'),'t1',ref.id,'https://not-the-destination.example/').ok,true);
  assert.equal(f.page(a).getURL(),DATA);
  a.active=id;f.advance(600000);assert.equal(list().source,null);
  assert.equal(f.call(target,callback('remove'),'t1',ref.id).ok,true);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file(a),'utf8')),{});
  assert.deepEqual(f.tasks.get('A'),unchanged);
});

test('no profile access from wrong frame, page, private/preview, inactive/deleted account or website; no unsafe staging',t=>{
  const f=fixture(t), st=f.createWin('win','owner');
  const call=(w,name='dex:task-references-list')=>f.call(w,name);
  const stage=()=>call(st.win.webContents,'dex:task-references-stage');
  f.newTab(st.id,'https://example.test/?access_token=private');assert.equal(stage().reason,'unavailable');
  f.page(st).mainFrame.url=DATA; f.page(st).isLoadingMainFrame=()=>true;assert.equal(stage().reason,'unavailable');
  const site=f.page(st); assert.throws(()=>call(site),/denied/);
  f.newTab(st.id,PAGE); const p=f.page(st), saved=st.active;
  assert.throws(()=>call(p,'dex:task-references-stage'),/denied/);
  assert.throws(()=>f.handlers.get('dex:task-references-list')({sender:p,senderFrame:{url:PAGE}}),/denied/);
  for (const url of ['dexerion://history','dexerion://task-references.example','dexerion://task-references/other','https://task-references/']) {
    p.mainFrame.url=url; assert.throws(()=>call(p),/denied/);
  }
  p.mainFrame.url=PAGE; f.newTab(st.id,PAGE); assert.throws(()=>call(p),/denied/);st.active=saved;
  for (const key of ['private','preview']) {st[key]=true; assert.throws(()=>call(p),/denied/);assert.throws(stage,/denied/);st[key]=false;}
  f.ids.delete('owner'); assert.throws(()=>call(p),/denied/);
  assert.equal(fs.existsSync(f.file(st)),false);
});

test('damaged, unsupported, oversized and unavailable account records never become an empty successful save',t=>{
  const f=fixture(t),st=f.createWin('w1','A');
  f.newTab(st.id,DATA); f.call(st.win.webContents,'dex:task-references-stage');
  const p=f.page(st),save=()=>f.call(p,callback('attach'),'t1'),file=f.file(st);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  for(const data of ['[','{}???','[]','null','{"version":4,"items":[]}','{"t1":[{}]}',' '.repeat(2*1024*1024+1)]) {
    fs.writeFileSync(file,data);assert.equal(save().reason,'write-failed');
    assert.equal(fs.readFileSync(file,'utf8'),data);
  }
  fs.writeFileSync(file,'{}');f.breakWrite(true);assert.equal(save().reason,'write-failed');assert.equal(fs.readFileSync(file,'utf8'),'{}');
  f.breakWrite(false); f.tasks.set('A',null); assert.equal(save().reason,'write-failed');assert.equal(fs.readFileSync(file,'utf8'),'{}');
});

test('real task-reference page over actual IPC handlers: select, attach, open, remove; no double write or task mutation',async t=>{
  const {JSDOM} = require('jsdom');
  const f=fixture(t), st=f.createWin('w1','default');
  f.newTab(st.id,DATA); f.call(st.win.webContents,'dex:task-references-stage');
  const p=f.page(st),id=st.active,original=structuredClone(f.tasks.get('default'));
  const pageFile=path.resolve(__dirname,'../../code/src/renderer/pages/task-references.html'),
    script=fs.readFileSync(path.resolve(__dirname,'../../code/assets/task-references-page.js'),'utf8');
  const dom=new JSDOM(fs.readFileSync(pageFile,'utf8'),{url:PAGE,runScripts:'outside-only'});t.after(()=>dom.window.close());
  const w=dom.window,el=id=>w.document.getElementById(id),tick=()=>new Promise(resolve=>setImmediate(resolve));
  w.dexerion={invoke:async(name,...args)=>f.call(p,name,...args)};
  w.eval(script);await tick();
  assert.equal(el('load-error').hidden,true);assert.equal(el('select-pane').hidden,false);
  assert.equal(el('attach').getAttribute('aria-disabled'),'true');assert.equal(fs.existsSync(f.file(st)),false);
  el('task').value='t1';el('task').dispatchEvent(new w.Event('change'));el('attach').click();await tick();
  const ref=JSON.parse(fs.readFileSync(f.file(st),'utf8')).t1[0];
  assert.equal(ref.url,DATA);assert.equal(el('references').querySelector('.ref-name').textContent,'<b>Web title</b>');
  assert.equal(el('references').querySelector('.ref-name b'),null);
  assert.equal(el('attach').getAttribute('aria-disabled'),'true');
  el('references').querySelector('[data-action=open]').click();await tick();
  assert.equal(f.page(st).getURL(),DATA);st.active=id;
  el('references').querySelector('[data-action=remove]').click();await tick();
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file(st),'utf8')),{});
  assert.deepEqual(f.tasks.get('default'),original);
});

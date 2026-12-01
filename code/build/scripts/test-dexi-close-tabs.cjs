'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const closeTabs=require('../../code/src/main/dexi-close-tabs');
const {topics}=require('../../code/src/main/dexi-natural-request');
const same='https://example.test/work#one';
function fixture() {
  const st={id:'w',accountId:'a',activeWorkspace:'main',tabs:new Map(),order:[],active:'active'};
  const closed=[],checked=[];
  function add(id,url=same,extra={}) {
    const wc={url,version:0,isDestroyed:()=>false,isLoadingMainFrame:()=>false,isCurrentlyAudible:()=>false,getURL(){return this.url;}};
    const t={id,url,lastActive:20,workspaceId:'main',view:{webContents:wc},...extra};
    st.tabs.set(id,t);st.order.push(id);
    return t;
  }
  const epoch=wc=>wc.version;
  const plan=(scope='duplicates')=>closeTabs.capture(st,scope,epoch);
  const run=(p,extra={})=>closeTabs.execute(p,st,{scope:p.scope,epoch,live:()=>true,
    guard:async(wc,valid,drop)=>{checked.push(wc);if(valid()) drop();},
    close:id=>{closed.push(id);st.tabs.delete(id);},...extra});
  return {st,add,plan,run,checked,closed};
}
test('duplicate cleanup is a separate model skill from copying a tab, with no permission to broaden a named subset',()=>{
  for (const text of ['Please close my duplicate tabs','Please close my duplicate tabs again','Remove my duplicate browser tabs','Could you tidy up the tabs I opened twice?']) {
    assert.equal(closeTabs.requested(text,'duplicates'),true,text);
    assert.ok(!topics(text).includes('manage_browser_tabs'),text);
  }
  assert.equal(closeTabs.requested('Close all my unpinned tabs','all-unpinned'),true);
  assert.equal(closeTabs.requested('Please close those sleeping tabs','finished'),true);
  for(const text of ['Don’t close duplicate tabs','Should I close duplicate tabs?','Close duplicate tabs from Gmail',
    'Close duplicates except my work tab','Close 2 duplicate tabs','Duplicate the current tab','close my duplicate sleeping tabs']) {
    assert.equal(closeTabs.requested(text,'duplicates'),false,text);
  }
  assert.ok(topics('Duplicate the current tab').includes('manage_browser_tabs'));
});
test('the approval snapshot selects only exact matches, keeps pinned, split, active and out-of-workspace pages, and never wakes sleepers',async()=>{
  const f=fixture();f.add('first');f.add('active');f.add('pin',same,{pinned:true});
  f.add('inactive-workspace',same,{workspaceId:'elsewhere'});
  f.add('fragment','https://example.test/work#two');f.add('internal','dexerion://history');
  f.add('split');f.st.split=['split','active'];
  f.add('lazy',same,{lazy:true,view:null});f.add('sleep',same,{sleeping:true,view:null});f.add('loading',same,{loading:true});
  const p=f.plan();assert.deepEqual(p.victims.map(it=>it.tab.id),['first','lazy','sleep']);
  assert.equal(closeTabs.copy(p).what,'Close 3 duplicate tabs?');
  f.add('new');const result=await f.run(p);assert.equal(result.ok,true);
  assert.deepEqual(f.closed,['first','lazy','sleep']);assert.equal(f.checked.length,1);
  for(const id of ['active','pin','inactive-workspace','fragment','internal','split','new','loading']) assert.ok(f.st.tabs.has(id),id);
});
test('changed account, workspace, request, mode, selected tab, object, or either document prevents closing',async()=>{
  for (const change of [
    f=>f.st.accountId='other',f=>f.st.activeWorkspace='other',f=>f.st.private=true,f=>f.st.preview=true,
    f=>f.st.active='victim',f=>f.st.tabs.get('victim').pinned=true,f=>f.st.tabs.get('victim').lastActive++,
    f=>f.st.tabs.get('keep').view.webContents.version++,f=>f.st.tabs.get('victim').view.webContents.version++,
    f=>f.st.tabs.set('keep',{...f.st.tabs.get('keep')}),f=>f.st.tabs.get('victim').view.webContents.isCurrentlyAudible=()=>true,
    f=>f.st.tabs.get('keep').view.webContents.url='https://elsewhere.test/',
  ]) {
    const f=fixture();f.add('keep');f.add('victim');const p=f.plan();
    change(f);const result=await f.run(p);assert.equal(result.ok,false,String(change));assert.deepEqual(f.closed,[]);
  }
  const f=fixture();f.add('keep');f.add('victim');const p=f.plan();
  for (const opt of [{scope:'all-unpinned'},{live:()=>false},{guard:async()=>false},
    {guard:async(_wc,_valid,drop)=>{f.st.active='victim';drop();}}]) {
    assert.equal((await f.run(p,opt)).ok,false);assert.deepEqual(f.closed,[]);
  }
});
test('failed closes are reported truthfully and a review is bounded to the original ten eligible pages',async()=>{
  const f=fixture();f.add('active');for(let i=0;i<12;i++) f.add('v'+i);
  const p=f.plan('all-unpinned');assert.equal(p.victims.length,10);
  const r=await f.run(p,{close:id=>{if(id==='v3')throw Error(); if(id!=='v6')f.st.tabs.delete(id);}});
  assert.equal(r.ok,true);assert.match(r.result,/Closed 8 unpinned tabs\. Kept 2/);
  assert.ok(f.st.tabs.has('v10') && f.st.tabs.has('v11') && f.st.tabs.has('active'));
  assert.equal(f.plan('finished').victims.length,0);
  const s=f.add('dormant',same,{sleeping:true,view:null});assert.deepEqual(f.plan('finished').victims.map(x=>x.tab),[s]);
});

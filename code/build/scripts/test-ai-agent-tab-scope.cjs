'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const vm = require('node:vm');
const research = require('../../code/src/main/ai-research');
const aiPage = require('../../code/src/main/ai-page');
const consentTabs = require('../../code/src/main/ai-read-tabs');

const source = fs.readFileSync(require.resolve('../../code/src/main/browser'), 'utf8');
function between(start, end) {
  const first = source.indexOf(start), last = source.indexOf(end, first + 1);
  assert.ok(first >= 0 && last > first);
  return source.slice(first, last);
}
function fixture() {
  const windows = new Map(), account = { cross:true, off:[] };
  const permitted = new Set(['personal','work']), read = [], wakes = [], moves = [], hidden = [];
  let choice = false, beforeResolve, beforeExtract;
  class Contents extends EventEmitter {
    constructor(tab) { super(); this.tab = tab; }
    isDestroyed() { return false; }
    isLoading() { return false; }
    getURL() { return this.tab.url; }
    getTitle() { return this.tab.title; }
    async loadURL() {}
    async executeJavaScript(script) {
      if (script.includes('__dexHalt = false')) return null;
      read.push(this.tab.id);
      await beforeExtract?.(this.tab);
      return {ok:true,url:this.tab.url,title:this.tab.title,text:'Evidence '+this.tab.title};
    }
  }
  const makeWindow = (id, accountId, extra = {}) => {
    const st = {id,accountId,order:[],tabs:new Map(),win:{isDestroyed:()=>false,contentView:{removeChildView(){}}},...extra};
    windows.set(id,st);
    return st;
  };
  const home = makeWindow(1,'personal'), spare = makeWindow(2,'personal');
  const foreign = makeWindow(3,'work'), preview = makeWindow(4,'personal',{preview:true});
  const incognito = makeWindow(5,'personal',{private:true});
  const add = (st, id, title, sleep = false) => {
    const t = {id,title,url:'https://'+id+'.example/',sleeping:sleep};
    st.order.push(id); st.tabs.set(id,t);
    if (!st.active) st.active = id;
    if (!sleep) t.view = {webContents:new Contents(t)};
    return t;
  };
  const available = add(home,'t1','Owner tab');
  add(spare,'t2','Other same-profile tab');
  add(foreign,'t3','Confidential work');
  add(preview,'t4','Preview confidential');
  add(incognito,'t5','Incognito confidential');
  const ctx = vm.createContext({
    windows, research, aiPage, require:()=>consentTabs, getAccountMeta:id=>permitted.has(id), accData:()=>account,
    aiCaps:()=>({agent:true}), agentPrefs:A=>({agentCrossTab:A.cross,agentAllowlistOn:false}), agentSiteAllowed:()=>true,
    siteAiOff:(A,url)=>A.off.includes(url), wakeTab:(id,tid)=>{
      const t=windows.get(id).tabs.get(tid);t.sleeping=false;t.view={webContents:new Contents(t)};return t;
    },
    askSkill:async (_st,call,opts)=>{wakes.push({call,opts});await beforeResolve?.();return {allow:choice};},
    settleTab:async()=>true, execTimeout:p=>p,
    focusWorkspaceTab:(st,id)=>moves.push([st.id,id]), focusWindow(){},
    closeTab:(wid,tid)=>hidden.push([wid,tid]),
  });
  vm.runInContext(between('  function agentTabScope(', '  // Actions whose meaning')+
    between('  const AGENT_PAGE_ACTIONS', '  async function requireAgentCap(')+
    between('  async function dispatchAgentAction(', '  // Batchers keyed by run:'), ctx);
  const run = {id:'fixture',winId:1,accountId:'personal',tabId:available.id,clientReqId:'req'};
  return {dispatch:(action,args={})=>ctx.dispatchAgentAction(run,action,args), run, home, spare, account, read, moves, hidden, wakes,
    allowWake:value=>{choice=value;}, beforeResolve:fn=>{beforeResolve=fn;}, beforeExtract:fn=>{beforeExtract=fn;},
    add,suspend:()=>{run.halted=true;}, permitted};
}

test('Agent tab inventory, search, inspection and synthesized evidence stay inside the originating account', async () => {
  const f = fixture();
  async function check(action, args) {
    const result = await f.dispatch(action,args);
    const serialized = JSON.stringify(result);
    assert.equal(result.ok,true);
    assert.doesNotMatch(serialized,/Confidential work|Preview confidential|Incognito confidential|t[345]\.example/);
    return result;
  }
  assert.deepEqual(Array.from((await check('list_tabs')).tabs, x=>x.tabId),['t1','t2']);
  assert.equal((await check('search_tabs',{query:'Confidential',scanContent:true})).matches.length,0);
  assert.equal((await check('inspect_tabs')).report.counts.inspected,2);
  assert.deepEqual(Array.from((await check('synthesize_tabs',{tabIds:['t3','t2','t5','t1']})).pages,x=>x.id),['t2','t1']);
  assert.equal(f.read.some(id=>['t3','t4','t5'].includes(id)),false);
});

test('a foreign/preview/private ID cannot read, redirect, switch or close even when supplied explicitly', async () => {
  const f = fixture();
  for (const id of ['t3','t4','t5']) for (const action of ['read_tab','switch_tab','close_tab']) {
    const result = await f.dispatch(action,{tabId:id});
    assert.equal(result.ok,false);
    assert.doesNotMatch(result.error,/Confidential|confidential/);
  }
  assert.deepEqual(f.read,[]);assert.deepEqual(f.moves,[]);assert.deepEqual(f.hidden,[]);
  const same = await f.dispatch('switch_tab',{tabId:'t2'});
  assert.equal(same.ok,true);assert.deepEqual(f.moves,[[2,'t2']]);
  const closed = await f.dispatch('close_tab',{tabId:'t1'});
  assert.equal(closed.ok,true);assert.deepEqual(f.hidden,[[1,'t1']]);
  f.run.actWinId=3;f.run.tabId='t3';
  assert.equal((await f.dispatch('list_tabs')).halted,true);
});

test('cross-tab/site policy, mid-read navigation and sleep consent cannot be bypassed via another tool', async () => {
  const f = fixture();
  f.account.cross=false;
  assert.equal((await f.dispatch('read_tab',{tabId:'t2'})).ok,false);
  assert.equal((await f.dispatch('synthesize_tabs',{tabIds:['t1','t2']})).ok,false);
  assert.equal((await f.dispatch('inspect_tabs')).report.counts.inspected,1);
  f.account.cross=true;f.account.off.push('https://t2.example/');
  assert.equal((await f.dispatch('read_tab',{tabId:'t2'})).ok,false);
  f.account.off.length=0;
  f.beforeExtract(tab=>{if(tab.id==='t2')tab.view.webContents.emit('did-start-navigation',{}, {isMainFrame:true});});
  assert.equal((await f.dispatch('read_tab',{tabId:'t2'})).ok,false);
  f.beforeExtract(null);
  const sleepy = f.add(f.spare,'t6','sleeping',true);
  assert.equal((await f.dispatch('read_tab',{tabId:'t6'})).ok,false);
  assert.equal(sleepy.sleeping,true);
  assert.equal(f.wakes.at(-1).opts.once,true);
  f.allowWake(true);
  assert.equal((await f.dispatch('read_tab',{tabId:'t6'})).ok,true);
  assert.equal(sleepy.sleeping,false);
  const synth = f.add(f.spare,'t8','synthesis sleeping',true);
  const counted = await f.dispatch('synthesize_tabs',{tabIds:['t1','t8']});
  assert.equal(counted.ok,true);
  assert.deepEqual(Array.from(counted.pages,x=>x.id),['t1','t8']);
  assert.equal(synth.sleeping,false);
  const next = f.add(f.spare,'t7','late',true);
  f.beforeResolve(f.suspend);
  assert.equal((await f.dispatch('read_tab',{tabId:'t7'})).ok,false);
  assert.equal(next.sleeping,true);
});

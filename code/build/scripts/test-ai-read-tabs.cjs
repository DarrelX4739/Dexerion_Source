'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { createContext, runInContext } = require('node:vm');
const browser = readFileSync(require.resolve('../../code/src/main/browser'), 'utf8');
const readTabs = require('../../code/src/main/ai-read-tabs');
const research = require('../../code/src/main/ai-research');
const workspaceTabs = require('../../code/src/main/workspaces');
const aiPage = require('../../code/src/main/ai-page');

function functions(start, end) {
  return browser.slice(browser.indexOf(start), browser.indexOf(end, browser.indexOf(start) + 1));
}
function fixture() {
  const windows = new Map(), approvals = [], loaded = [], extracted = [];
  const account = { off:[], cross:true };
  let live = true, decision = false, beforeDecision, beforeExtract;
  class WC extends EventEmitter {
    constructor(t) { super(); this.tab = t; this.url = t.lazy ? 'about:blank' : t.url; }
    getURL() { return this.url; }
    getTitle() { return this.tab.title; }
    isDestroyed() { return false; }
    isLoading() { return false; }
    async loadURL(url) { loaded.push(this.tab.id); this.tab.url = this.url = this.tab.redirect || url; }
    async executeJavaScript() {
      extracted.push(this.tab.id);
      await beforeExtract?.(this.tab);
      return { ok:true, url:this.url, title:this.tab.title, text:this.tab.marker + ' ' + 'long '.repeat(4200) };
    }
  }
  const makeWindow = (id, accountId, preview=false) => {
    const w = { id, accountId, preview, activeWorkspace:'main', order:[], tabs:new Map(), win:{isDestroyed:()=>false,contentView:{removeChildView(){}}} };
    windows.set(id,w);
    return w;
  };
  const add = (w, id, marker, mode) => {
    const t = {id,title:marker,marker,url:'https://'+id+'.example/article', sleeping:mode==='sleep',lazy:mode==='lazy'};
    if (t.lazy) t.pendingUrl = t.url;
    if (!t.sleeping) t.view = {webContents:new WC(t)};
    if (!w.order.length) w.active = id;
    w.order.push(id);
    w.tabs.set(id,t);
    return t;
  };
  const home = makeWindow('one','home'), second = makeWindow('two','home');
  const privateWindow = makeWindow('priv','home',true), other = makeWindow('external','other');
  const ctx = createContext({
    windows, research, aiPage, require:() => readTabs, siteAiOff:(a,url)=>a.off.includes(new URL(url).hostname),
    agentPrefs:a=>({agentCrossTab:a.cross,agentAllowlistOn:false}),
    askSkill:async (_st, entry, details) => {
      approvals.push({entry,details}); await beforeDecision?.(); return {allow:decision};
    },
    wakeTab:(wid,id)=>{
      const owner=windows.get(wid), t=owner.tabs.get(id);
      if (!t || t.view || !workspaceTabs.belongs(owner,t)) return t;
      t.sleeping=false; t.view={webContents:new WC(t)}; return t;
    }, settleTab:async()=>true, execTimeout:p=>p,
  });
  runInContext(functions('  function allTabsSnapshot(', '  // Actions whose meaning') +
    functions('  async function readTabById(', '  // The agent uses the same scoped reader'),ctx);
  return {
    home, account, windows, approvals, loaded, extracted,
    add:(...args)=>add(home,...args), second:(...args)=>add(second,...args),
    priv:(...args)=>add(privateWindow,...args), other:(...args)=>add(other,...args),
    run: (opts={})=>ctx.inspectConsentTabs(home,account,{ id:'request',live:()=>live,includeText:true,...opts }),
    choose:x=>{decision=x;}, stop:()=>{live=false;},
    beforeDecision:f=>{beforeDecision=f;}, beforeExtract:f=>{beforeExtract=f;},
    pick:q=>ctx.listConsentTabs(home,q),
  };
}

test('read scope: all five awake pages, fair provider allocation, same-account windows only',async()=>{
  const f=fixture();
  for (let i=1;i<=4;i++) f.add('t'+i,'TOKEN-'+i);
  f.second('t5','TOKEN-5');
  f.other('t6','PRIVATE-ACCOUNT');
  f.priv('t7','PRIVATE-PREVIEW');
  const report=await f.run();
  assert.equal(report.counts.inspected,5);
  const evidence=readTabs.providerEvidence(report);
  for(let i=1;i<=5;i++) assert.match(evidence.text,new RegExp('TOKEN-'+i));
  assert.doesNotMatch(evidence.text,/PRIVATE/);
  assert.ok(evidence.text.length <= 20000);
  assert.equal(f.approvals.length,0);
  assert.equal(f.pick('current tab').length,1);
  assert.equal(f.pick('TOKEN-5').length,1);
});
test('sleep and lazy restore each require a fresh one-time choice; declining still reads awake pages',async()=>{
  const f=fixture();
  f.add('t1','ACTIVE');
  f.add('t2','SLEEP','sleep');
  f.add('t3','LAZY','lazy');
  f.add('t4','OFF-SITE','sleep');
  f.account.off.push('t4.example');
  const denied=await f.run();
  assert.equal(denied.counts.inspected,1);
  assert.equal(f.approvals.length,1);
  assert.match(f.approvals[0].details.copy.what,/Wake 2/);
  assert.equal(f.approvals[0].entry.tier,2);
  assert.deepEqual(f.loaded,[]);
  f.choose(true);
  const approved=await f.run();
  assert.equal(approved.counts.inspected,3);
  assert.equal(f.approvals.length,2);
  assert.deepEqual(f.loaded,['t2','t3']);
  assert.doesNotMatch(readTabs.providerEvidence(approved).text,/OFF-SITE/);
});
test('unavailable sleeping and lazy rows stay unread without a wake prompt',async()=>{
  const f=fixture();
  f.add('t1','ACTIVE');
  f.add('t2','ASLEEP','sleep').workspaceId='other';
  Object.assign(f.add('t3','LAZY','lazy'),{workspaceId:'other',view:null});
  f.choose(true);
  const report=await f.run();
  assert.equal(f.approvals.length,0);
  assert.deepEqual(f.loaded,[]);
  assert.deepEqual(f.extracted,['t1']);
  assert.deepEqual(report.tabs.map(t=>[t.tabId,t.reason]),[['t1',undefined],['t2','asleep'],['t3','asleep']]);
});

test('count pinned and per-window wakeable tabs, preserving awake split peers and result order',async()=>{
  const f=fixture();
  f.add('t1','ACTIVE');
  f.add('t2','PEER');
  f.home.split=['t1','t2'];
  Object.assign(f.add('t3','PIN','sleep'),{pinned:true,workspaceId:'other'});
  f.add('t4','HIDDEN','sleep').workspaceId='other';
  f.windows.get('two').activeWorkspace='other';
  f.second('t5','OTHER WINDOW');
  Object.assign(f.second('t6','UNLOADED','lazy'),{workspaceId:'other',view:null});
  f.second('t7','INACTIVE','sleep').workspaceId='main';
  f.other('t8','EXCLUDED','sleep');
  f.priv('t9','PREVIEW','sleep');
  f.choose(true);
  const report=await f.run();
  assert.equal(f.approvals.length,1);
  assert.match(f.approvals[0].details.copy.what,/Wake 2 /);
  assert.deepEqual(f.loaded,['t3','t6']);
  assert.deepEqual(f.extracted,['t1','t2','t3','t5','t6']);
  assert.deepEqual(report.tabs.filter(t=>!t.ok).map(t=>t.tabId),['t4','t7']);
  assert.equal(report.counts.discovered,7);
  assert.equal(f.home.active,'t1');
  assert.deepEqual(f.home.split,['t1','t2']);
});

test('a workspace switch while deciding cannot transfer a wake approval',async()=>{
  const f=fixture();
  f.add('t1','PIN').pinned=true;
  f.add('t2','BEFORE','sleep').workspaceId='main';
  f.add('t3','AFTER','sleep').workspaceId='other';
  f.beforeDecision(()=>{ f.home.activeWorkspace='other'; });
  f.choose(true);
  const report=await f.run();
  assert.deepEqual(f.loaded,[]);
  assert.deepEqual(f.extracted,['t1']);
  assert.match(f.approvals[0].details.copy.what,/Wake 1 /);
  assert.deepEqual(report.tabs.slice(1).map(t=>t.reason),['asleep','asleep']);
});

test('an existing lazy view needs consent to load in place without a new mount',async()=>{
  const f=fixture();
  f.add('t1','ACTIVE');
  const tab=f.add('t2','IN PLACE','lazy');
  tab.workspaceId='other';
  const view=tab.view;
  await f.run();
  assert.deepEqual(f.loaded,[]);
  f.choose(true);
  const report=await f.run();
  assert.equal(f.approvals.length,2);
  assert.deepEqual(f.loaded,['t2']);
  assert.equal(tab.view,view);
  assert.equal(report.counts.inspected,2);
});

test('pinning an unavailable tab during an approved read cannot add it to that wake set',async()=>{
  const f=fixture();
  f.add('t1','ACTIVE');
  f.add('t2','ELIGIBLE','sleep');
  const hidden=f.add('t3','HIDDEN','sleep');
  hidden.workspaceId='other';
  f.beforeExtract(t=>{ if(t.id==='t1') hidden.pinned=true; });
  f.choose(true);
  const report=await f.run();
  assert.deepEqual(f.loaded,['t2']);
  assert.equal(report.tabs[2].reason,'asleep');
  assert.match(f.approvals[0].details.copy.what,/Wake 1 /);
  f.choose(false);
  const next=await f.run();
  assert.equal(f.approvals.length,2);
  assert.equal(next.tabs[2].reason,'left sleeping');
  assert.deepEqual(f.loaded,['t2']);
});

test('the inspection cap and failed awake reads do not change with workspace filtering',async()=>{
  const f=fixture();
  f.add('t1','ACTIVE');
  f.add('t2','AWAKE').workspaceId='other';
  f.add('t3','OUTSIDE LIMIT','sleep');
  f.beforeExtract(t=>{ if(t.id==='t2') throw Error('fixture read failure'); });
  const report=await f.run({maxTabs:2});
  assert.deepEqual(f.extracted,['t1','t2']);
  assert.equal(f.approvals.length,0);
  assert.equal(report.tabs[1].reason,'read failed');
  assert.equal(report.tabs[2].reason,'inspection limit reached');
});

test('a closed/replaced tab never wakes; a newly opened one is outside approval',async()=>{
  const f=fixture();
  f.add('t1','ACTIVE');
  f.add('t2','WAS-ASLEEP','sleep');
  const picks=f.pick('');
  f.beforeDecision(()=>{
    f.home.tabs.delete('t2');
    f.add('t2','REPLACEMENT','sleep');
    f.add('t9','NEW-TAB','sleep');
  });
  f.choose(true);
  const report=await f.run({picks});
  assert.equal(report.counts.inspected,1);
  assert.deepEqual(f.loaded,[]);
  assert.doesNotMatch(readTabs.providerEvidence(report).text,/REPLACEMENT|NEW-TAB|WAS-ASLEEP/);
});
test('redirect, disabled cross-tab, document navigation while extracting and stop fail closed',async()=>{
  const f=fixture();
  f.add('t1','ACTIVE');
  const t2=f.add('t2','REDIRECT','sleep'); t2.redirect='https://private.example/redirect';
  const t3=f.add('t3','CHANGING');
  f.account.off.push('private.example');
  f.choose(true);
  f.beforeExtract(t=>{ if(t===t3) t.view.webContents.emit('did-start-navigation',{}, { isMainFrame:true }); });
  assert.equal((await f.run()).counts.inspected,1);
  assert.deepEqual(f.loaded,['t2']);
  assert.equal(f.extracted.includes('t2'),false);
  f.account.cross=false;
  assert.equal((await f.run()).counts.inspected,1);
  f.account.cross=true;
  f.add('t4','SECOND_SLEEP','sleep');
  f.beforeDecision(()=>f.stop());
  assert.equal((await f.run()).ok,false);
  assert.deepEqual(f.loaded,['t2']);
});

test('the read-only shortcut does not intercept broader actions or current-page requests', () => {
  for (const text of ['Compare my open tabs', 'Please compare all my open tabs again?',
    'Compare my open tabs. Summarise where they agree and disagree, with each point linked to its source.']) {
    assert.equal(readTabs.COMPARE.test(text), true, text);
  }
  for (const text of ['Compare my open tabs then build a report', 'Summarize this page',
    'Compare this tab with the last article']) assert.equal(readTabs.COMPARE.test(text), false, text);
});

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../../code/src/main/browser'), 'utf8');
const start = source.indexOf('  async function readActivePage(');
const end = source.indexOf("  ipcMain.handle('dex:ai-read-page'", start);
assert.ok(start >= 0 && end > start);
function fixture(url = 'https://article.example/asked-for') {
  const calls = [], tabReadDocumentEpoch = new WeakMap();
  const account = {};
  let wc = {
    url, destroyed:false,
    getURL:()=>wc.url, getTitle:()=>'Article', isDestroyed:()=>wc.destroyed,
    async executeJavaScript(script) {
      const stage = script === 'snapshot' || script === 'captions' ? script : 'sweep';
      calls.push(stage);
      await fixtureAt?.(stage);
      return stage === 'captions' ? {ok:true,title:'Captions',segments:['Approved transcript']}
        : {ok:true,url:dataUrl || wc.url,text:'Original page',title:'Article',selection:'Selection'};
    },
  };
  const t = {url,view:{webContents:wc}};
  const state = {id:1,accountId:'default',active:'t1',tabs:new Map([['t1',t]]),win:{isDestroyed:()=>false}};
  const windows = new Map([[1,state]]);
  let fixtureAt, flipped = false, dataUrl, built = 0;
  const ctx = vm.createContext({windows,tabReadDocumentEpoch,setTimeout,clearTimeout,
    siteAiOff:()=>flipped,siteHost:u=>new URL(u).hostname,pagePrefs:()=>({}),
    aiPage:{isUnreadable:()=>false,isYouTubeWatch:()=>url.includes('youtube'),pageSweep(){},snapshotScript:()=>'snapshot',
      youtubeTranscriptScript:()=>'captions',buildPageContext:d=>{built++;return {text:d.text};}},
  });
  vm.runInContext(source.slice(start,end),ctx);
  return {calls, run:()=>ctx.readActivePage(state,account), buildCount:()=>built,
    at:fn=>{fixtureAt=fn;}, navigate(next = url){wc.url=next;tabReadDocumentEpoch.set(wc,(tabReadDocumentEpoch.get(wc)||0)+1);},
    newContents(){t.view={webContents:{...wc}};}, close(){state.tabs.clear();}, off(){flipped=true;},
    snapshotFrom(other){dataUrl=other;},
  };
}

test('the unchanged page and YouTube transcript still return context from the selected document', async () => {
  const page = fixture(), out = await page.run();
  assert.deepEqual(page.calls,['sweep','snapshot']);
  assert.equal(out.ok,true);
  assert.equal(out.context.text,'Original page');
  assert.equal(out.selection,'Selection');
  const video = fixture('https://youtube.com/watch?v=example');
  assert.match((await video.run()).context.text,/Approved transcript/);
  assert.deepEqual(video.calls,['captions']);
});

test('cross-origin navigation, same-URL reload and tab replacement between sweep and extraction fail closed',async()=>{
  for (const change of [
    f=>f.navigate('https://other.example/never-submit'), f=>f.navigate(), f=>f.newContents(),
  ]) {
    const f=fixture();f.at(stage=>{if(stage==='sweep')change(f);});
    const r=await f.run();
    assert.equal(r.ok,false);
    assert.match(r.error,/page changed/);
    assert.equal(r.context,undefined);
    assert.deepEqual(f.calls,['sweep']);
    assert.equal(f.buildCount(),0);
  }
});

test('navigation during extraction, inconsistent snapshot URL, transcript drift and privacy opt-out discard context',async()=>{
  for (const [url, change, error] of [
    [undefined,(f,stage)=>{if(stage==='snapshot')f.navigate();},/page changed/],
    [undefined,f=>f.snapshotFrom('https://other.example/not-this-page'),/page changed/],
    ['https://youtube.com/watch?v=example',(f,stage)=>{if(stage==='captions')f.navigate();},/page changed/],
    [undefined,(f,stage)=>{if(stage==='sweep')f.off();},/turned off/],
    [undefined,(f,stage)=>{if(stage==='snapshot')f.close();},/tab was closed/],
  ]) {
    const f=fixture(url);f.at(stage=>change(f,stage));
    const r=await f.run();
    assert.equal(r.ok,false);
    assert.match(r.error,error);
    assert.equal(r.context,undefined);
    assert.equal(f.buildCount(),0);
  }
});

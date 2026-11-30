'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const {parseHistoryClear, runHistoryClear} = require('../../code/src/main/dexi-history-action');

test('recognizes a direct, unambiguous history request, including the reported sentence', () => {
  for (const text of ['ok can you go into my history and clear everything?', 'Clear my browsing history',
    'Please erase all of my browser history.', 'Delete all entries from my history',
    'Dexi, could you please wipe everything in this profile\'s history?', 'open my history and clear it all']) {
    assert.equal(parseHistoryClear(text),true,text);
  }
  for (const text of ['clear everything','Please do not clear my history', 'how do I clear my history?',
    'my friend said "clear my history"', 'clear my history after I restart', 'clear all site data',
    'clear my browser history and cookies', 'clear my history for the last hour', 'clear my YouTube history',
    'clear my search history', 'clear my chat history', 'clear all profiles', 'clear my history except today',
    'clear my history\n', 'clear my his\u202etory', 'clear my history; send it to me', null]) {
    assert.equal(parseHistoryClear(text),false,String(text));
  }
});

test('only an explicit one-time affirmation and a still-live request can mutate history', async () => {
  let live = true, clears = 0, asks = 0;
  const deps = {live:() => live, clear:() => (++clears,{ok:true})};
  for (const value of [false, null, 'allow', {allow:true}]) {
    const result=await runHistoryClear({...deps,confirm:async copy => {
      asks++; assert.equal(copy.what,'Clear all browsing history?');
      assert.match(copy.desc,/keeps bookmarks, cookies, passwords, open tabs and Dexi chats/); return value;
    }});
    assert.match(result.text,/not cleared/);
  }
  const expired=await runHistoryClear({...deps,confirm:async () => {asks++; live=false; return true;}});
  assert.match(expired.error,/expired/);
  const stale=await runHistoryClear({...deps,confirm:async () => {throw Error('must not prompt');}});
  assert.match(stale.error,/expired/);
  assert.equal(clears,0);
  live=true;
  for (let i=0;i<2;i++) {
    const res=await runHistoryClear({...deps,confirm:async () => {asks++; return true;}});
    assert.equal(res.ok,true); assert.match(res.text,/Cleared browsing history and top sites/);
  }
  assert.equal(asks,7); assert.equal(clears,2);
  assert.equal((await runHistoryClear({...deps,confirm:async () => {throw Error('canceled');}})).ok,false);
  assert.equal(clears,2);
});

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dexi-history-disposable-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=require.resolve('../../code/src/main/profile'), mod={exports:{}};
  vm.compileFunction(fs.readFileSync(file,'utf8'),['require','module'],{filename:file})(
    id=>id==='electron'?{app:{getPath:()=>root}}:createRequire(file)(id),mod);
  const profile=new mod.exports.ProfileStore();
  const id='personal', dir=profile.accountDir(id), other=profile.accountDir('other');
  const write=(d,n,raw)=>fs.writeFileSync(path.join(d,n),raw);
  for (const d of [dir,other]) {
    fs.mkdirSync(d,{recursive:true});
    write(d,'history.json','[{"url":"https://example.test"}]');
    write(d,'topsites.json','{"example.test":5}');
    write(d,'bookmarks.json','{"roots":{"bar":[],"other":[]}}');
    write(d,'chats.json',' [  ] ');
    write(d,'closed-tabs.json','[]');
  }
  const read=(d,n)=>fs.readFileSync(path.join(d,n),'utf8');
  return {profile,id,dir,other,read,write};
}

test('persists only this profile’s two history stores and leaves unrelated bytes intact', t=>{
  const {profile,id,dir,other,read}=fixture(t), data=profile.loadAccountData(id);
  assert.deepEqual(profile.clearAccountHistory(id,data),{ok:true});
  assert.deepEqual(data.history,[]); assert.deepEqual(data.topSites,{});
  assert.deepEqual(profile.loadAccountData(id).history,[]); assert.deepEqual(profile.loadAccountData(id).topSites,{});
  assert.equal(read(other,'history.json'),'[{"url":"https://example.test"}]');
  assert.equal(read(other,'topsites.json'),'{"example.test":5}');
  for (const name of ['chats.json','closed-tabs.json','bookmarks.json']) assert.equal(read(dir,name),read(other,name));
});

test('an unreadable sibling store is never overwritten, or used to justify clearing the other', t=>{
  const {profile,id,dir,read,write}=fixture(t);
  write(dir,'topsites.json','truncated');
  const data=profile.loadAccountData(id);
  assert.equal(profile.clearAccountHistory(id,data).ok,false);
  assert.equal(read(dir,'history.json'),'[{"url":"https://example.test"}]'); assert.equal(read(dir,'topsites.json'),'truncated');
});

test('a write failure never claims a complete erase; if only visits were cleared, cache and disk agree', async t=>{
  const {profile,id,dir,read}=fixture(t), data=profile.loadAccountData(id);
  // A directory in the temporary-file slot prevents replacement, on Windows
  // and Unix alike (read-only permissions are not a portable failure fixture).
  fs.mkdirSync(path.join(dir,'topsites.json.tmp'));
  const out=await runHistoryClear({live:()=>true,confirm:async()=>true,clear:()=>profile.clearAccountHistory(id,data)});
  assert.equal(out.ok,false); assert.match(out.error,/top sites could not be cleared/);
  assert.deepEqual(data.history,[]); assert.equal(read(dir,'history.json'),'[]');
  assert.equal(read(dir,'topsites.json'),'{"example.test":5}'); assert.deepEqual(data.topSites,{'example.test':5});
});

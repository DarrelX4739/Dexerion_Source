'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const { inspectPersistedFixture, bookmarkContentReady }=require('../e2e/native-bookmark-restart.cjs');

test('post-quit match requires both Library selections plus the nested app-written and isolated data', t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dex-bookmark-admission-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const selected=id=>({accountId:id,activeIndex:0,tabs:[{url:'dexerion://bookmarks'}]});
  const urls={ alpha:'https://fixture.example/alpha', pinned:'https://fixture.example/pinned' };
  const write=(file,value)=>fs.writeFileSync(path.join(root,file),JSON.stringify(value));
  fs.mkdirSync(path.join(root,'Accounts','default'),{recursive:true});
  fs.mkdirSync(path.join(root,'Accounts','other'),{recursive:true});
  const folders=[{id:'a',name:'Travel'},{id:'b',name:'Research',parentId:'a'},{id:'c',name:'Reports',parentId:'b'}];
  write('Accounts/default/bookmarks.json',{tabFolders:folders,roots:{bar:[{title:'Pinned link',url:urls.pinned}],
    other:[{title:'Alpha',url:urls.alpha,tabFolderId:'c'}]}});
  const ok=()=>inspectPersistedFixture(root,'other',urls).ok;
  write('tabs.json',{windows:[selected('default')]});
  assert.equal(ok(),false);
  assert.equal(inspectPersistedFixture(root,'other',urls,{singleWindow:true}).ok,true);
  write('tabs.json',{windows:[selected('default'),{...selected('other'),activeIndex:1}]});
  assert.equal(ok(),false);
  write('tabs.json',{windows:[selected('default'),selected('other')]});
  assert.equal(ok(),true);
  write('Accounts/other/bookmarks.json',{roots:{bar:[{title:'Unexpected'}],other:[]}});
  assert.equal(ok(),false);
});

test('matched native observation requires both owned shells and nested content, not only shell readiness', () => {
  const matched = counts => bookmarkContentReady(counts,{requireNested:true});
  const two={visible:2,libraries:2,main:1,isolated:1};
  assert.equal(bookmarkContentReady(two),true); // Historical two-window observer.
  assert.equal(matched(two),false);
  assert.equal(matched({...two,nested:1,libraries:1}),false);
  assert.equal(matched({...two,nested:1,visible:1}),false);
  assert.equal(matched({...two,nested:1,isolated:0}),false);
  assert.equal(matched({...two,nested:1}),true);
  const one={visible:1,libraries:1,main:1,isolated:0};
  assert.equal(bookmarkContentReady(one,{singleWindow:true}),false);
  assert.equal(bookmarkContentReady({...one,nested:1},{singleWindow:true}),true);
});

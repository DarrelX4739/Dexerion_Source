'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {registerLibraryPages}=require('../../code/src/main/library-pages');
const workspaceTabs=require('../../code/src/main/workspaces');
const makeEntry=(id,url,workspaceId='default',extras={})=>({id,url,workspaceId,...extras});
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dex-night-lib-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const accountDir=id=>path.join(root,id);
  const accounts=new Map(), getAccountMeta=id=>['a','b'].includes(id);
  const accData=id=>{if(!accounts.has(id))accounts.set(id,{closedTabs:[]});return accounts.get(id);};
  const handles=new Map(), opened=[],restored=[];
  let failClosed=false, failOpen=false, failSnapshot=false, snapshotWrites=0;
  const frame={url:'dexerion://sessions'},sender={mainFrame:frame},e={sender,senderFrame:frame};
  const tabs=[makeEntry('lib',frame.url),makeEntry('pin','https://pin.test/','b',{pinned:true}),
    makeEntry('site','https://visible.test/'),makeEntry('hide','https://secret.test/','b'),
    makeEntry('cred','https://www.example.test/?access_token=s')];
  const st={accountId:'a',id:9,active:'lib',activeWorkspace:'default',tabs:new Map(tabs.map(t=>[t.id,t])),order:tabs.map(t=>t.id)};
  const caller={st,tab:'lib',internal:true};
  const pages=registerLibraryPages({ipcMain:{handle:(n,f)=>handles.set(n,f)},chromeSender:()=>caller,getAccountMeta,profile:{accountDir,canReadClosedTabs:()=>true,
    saveClosedTabs:(_id,rows)=> !failClosed},accData,writeJsonAtomic:(f,v)=>{
      if (failSnapshot) throw Error('fixture write failure');
      fs.writeFileSync(f,JSON.stringify(v));
      snapshotWrites++;
    },
    workspaceTabs,newWindow:(...inputs)=>{restored.push(inputs);return 1;},newTab:(...inputs)=>{opened.push(inputs);return failOpen?null:'new';}});
  return {frame,e,st,caller,accountDir,accData,opened,restored,pages,failClosed:v=>{failClosed=v;},failOpen:v=>{failOpen=v;},
    failSnapshot:v=>{failSnapshot=v;}, snapshotWrites:()=>snapshotWrites,
    invoke:(name,...args)=>handles.get('dex:'+name)(e,...args)};
}
test('saved workspace keeps pinned and visible web tabs; restore is additive and account-scoped',t=>{
  const f=fixture(t);
  const r=f.invoke('sessions-save','Field work');assert.equal(r.ok,true);
  assert.deepEqual(f.invoke('sessions-list').sessions.map(s=>[s.name,s.tabCount]),[['Field work',2]]);
  const got=f.invoke('sessions-detail',r.id).session;
  assert.deepEqual(got.tabs.map(t=>t.url),['https://pin.test/','https://visible.test/']);
  assert.equal(f.invoke('sessions-restore',r.id).ok,true);
  assert.deepEqual(f.restored,[[null,'a',{tabs:got.tabs,activeIndex:0}]]);
  f.st.accountId='b';assert.deepEqual(f.invoke('sessions-list').sessions,[]);
  assert.equal(f.invoke('sessions-restore',r.id).code,'not-found');
  f.st.accountId='a';
  const file=path.join(f.accountDir('a'),'saved-sessions.json'),raw=JSON.parse(fs.readFileSync(file,'utf8'));
  raw[0].futureField={color:'teal'}; raw[0].tabs[0].futureIcon='star';
  fs.writeFileSync(file,JSON.stringify(raw));
  assert.equal(f.invoke('sessions-rename',r.id,'Review').ok,true);
  const renamed=JSON.parse(fs.readFileSync(file,'utf8'))[0];
  assert.deepEqual(renamed.futureField,{color:'teal'});assert.equal(renamed.tabs[0].futureIcon,'star');
  assert.equal(f.invoke('sessions-remove',r.id).ok,true);
});
test('unreadable or invalid snapshot is preserved byte-for-byte',t=>{
  const f=fixture(t);
  for(const s of ['{bad','{}','[{"future":"format"}]']) {
    fs.mkdirSync(f.accountDir('a'),{recursive:true});
    const file=path.join(f.accountDir('a'),'saved-sessions.json');fs.writeFileSync(file,s);
    assert.equal(f.invoke('sessions-save','Never overwrite').code,'io');
    assert.equal(fs.readFileSync(file,'utf8'),s);
  }
});
test('Dexi saves the exact approved visible workspace to the existing account store without overwriting',t=>{
  const f=fixture(t), {pages,st}=f;
  const before=pages.captureWorkspace(st);
  assert.deepEqual(before.tabs.map(t=>t.url),['https://pin.test/','https://visible.test/']);
  assert.equal(pages.saveWorkspace({...st,id:st.id+1},before,'Evening work').code,'stale');
  st.tabs.get('site').url='https://changed.test/';
  assert.equal(pages.saveWorkspace(st,before,'Evening work').code,'stale');
  st.tabs.get('site').url='https://visible.test/';
  st.activeWorkspace='b';
  assert.equal(pages.saveWorkspace(st,before,'Evening work').code,'stale');
  st.activeWorkspace='default';
  st.accountId='b';
  assert.equal(pages.saveWorkspace(st,before,'Evening work').code,'stale');
  assert.equal(fs.existsSync(f.accountDir('b')),false);
  st.accountId='a';
  st.private=true;
  assert.equal(pages.captureWorkspace(st).code,'profile');
  assert.equal(pages.saveWorkspace(st,before,'Evening work').code,'stale');
  st.private=false;
  assert.equal(fs.existsSync(f.accountDir('a')),false);
  assert.equal(pages.saveWorkspace(st,before,'Evening work').ok,true);
  assert.equal(pages.saveWorkspace(st,before,'evening WORK').code,'duplicate-name');
  assert.deepEqual(f.invoke('sessions-list').sessions.map(s=>[s.name,s.tabCount]),[['Evening work',2]]);
  const file=path.join(f.accountDir('a'),'saved-sessions.json');
  fs.writeFileSync(file,'{bad');
  assert.equal(pages.saveWorkspace(st,before,'Other work').code,'io');
  assert.equal(fs.readFileSync(file,'utf8'),'{bad');
  assert.deepEqual(f.opened,[]);
  assert.deepEqual(f.restored,[]);
});
test('recent tabs require persistable IDs, open before removing, and preserve long URLs and account isolation',t=>{
  const f=fixture(t);f.frame.url='dexerion://recently-closed';
  const aa=f.accData('a'), bb=f.accData('b'), url='https://long.example/#'+'x'.repeat(8490);
  aa.closedTabs=[{url,title:'long'}, {url:'dexerion://settings',title:'Internal'}];bb.closedTabs=[{url:'https://other.test/',title:'Other'}];
  f.failClosed(true);assert.equal(f.invoke('recently-closed-list').reason,'write-failed');assert.equal(aa.closedTabs[0].id,undefined);
  f.failClosed(false);const [row]=f.invoke('recently-closed-list');assert.equal(row.url,url);
  f.st.accountId='b';assert.equal(f.invoke('recently-closed-remove',row.id).reason,'stale');
  f.st.accountId='a';f.failOpen(true);assert.equal(f.invoke('recently-closed-restore',row.id).reason,'open-failed');
  assert.equal(aa.closedTabs.length,2);f.failOpen(false);
  assert.equal(f.invoke('recently-closed-restore',row.id).ok,true);
  assert.deepEqual(f.opened.at(-1),[9,url,false]);assert.equal(aa.closedTabs.length,1);
  assert.equal(f.invoke('recently-closed-remove',row.id).reason,'stale');
});
test('route ownership rejects private, preview, background, child, external and wrong internal callers',t=>{
  for(const [key,change] of Object.entries({
    private:f=>{f.st.private=true;},preview:f=>{f.st.preview=true;},background:f=>{f.st.active='site';},
    child:f=>{f.e.senderFrame={url:f.frame.url};},external:f=>{f.frame.url='https://sessions.test/';},
    wrongRoute:f=>{f.frame.url='dexerion://settings';},noAccount:f=>{f.st.accountId='missing';},
    invalidPath:f=>{f.frame.url='dexerion://sessions/unrelated';}})) {
    const f=fixture(t);change(f);
    assert.throws(()=>f.invoke('sessions-save','Bad'),/denied/,key);
    assert.equal(fs.existsSync(f.accountDir('a')),false);
  }
});

test('Recently Closed distinguishes a reopened tab from a failed entry save',t=>{
  const f=fixture(t);
  f.frame.url='dexerion://recently-closed';
  const id='00000000-0000-4000-8000-000000000001', url='https://fixture.invalid/recent';
  const account=f.accData('a'), other=f.accData('b');
  const row={id,url,title:'Fictional tab',closedAt:null};
  account.closedTabs=[row];
  other.closedTabs=[{...row,title:'Other account'}];
  f.failOpen(true);
  assert.deepEqual(f.invoke('recently-closed-restore',id),{ok:false,reason:'open-failed'});
  assert.deepEqual(account.closedTabs,[row]);
  f.failOpen(false);f.failClosed(true);
  assert.deepEqual(f.invoke('recently-closed-restore',id),{ok:false,reason:'opened-not-consumed'});
  assert.deepEqual(f.opened.at(-1),[9,url,false]);
  assert.deepEqual(account.closedTabs,[row]);
  const opened=f.opened.length;
  assert.deepEqual(f.invoke('recently-closed-remove',id),{ok:false,reason:'write-failed'});
  assert.equal(f.opened.length,opened);
  f.failClosed(false);
  assert.deepEqual(f.invoke('recently-closed-remove',id),{ok:true});
  assert.deepEqual(account.closedTabs,[]);
  assert.equal(f.opened.length,opened);
  assert.deepEqual(f.invoke('recently-closed-restore',id),{ok:false,reason:'stale'});
  assert.equal(f.opened.length,opened);
  assert.deepEqual(other.closedTabs,[{...row,title:'Other account'}]);
});


test('Saved Sessions rename uses the detail name and checks the draft at the existing write',async t=>{
  const {JSDOM}=require('jsdom'), f=fixture(t);
  const {id}=f.invoke('sessions-save','First name');
  const html=fs.readFileSync(path.join(__dirname,'../../code/src/renderer/pages/sessions.html'),'utf8');
  const {window:w}=new JSDOM(html,{runScripts:'outside-only'});
  t.after(()=>w.close());
  const q=selector=>w.document.querySelector(selector);
  const button=text=>[...w.document.querySelectorAll('button')].find(b=>b.textContent===text&&!b.closest('[hidden]'));
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const live=()=>f.invoke('sessions-detail',id).session.name;
  w.dexerion={invoke:async(name,...args)=>f.invoke(name.slice(4),...args)};
  w.eval(q('script:not([src])').textContent);
  await settle();
  assert.equal(q('.session-name').textContent,'First name');
  assert.equal(f.invoke('sessions-rename',id,'Peer rename').ok,true);
  q('.session-toggle').click();
  await settle();
  button('Rename').click();
  const input=()=>q('.rename-panel input');
  const message=()=>q('#session-error-message').textContent;
  const submit=async()=>{button('Save name').click();await settle();};
  assert.equal(input().value,'Peer rename','fresh detail is authoritative even with an older shelf');
  await submit();
  assert.equal(f.snapshotWrites(),2,'an untouched name is not written');
  assert.equal(live(),'Peer rename');

  button('Rename').click();
  assert.equal(input().value,'Peer rename');
  input().value='My draft';
  assert.equal(f.invoke('sessions-rename',id,'Second peer name').ok,true);
  for(let i=0;i<2;i++){
    await submit();
    assert.equal(input().value,'My draft');
    assert.equal(w.document.activeElement,input());
    assert.match(message(),/renamed while you were editing/);
    assert.equal(live(),'Second peer name');
    assert.equal(f.snapshotWrites(),3);
  }
  assert.equal(f.invoke('sessions-rename',id,'Peer rename','Peer rename').code,'name-conflict');
  assert.equal(f.invoke('sessions-rename',id,'Second peer name','Peer rename').ok,true);
  assert.equal(f.snapshotWrites(),3,'converged values do not rewrite the record');

  q('.session-toggle').click();
  q('.session-toggle').click();
  await settle();
  button('Rename').click();
  assert.equal(input().value,'Second peer name');
  input().value='My draft';
  f.failSnapshot(true);
  await submit();
  assert.equal(input().value,'My draft');
  assert.match(message(),/could not update saved sessions/i);
  assert.equal(live(),'Second peer name');
  f.failSnapshot(false);
  await submit();
  assert.equal(live(),'My draft');
  assert.equal(f.snapshotWrites(),4);
  button('Open in new window').click();
  await settle();
  assert.equal(f.restored.length,1);
  assert.equal(f.snapshotWrites(),4);
  f.st.accountId='b';
  assert.equal(f.invoke('sessions-rename',id,'Outside','My draft').code,'not-found');
  assert.equal(f.snapshotWrites(),4);
});

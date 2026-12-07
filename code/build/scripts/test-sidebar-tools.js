'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { catalog, preferences, readPreferences, calculate, convert, textCounts } = require('../../code/src/renderer/sidebar-tools');

test('Tasks and Focus timer default to inline without overriding saved settings', () => {
  assert.deepEqual(readPreferences(null), {timer:'inline', tasks:'inline'});
  assert.deepEqual(readPreferences('{}'), {});
  assert.deepEqual(readPreferences('{"timer":"popup","notes":"inline"}'), {timer:'popup',notes:'inline'});
  assert.deepEqual(preferences(), {});
  assert.deepEqual(preferences({ timer: 'inline', tasks: 'off', dice: 'popup', notes: 'popup', text: 'wrong' }), {
    timer: 'inline', notes: 'popup',
  });
  assert.equal(new Set(catalog.map(x => x.id)).size, 10);
});
test('arithmetic refuses unsupported operations, non-finite inputs and division by zero', () => {
  assert.equal(calculate(7, 6, '*'), 42);
  assert.equal(calculate(10, 0, '/'), null);
  assert.equal(calculate(Infinity, 1, '+'), null);
  assert.equal(calculate(2, 3, '**'), null);
});
test('unit conversion handles categories, temperature and invalid units', () => {
  assert.equal(convert(1, 'Length', 'mi', 'm'), 1609.344);
  assert.equal(convert(1, 'Mass', 'kg', 'g'), 1000);
  assert.equal(convert(32, 'Temperature', '°F', '°C'), 0);
  assert.equal(convert(0, 'Temperature', '°C', 'K'), 273.15);
  assert.equal(convert(12, 'Mass', 'm', 'kg'), null);
});
test('text counts handle Unicode and Windows newlines', () => {
  assert.deepEqual(textCounts('one\r\n😊'), { words: 2, characters: 6, lines: 2 });
  assert.deepEqual(textCounts(''), { words: 0, characters: 0, lines: 0 });
});

test('Now Playing observes only open tools, only their own awake tabs, and safely mutes and switches', async () => {
  const { EventEmitter } = require('node:events');
  const { createNowPlaying } = require('../../code/src/main/now-playing');
  class Contents extends EventEmitter {
    constructor(url, audible = false) { super(); this.url = url; this.audible = audible; this.muted = false; }
    isDestroyed() { return false; }
    getURL() { return this.url; }
    getTitle() { return 'Loopback audio'; }
    isCurrentlyAudible() { return this.audible && !this.muted; }
    isAudioMuted() { return this.muted; }
    setAudioMuted(value) { this.muted = value; this.emit('audio-state-changed'); }
  }
  const define = (wc, info = {}) => ({ view: { webContents: wc }, ...info });
  const audio = new Contents('https://example.test/listen'), silent = new Contents('https://example.test/silent');
  const sleeping = new Contents('https://example.test/sleep', true), internal = new Contents('dexerion://newtab', true);
  const foreign = new Contents('https://example.test/foreign', true);
  const first = { active: 'editor', tabs: new Map([
    ['player', define(audio)], ['editor', define(silent)], ['sleep', define(sleeping, { sleeping: true })], ['internal', define(internal)],
  ]) };
  const second = { active: 'foreign', tabs: new Map([['foreign', define(foreign)]]) };
  const reports = new Map(), choices = [];
  const controls = createNowPlaying((st, items) => reports.set(st, items), (st, id) => choices.push({ st, id }));
  controls.sync(first);
  assert.equal(audio.listenerCount('audio-state-changed'), 0);
  assert.equal(controls.action(first, 'player', 'switch'), false);
  controls.setVisible(first, true);
  assert.deepEqual(reports.get(first), []);
  assert.equal(audio.listenerCount('audio-state-changed'), 1);
  assert.equal(sleeping.listenerCount('audio-state-changed'), 0);
  assert.equal(foreign.listenerCount('audio-state-changed'), 0);
  controls.setVisible(second, true);
  assert.equal(reports.get(second)[0].id, 'foreign');
  assert.equal(controls.action(first, 'foreign', 'mute'), false);

  audio.audible = true;
  audio.emit('audio-state-changed');
  await Promise.resolve();
  assert.deepEqual(reports.get(first), [{ id: 'player', title: 'Loopback audio', muted: false, active: false }]);
  assert.equal(controls.action(first, 'player', 'mute'), true);
  assert.equal(audio.muted, true);
  assert.equal(reports.get(first)[0].muted, true);
  controls.setVisible(first, false);
  assert.equal(audio.listenerCount('audio-state-changed'), 0);
  controls.setVisible(first, true);
  assert.equal(reports.get(first)[0].muted, true);
  assert.equal(controls.action(first, 'player', 'unmute'), true);
  assert.equal(controls.action(first, 'player', 'switch'), true);
  assert.deepEqual(choices, [{ st: first, id: 'player' }]);
  controls.action(first, 'player', 'mute');
  controls.forgetDocument(audio);
  first.tabs.get('player').sleeping = true;
  controls.sync(first);
  assert.deepEqual(reports.get(first), []);
  assert.equal(audio.listenerCount('audio-state-changed'), 0);
  controls.setVisible(second, false);
  assert.equal(foreign.listenerCount('audio-state-changed'), 0);
});

function controlledMediaFocus(t) {
  const fs=require('node:fs');
  const { JSDOM }=require('jsdom');
  const { mount }=require('../../code/src/renderer/sidebar-tools');
  const shell=fs.readFileSync(require.resolve('../../code/src/renderer/shell.html'),'utf8');
  const dom=new JSDOM(shell,{url:'https://fixture.test/',pretendToBeVisual:true});
  t.after(()=>dom.window.close());
  const {window:win}=dom, {document:doc}=win;
  const subscribers=new Map(), calls=[];
  win.localStorage.setItem('dexerion.sidebarTools.v1','{"nowPlaying":"popup"}');
  win.dexerion={
    on:(name,callback)=>subscribers.set(name,callback),
    invoke:async(...args)=>{calls.push(args);return true;},
  };
  mount(doc,win,{isExpanded:()=>false,setToolPopup(){}});
  const launcher=doc.querySelector('[data-tool-id="nowPlaying"]');
  launcher.click();
  const control=label=>doc.querySelector('[data-sidebar-tool="nowPlaying"] button[aria-label="'+label+'"]');
  return {
    win,doc,calls,control,launcher,
    panel:doc.querySelector('[data-sidebar-tool="nowPlaying"]'),
    close:doc.getElementById('sidebar-tool-close'),
    snapshot:items=>subscribers.get('dex:now-playing-state')(items),
  };
}
const audioRow=(id,active=false,muted=false)=>({id,title:id,active,muted});

test('Now Playing replaces only a removed focus owner with the closest enabled equivalent',async t=>{
  const {win,doc,calls,control,close,snapshot}=controlledMediaFocus(t);
  snapshot([audioRow('North'),audioRow('Centre'),audioRow('Live',true),audioRow('South')]);
  const old=control('Switch to Centre');
  old.focus();
  snapshot([audioRow('North'),audioRow('Live',true),audioRow('South')]);
  assert.equal(old.isConnected,false);
  assert.equal(control('Switch to Live').disabled,true);
  const next=control('Switch to South');
  assert.equal(doc.activeElement,next);
  for(const key of ['Enter',' ']){
    const repeated=new win.KeyboardEvent('keydown',{key,repeat:true,bubbles:true,cancelable:true});
    assert.equal(next.dispatchEvent(repeated),false);
  }
  assert.deepEqual(calls,[['dex:now-playing-watch',true]]);
  snapshot([audioRow('North'),audioRow('Live',true)]);
  const previous=control('Switch to North');
  assert.equal(doc.activeElement,previous);
  snapshot([audioRow('North',false,true),audioRow('Live',true),audioRow('Peer')]);
  assert.equal(doc.activeElement,previous,'unrelated metadata changes keep the same control');
  close.focus();
  snapshot([audioRow('Live',true),audioRow('Peer')]);
  assert.equal(doc.activeElement,close,'a newer control belongs to the user');
  assert.deepEqual(calls,[['dex:now-playing-watch',true]]);
});

test('Now Playing has a non-activating fallback and does not wake or operate another row',async t=>{
  const {win,doc,calls,control,panel,launcher,snapshot}=controlledMediaFocus(t);
  snapshot([audioRow('Old'),audioRow('Current',true)]);
  control('Switch to Old').focus();
  snapshot([audioRow('Current',true)]);
  assert.equal(doc.activeElement,panel);
  assert.equal(panel.getAttribute('aria-label'),'Now Playing');
  assert.equal(panel.tabIndex,-1);
  assert.equal(panel.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})),true);
  snapshot([]);
  assert.equal(doc.activeElement,panel);
  assert.match(panel.querySelector('[role="status"]').textContent,/No tabs are playing audio/);
  snapshot([audioRow('Fresh')]);
  assert.equal(doc.activeElement,panel,'the fallback survives a later non-empty snapshot');
  control('Mute Fresh').focus();
  snapshot([audioRow('Added',false,true)]);
  assert.equal(doc.activeElement,control('Unmute Added'));
  assert.deepEqual(calls,[['dex:now-playing-watch',true]]);
  control('Unmute Added').click();
  await Promise.resolve();
  assert.deepEqual(calls.at(-1),['dex:now-playing-action','Added','unmute']);
  doc.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal(doc.activeElement,launcher);
  assert.deepEqual(calls.at(-1),['dex:now-playing-watch',false]);
  snapshot([audioRow('Late')]);
  assert.equal(control('Mute Late'),null);
});

test('an approved Dexi Quick notes append cannot overwrite a dirty editor or be erased by its stale Save', async t => {
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
  const { JSDOM }=require('jsdom');
  const { mount }=require('../../code/src/renderer/sidebar-tools');
  const { createTurn }=require('../../code/src/main/dexi-conversation-turn');
  const nodeModule=require('node:module'),load=nodeModule._load;
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dex-notes-editor-conflict-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let profile;
  try {
    nodeModule._load=function(id,...args){return id==='electron'?{app:{getPath:()=>dir},safeStorage:{}}:load.call(this,id,...args);};
    profile=new (require('../../code/src/main/profile').ProfileStore)();
  } finally {nodeModule._load=load;}
  const main=fs.readFileSync(require.resolve('../../code/src/main/browser'),'utf8');
  const start=main.indexOf("  ipcMain.handle('dex:quick-notes'");
  const end=main.indexOf("  ipcMain.handle('dex:sidebar-settings'",start);
  assert.ok(start>=0 && end>start);
  const account={accountId:'fixture'}, subscribers=new Map();
  const noteUpdated=id=>{assert.equal(id,account.accountId);subscribers.get('dex:quick-notes-changed')?.();};
  let handle;
  vm.runInNewContext(main.slice(start,end),{
    ipcMain:{handle:(_channel,fn)=>{handle=fn;}},nowPlayingSender:()=>account,isTabReadShell:()=>true,
    getAccountMeta:()=>({id:account.accountId}),profile,noteUpdated,
  });
  const saved='Existing saved fixture',draft='Unsaved manual edit',append='Add reeds to the kit';
  profile.writeQuickNotes(account.accountId,saved);
  const shell=fs.readFileSync(path.join(__dirname,'../../code/src/renderer/shell.html'),'utf8');
  const dom=new JSDOM(shell,{url:'https://fixture.invalid/',pretendToBeVisual:true});
  t.after(()=>dom.window.close());
  const win=dom.window,doc=win.document;
  win.localStorage.setItem('dexerion.sidebarTools.v1','{"notes":"popup"}');
  win.dexerion={on:(key,fn)=>subscribers.set(key,fn),invoke:async(key,...args)=>{
    assert.equal(key,'dex:quick-notes');
    return handle({},...args);
  }};
  mount(doc,win,{isExpanded:()=>false,setToolPopup(){}});
  doc.querySelector('#sidebar-tool-icons [data-tool-id="notes"]').click();
  const note=doc.querySelector('textarea[aria-label="Local notes"]');
  const feedback=doc.querySelector('output[aria-label="Notes status"]');
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  await settle();
  assert.equal(note.value,saved);
  assert.equal(note.disabled,false);
  note.value=draft;note.focus();
  assert.equal(doc.activeElement,note);
  const typed={role:'user',id:'note-request',createdAt:Date.now(),text:'Jot down '+append+' in my notes.'};
  let approvals=0;
  const turn=createTurn({owner:{},account:account.accountId,chat:'fixture',messageId:typed.id,live:()=>true,
    turns:()=>[typed],allowed:true,emit(){},confirm:async(name,p)=>{
      assert.equal(name,'manage_quick_notes');assert.equal(p.detail,append);
      assert.equal(profile.readQuickNotes(account.accountId),saved);
      approvals++;return true;
    },utilityDeps:{notes:{append:text=>{
      const current=profile.readQuickNotes(account.accountId);
      profile.writeQuickNotes(account.accountId,current+'\n'+text);
      noteUpdated(account.accountId);
    }}}});
  assert.equal((await turn.localTool({toolCalls:[{name:'manage_quick_notes',input:{action:'append',text:append}}]})).text,
    'Added to Quick notes.');
  await settle();
  const file=path.join(profile.accountDir(account.accountId),'quick-notes.json');
  const appendedBytes=fs.readFileSync(file,'utf8');
  assert.equal(JSON.parse(appendedBytes).text,saved+'\n'+append);
  assert.equal(approvals,1);
  assert.equal(note.value,draft);
  assert.equal(doc.activeElement,note);
  assert.match(feedback.textContent,/changed elsewhere/);
  assert.equal(feedback.tagName,'OUTPUT');
  Array.from(doc.querySelectorAll('[data-sidebar-tool="notes"] button')).find(b=>b.textContent==='Save note').click();
  await settle();
  assert.match(feedback.textContent,/Your edits are still here/);
  assert.equal(note.value,draft);
  assert.equal(fs.readFileSync(file,'utf8'),appendedBytes);
});

async function controlledQuickNotes(t, {privateWindow=false,failFirstRead=false}={}) {
  const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
  const { JSDOM }=require('jsdom');
  const { mount }=require('../../code/src/renderer/sidebar-tools');
  const { createTurn }=require('../../code/src/main/dexi-conversation-turn');
  const shell=fs.readFileSync(path.join(__dirname,'../../code/src/renderer/shell.html'),'utf8');
  const dom=new JSDOM(shell,{url:'https://fixture.test/',pretendToBeVisual:true});
  t.after(()=>dom.window.close());
  const {window:win}=dom, {document:doc}=win;
  const ordinary='Existing note', privateText='Private note', other='A different profile';
  const accountId='fixture', disk=new Map([[accountId,ordinary],['different',other]]);
  const saves=[],reads=[],writes=[],subscribers=new Map(),seen=[];
  let holdReads=false,handle,readCount=0;
  const own={accountId,private:privateWindow,privateQuickNotes:privateText,win:{
    isDestroyed:()=>false,webContents:{send:(name)=>{seen.push(name);subscribers.get(name)?.();}},
  }};
  const windows=new Map([['own',own]]);
  const source=fs.readFileSync(require.resolve('../../code/src/main/browser'),'utf8');
  const start=source.indexOf('  function noteUpdated(accountId)');
  const end=source.indexOf("  ipcMain.handle('dex:sidebar-settings'",start);
  assert.ok(start>=0&&end>start);
  const profile={
    requireAccountRegistry(){},
    readQuickNotes(id){return disk.get(id)||'';},
    writeQuickNotes(id,text){writes.push({id,text});disk.set(id,text);},
  };
  const main=vm.createContext({
    ipcMain:{handle(name,fn){assert.equal(name,'dex:quick-notes');handle=fn;}},
    nowPlayingSender:event=>event.window,
    isTabReadShell:event=>event.chrome===true,
    getAccountMeta:id=>disk.has(id)?{id}:null,profile,windows,
  });
  vm.runInContext(source.slice(start,end),main);
  const noteUpdated=vm.runInContext('noteUpdated',main);
  const request=(window,...args)=>handle({chrome:true,window},...args);
  win.localStorage.setItem('dexerion.sidebarTools.v1','{"notes":"popup"}');
  win.dexerion={
    on(name,callback){subscribers.set(name,callback);},
    invoke(name,action,...args){
      assert.equal(name,'dex:quick-notes');
      if(action==='read'){
        readCount++;
        if(failFirstRead&&readCount===1)return Promise.reject(Error('Owned transient initial read error.'));
        const snapshot=request(own,action);
        if(holdReads)return new Promise((resolve,reject)=>reads.push({snapshot,deliver:()=>resolve(snapshot),reject}));
        return Promise.resolve(snapshot);
      }
      assert.equal(action,'save');
      return new Promise((resolve,reject)=>{
        let result,error;
        saves.push({text:args[0],expected:args[1],
          apply(){try{result=request(own,action,...args);}catch(failure){error=failure;}},
          ack(){if(error)reject(error);else resolve(result);},
          fail(){reject(Error('Owned storage unavailable.'));},
        });
      });
    },
  };
  mount(doc,win,{isExpanded:()=>false,setToolPopup(){}});
  doc.querySelector('#sidebar-tool-icons [data-tool-id="notes"]').click();
  const note=doc.querySelector('textarea[aria-label="Local notes"]');
  const save=[...doc.querySelectorAll('[data-sidebar-tool="notes"] button')].find(b=>b.textContent==='Save note');
  const status=doc.querySelector('output[aria-label="Notes status"]');
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  await flush();
  assert.equal(readCount,1,'initial visibility starts exactly one read');
  if(failFirstRead){
    assert.equal(note.disabled,true);
    assert.equal(status.textContent,'Could not load Quick notes.');
  }else assert.equal(note.value,privateWindow?privateText:ordinary);
  return {doc,note,save,status,saves,reads,writes,seen,flush,ordinary,privateText,own,disk,
    readCount:()=>readCount,
    open(){doc.querySelector('#sidebar-tool-icons [data-tool-id="notes"]').click();},
    close(){doc.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));},
    type(text){note.value=text;note.dispatchEvent(new win.InputEvent('input',{bubbles:true}));},
    repeat(key='Enter'){return save.dispatchEvent(new win.KeyboardEvent('keydown',{key,repeat:true,bubbles:true,cancelable:true}));},
    pauseReads(){holdReads=true;},
    peer(text,account=accountId){return request({accountId:account},'save',text,disk.get(account));},
    async dexiAppend(text) {
      const typed={role:'user',id:'controlled-note-request',createdAt:Date.now(),text:'Jot down '+text+' in my notes.'};
      let approvals=0;
      const turn=createTurn({owner:{},account:accountId,chat:'controlled-note-fixture',messageId:typed.id,
        live:()=>true,turns:()=>[typed],allowed:true,emit(){},confirm:async(name,p)=>{
          assert.equal(name,'manage_quick_notes');
          assert.equal(p.detail,text);
          approvals++;
          return true;
        },utilityDeps:{notes:{append:value=>{
          profile.writeQuickNotes(accountId,profile.readQuickNotes(accountId)+'\n'+value);
          noteUpdated(accountId);
        }}}});
      const result=await turn.localTool({toolCalls:[{name:'manage_quick_notes',input:{action:'append',text}}]});
      assert.equal(result.text,'Added to Quick notes.');
      assert.equal(approvals,1);
    },
  };
}

test('Quick notes only saves one exact baseline per held gesture and keeps the more recent draft and focus',async t=>{
  const f=await controlledQuickNotes(t);
  f.type('First local revision');f.save.focus();f.save.click();
  assert.equal(f.save.getAttribute('aria-disabled'),'true');
  assert.equal(f.doc.activeElement,f.save);
  assert.equal(f.repeat('Enter'),false);
  assert.equal(f.repeat(' '),false);
  f.save.click();
  assert.equal(f.saves.length,1);
  assert.deepEqual([f.saves[0].text,f.saves[0].expected],['First local revision',f.ordinary]);
  f.note.focus();f.type('First local revision and more details');
  f.note.setSelectionRange(5,11);
  assert.equal(f.note.disabled,false);
  f.saves[0].apply();await f.flush();
  assert.equal(f.note.value,'First local revision and more details');
  assert.equal(f.status.textContent,'Saving note…');
  f.saves[0].ack();await f.flush();
  assert.equal(f.note.value,'First local revision and more details');
  assert.equal(f.doc.activeElement,f.note);
  assert.equal(f.note.selectionStart,5);
  assert.equal(f.note.selectionEnd,11);
  assert.match(f.status.textContent,/newer edits are not saved/);
  assert.equal(f.save.getAttribute('aria-disabled'),null);
  assert.equal(f.repeat('Enter'),false);
  assert.equal(f.writes.length,1);
  f.save.click();assert.equal(f.saves.length,2);
  assert.equal(f.saves[1].expected,'First local revision','the explicit edit uses only its own confirmed base');
  f.saves[1].apply();f.saves[1].ack();await f.flush();
  assert.equal(f.status.textContent,'Note saved.');
});

test('Quick notes self-notification cannot replace a deliberate return to the old baseline',async t=>{
  const f=await controlledQuickNotes(t);
  f.type('Draft submitted for storage');f.save.click();
  f.type(f.ordinary);f.note.focus();
  f.saves[0].apply();await f.flush();
  assert.equal(f.note.value,f.ordinary,'the real handler broadcasts before acknowledging');
  f.saves[0].ack();await f.flush();
  assert.equal(f.note.value,f.ordinary);
  assert.equal(f.doc.activeElement,f.note);
  assert.match(f.status.textContent,/newer edits are not saved/);
  f.save.click();
  assert.deepEqual([f.saves[1].text,f.saves[1].expected],[f.ordinary,'Draft submitted for storage']);
  f.saves[1].apply();f.saves[1].ack();await f.flush();
  assert.equal(f.disk.get('fixture'),f.ordinary);
});

test('Quick notes never lets an older local ACK mask an approved later Dexi append',async t=>{
  for(const dirty of [true,false]){
    const f=await controlledQuickNotes(t);
    f.type('Local first revision');f.save.click();
    f.saves[0].apply();
    if(dirty){
      f.note.focus();f.type('Local first revision with an unsaved tail');
    }
    await f.dexiAppend('Reeds for the instrument kit');
    assert.equal(f.disk.get('fixture'),'Local first revision\nReeds for the instrument kit');
    f.saves[0].ack();await f.flush();
    assert.equal(f.saves.length,1,'broadcast and ACK are never writes');
    if(dirty){
      assert.equal(f.note.value,'Local first revision with an unsaved tail');
      assert.equal(f.doc.activeElement,f.note);
      assert.match(f.status.textContent,/changed elsewhere/);
      f.save.click();
      assert.equal(f.saves[1].expected,'Local first revision','cannot rebase a dirty edit to the approved append');
      f.saves[1].apply();f.saves[1].ack();await f.flush();
      assert.match(f.status.textContent,/Your edits are still here/);
      assert.equal(f.disk.get('fixture'),'Local first revision\nReeds for the instrument kit');
    }else{
      assert.equal(f.note.value,'Local first revision\nReeds for the instrument kit');
      assert.match(f.status.textContent,/updated elsewhere/);
    }
  }
});

test('a failed Quick notes Save never rebases even a deliberately restored old-value draft',async t=>{
  const f=await controlledQuickNotes(t);
  f.type('Late local candidate');f.save.click();
  f.type(f.ordinary);f.note.focus();
  f.peer('Newer revision from another window');
  f.saves[0].apply();f.saves[0].ack();await f.flush();
  assert.equal(f.note.value,f.ordinary);
  assert.equal(f.doc.activeElement,f.note);
  assert.match(f.status.textContent,/Your edits are still here/);
  assert.equal(f.saves.length,1);assert.equal(f.writes.length,1);
  f.save.click();assert.equal(f.saves[1].expected,f.ordinary);
  f.saves[1].apply();f.saves[1].ack();await f.flush();
  assert.equal(f.disk.get('fixture'),'Newer revision from another window');
  assert.equal(f.note.value,f.ordinary);
  assert.equal(f.writes.length,1);
});

test('newest clean Quick notes read wins and a private editor sees no persistent profile data',async t=>{
  const f=await controlledQuickNotes(t);
  f.type('Local committed text');f.save.click();
  f.pauseReads();
  f.saves[0].apply();f.saves[0].ack();await f.flush();
  assert.equal(f.reads.length,1);
  f.peer('A newer shared note');await f.flush();
  assert.equal(f.reads.length,2);
  f.reads[1].deliver();await f.flush();
  assert.equal(f.note.value,'A newer shared note');
  f.reads[0].reject(Error('An invalid older read'));await f.flush();
  assert.equal(f.note.value,'A newer shared note');
  assert.match(f.status.textContent,/updated elsewhere/);
  f.peer('New note for another account','different');await f.flush();
  assert.equal(f.reads.length,2,'no private or foreign account notice crosses the main handler');

  const local=await controlledQuickNotes(t,{privateWindow:true});
  local.peer('Persistent shared note');await local.flush();
  assert.equal(local.seen.length,0);
  assert.equal(local.note.value,local.privateText);
  local.type('Only private');local.save.click();
  local.saves[0].apply();local.saves[0].ack();await local.flush();
  assert.equal(local.own.privateQuickNotes,'Only private');
  assert.equal(local.disk.get('fixture'),'Persistent shared note');
  assert.equal(local.status.textContent,'Note saved.');
});

test('reopening Quick Notes retries an initial read failure once, without reading a loaded draft on reopen',async t=>{
  const f=await controlledQuickNotes(t,{failFirstRead:true});
  const popup=f.doc.getElementById('sidebar-tool-popup');
  f.doc.dispatchEvent(new f.doc.defaultView.Event('visibilitychange'));
  await f.flush();
  assert.equal(f.readCount(),1,'visibility observation is not a new open');
  f.pauseReads();
  f.close();assert.equal(popup.hidden,true);
  f.open();assert.equal(popup.hidden,false);
  await f.flush();
  assert.equal(f.readCount(),2);
  assert.equal(f.status.textContent,'Loading Quick notes…');
  f.close();f.open();await f.flush();
  assert.equal(f.readCount(),2,'reopening during recovery does not issue a duplicate');
  f.reads[0].deliver();await f.flush();
  assert.equal(f.note.disabled,false);
  assert.equal(f.note.value,f.ordinary);
  assert.equal(f.status.textContent,'Stored on this browser profile.');
  assert.equal(f.doc.activeElement,f.doc.getElementById('sidebar-tool-close'));
  f.type('Still typing on this profile');f.close();f.open();await f.flush();
  assert.equal(f.readCount(),2,'loaded drafts are not refreshed merely by reopening');
  assert.equal(f.note.value,'Still typing on this profile');
  assert.equal(f.saves.length,0);
});

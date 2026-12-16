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
  assert.deepEqual(catalog.map(({id})=>id),['timer','tasks','notes','stopwatch','nowPlaying']);
  assert.deepEqual(readPreferences('{"calculator":"popup","units":"inline","clock":"popup","random":"inline","text":"popup","notes":"inline","tasks":"popup","stopwatch":"inline","nowPlaying":"popup"}'),
    {notes:'inline',tasks:'popup',stopwatch:'inline',nowPlaying:'popup'});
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
  const [{documentId,...row}]=reports.get(first);
  assert.ok(Number.isSafeInteger(documentId));
  assert.deepEqual(row,{ id: 'player', title: 'Loopback audio', muted: false, active: false });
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

function utilityFixture(t,id,placement='inline',invoke){
  const {window:win}=new (require('jsdom').JSDOM)(require('node:fs').readFileSync(
    require.resolve('../../code/src/renderer/shell.html'),'utf8'),{url:'https://fixture.test/',pretendToBeVisual:true});
  t.after(()=>win.close());
  const doc=win.document,calls=[],listeners=new Map();
  win.dexerion={on:(channel,fn)=>listeners.set(channel,fn),invoke:async(...args)=>{calls.push(args);return invoke?.(...args);}};
  win.localStorage.setItem('dexerion.sidebarTools.v1',JSON.stringify({[id]:placement}));
  const tools=require('../../code/src/renderer/sidebar-tools').mount(doc,win,{isExpanded:()=>true,setToolPopup(){}});
  const open=()=>doc.querySelector('[data-tool-id="'+id+'"]').click(); open();
  const panel=doc.querySelector('[data-sidebar-tool="'+id+'"]');
  return {doc,calls,tools,open,panel,emit:(channel,row)=>listeners.get(channel)(row),field:label=>panel.querySelector('[aria-label="'+label+'"]'),
    event:(el,name='input')=>el.dispatchEvent(new win.Event(name,{bubbles:true}))};
}

test('Quick notes retries only an unavailable first read and returns focus to the panel',async t=>{
  const reads=[];
  const f=utilityFixture(t,'notes','popup',()=>new Promise((resolve,reject)=>reads.push({resolve,reject})));
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  const note=f.field('Local notes'),status=f.field('Notes status'),save=f.panel.querySelector('button');
  const retry=()=>[...f.panel.querySelectorAll('button')].find(b=>b.textContent==='Retry');
  await flush();
  assert.equal(retry(),undefined);
  reads[0].reject(Error('private detail'));await flush();
  const button=retry();
  assert.ok(button);
  assert.equal(button.type,'button');
  assert.equal(note.disabled,true);
  assert.equal(status.textContent,'Could not load Quick notes.');
  button.focus();button.click();button.click();save.click();await flush();
  assert.equal(button.getAttribute('aria-disabled'),'true');
  assert.equal(status.textContent,'Loading Quick notes…');
  assert.equal(reads.length,2);
  reads[1].reject(Error('private detail'));await flush();
  assert.equal(status.textContent,'Could not load Quick notes.');
  assert.equal(note.disabled,true);
  assert.equal(f.doc.activeElement,button);
  assert.equal(button.hasAttribute('aria-disabled'),false);
  for(const key of ['Enter',' ']){
    assert.equal(button.dispatchEvent(new f.doc.defaultView.KeyboardEvent('keydown',
      {key,repeat:true,cancelable:true})),false);
  }
  button.click();await flush();
  reads[2].resolve('');await flush();
  assert.equal(note.disabled,false);
  assert.equal(note.value,'');
  assert.equal(retry(),undefined);
  assert.equal(f.doc.activeElement,f.panel);
  button.click();await flush();
  assert.deepEqual(f.calls,Array(3).fill(['dex:quick-notes','read']));
  f.emit('dex:quick-notes-changed');await flush();
  reads[3].reject(Error('private detail'));await flush();
  assert.equal(status.textContent,'Could not refresh Quick notes.');
  assert.equal(retry(),undefined);
});

test('Quick notes ignores Space started during Retry even if the read fails before release',async t=>{
  const f=await controlledQuickNotes(t,{failFirstRead:true});
  const retry=f.doc.querySelector('.sidebar-notes button:last-child');
  f.pauseReads();
  retry.focus();
  const key=(type,key,repeat=false)=>retry.dispatchEvent(new f.doc.defaultView.KeyboardEvent(type,
    {key,repeat,bubbles:true,cancelable:true}));
  // JSDOM lacks native Space activation. Model a click on release only
  // when the focused button accepted the press and still owns focus.
  function pressSpace(){
    const armed=key('keydown',' ');
    return ()=>{
      if(key('keyup',' ') && armed && f.doc.activeElement===retry)retry.click();
    };
  }
  retry.click();await f.flush();
  assert.equal(key('keydown','Tab'),true);
  assert.equal(key('keydown','Enter'),true);
  for(const k of [' ','Enter'])assert.equal(key('keydown',k,true),false);
  const release=pressSpace();
  f.reads[0].reject(Error('fixture'));await f.flush();
  assert.equal(f.doc.activeElement,retry);
  release();await f.flush();
  assert.equal(f.readCount(),2,'release after failure must not start another read');
  assert.equal(f.status.textContent,'Could not load Quick notes.');

  pressSpace()();await f.flush();
  assert.equal(f.readCount(),3,'a fresh Space can retry');
  pressSpace()();await f.flush();
  assert.equal(f.readCount(),3,'release before settlement is ignored');
  const releaseAfterSuccess=pressSpace();
  f.reads[1].deliver();await f.flush();
  releaseAfterSuccess();await f.flush();
  assert.equal(f.readCount(),3);
  assert.equal(f.doc.activeElement,f.note.closest('[data-sidebar-tool]'));
  assert.equal(f.note.value,f.ordinary);
  assert.equal(f.saves.length,0);
});

test('Quick notes can finish a retry while closed without moving launcher focus',async t=>{
  const f=await controlledQuickNotes(t,{failFirstRead:true});
  const retry=f.doc.querySelector('.sidebar-notes button:last-child');
  f.pauseReads();
  retry.focus();retry.click();f.close();await f.flush();
  const launcher=f.doc.activeElement;
  assert.equal(launcher.dataset.toolId,'notes');
  f.reads[0].deliver();await f.flush();
  assert.equal(f.doc.activeElement,launcher);
  f.open();await f.flush();
  assert.equal(f.note.value,f.ordinary);
  assert.equal(f.readCount(),2);
  assert.equal(f.saves.length,0);
});

test('Quick notes retry respects reopening, newer peer reads and focus elsewhere',async t=>{
  const f=await controlledQuickNotes(t,{failFirstRead:true});
  const retry=f.doc.querySelector('.sidebar-notes button:last-child');
  assert.equal(retry.textContent,'Retry');
  f.pauseReads();
  retry.focus();retry.click();f.close();retry.click();f.open();await f.flush();
  assert.equal(f.readCount(),2);
  f.peer('Peer revision');await f.flush();
  f.save.focus();
  f.reads[1].deliver();await f.flush();
  assert.equal(f.note.value,'Peer revision');
  assert.equal(f.note.disabled,false);
  assert.equal(retry.isConnected,false);
  assert.equal(f.doc.activeElement,f.save);
  f.type('Local draft');
  f.reads[0].deliver();await f.flush();
  assert.equal(f.note.value,'Local draft');
  assert.equal(f.status.textContent,'Unsaved changes.');
  assert.equal(f.saves.length,0);
  f.save.click();
  assert.equal(f.saves[0].expected,'Peer revision');
  retry.click();await f.flush();
  assert.equal(f.readCount(),3);
  assert.equal(f.status.textContent,'Saving note…');
});

test('Quick notes groups Save and status without changing draft or duplicate-save handling',async t=>{
  let release;
  const f=utilityFixture(t,'notes','popup',(_channel,action,value)=>{
    if(action==='read')return 'before';
    if(action==='save')return new Promise(resolve=>{release=()=>resolve(value);});
  });
  const field=f.field('Local notes'),status=f.field('Notes status'),save=f.panel.querySelector('button');
  assert.equal(status.parentElement,save.parentElement); assert.equal(save.textContent,'Save note');
  for(let i=0;i<8;i++)await Promise.resolve(); assert.equal(field.disabled,false);
  field.value='draft'; f.event(field); assert.equal(status.textContent,'Unsaved changes.');
  save.focus();save.click();save.click(); assert.equal(save.getAttribute('aria-disabled'),'true');
  assert.equal(status.textContent,'Saving note…');
  assert.deepEqual(f.calls.filter(call=>call[1]==='save'),[['dex:quick-notes','save','draft','before']]);
  release();for(let i=0;i<8;i++)await Promise.resolve(); assert.equal(status.textContent,'Note saved.');
  assert.equal(field.value,'draft'); assert.equal(f.doc.activeElement,save);
});

test('Now Playing chips update without replacing the existing keyboard controls',t=>{
  const f=controlledMediaFocus(t);
  f.snapshot([{id:'person-audio',title:'Local fixture track',muted:false,active:false}]);
  const row=f.panel.querySelector('.sidebar-media-list li');
  const mute=f.control('Mute Local fixture track');
  mute.focus();
  assert.match(row.querySelector('.sidebar-media-track').textContent,/Playing audio/);
  f.snapshot([{id:'person-audio',title:'Local fixture track',muted:true,active:true}]);
  assert.equal(f.panel.querySelector('.sidebar-media-list li'),row);
  assert.equal(row.hasAttribute('data-current'),true);
  assert.equal(row.hasAttribute('data-muted'),true);
  assert.equal(f.control('Unmute Local fixture track'),mute);
  assert.equal(f.doc.activeElement,mute);
  assert.match(row.querySelector('.sidebar-media-track').textContent,/Muted · Current tab/);
  assert.equal(f.control('Switch to Local fixture track').disabled,true);
});

function pendingStopwatch(t) {
  const requests=[];
  const f=utilityFixture(t,'stopwatch','popup',(channel,action)=>{
    const request=Promise.withResolvers();
    requests.push({action,...request});
    return request.promise;
  });
  const toggle=f.panel.querySelector('.sidebar-stopwatch-primary');
  const changed=row=>f.emit('dex:sidebar-stopwatch-changed',row);
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  return {...f,requests,toggle,changed,flush};
}

for(const order of ['status first','reply only','broadcast only','broadcast then reply']){
  test('Stopwatch keeps Running across opening status and Start: '+order,async t=>{
    const {requests,toggle,changed,flush,panel,calls}=pendingStopwatch(t);
    const ready={elapsed:0,running:false}, running={elapsed:0,running:true};
    assert.equal(requests[0].action,'status');
    if(order==='status first'){requests[0].resolve(ready);await flush();}
    toggle.click();
    assert.equal(requests[1].action,'start');
    if(order!=='reply only')changed(running);
    if(order!=='broadcast only')requests[1].resolve(running);
    await flush();
    if(order!=='status first'){requests[0].resolve(ready);await flush();}
    assert.equal(panel.querySelector('[role="status"]').textContent,'Running');
    assert.equal(toggle.textContent,'Pause');
    toggle.click();
    assert.deepEqual(calls.at(-1),['dex:sidebar-stopwatch','pause']);
  });
}

test('Stopwatch keeps elapsed time from the broadcast when Start replies late',async t=>{
  const f=pendingStopwatch(t), win=f.doc.defaultView;
  let now=0,tick;
  t.mock.method(win.performance,'now',()=>now);
  t.mock.method(win,'setInterval',fn=>{tick=fn;return 1;});
  t.mock.method(win,'clearInterval',()=>{tick=null;});
  f.toggle.click();
  f.changed({elapsed:0,running:true});
  now=2300;
  f.requests[1].resolve({elapsed:0,running:true});
  await f.flush();
  tick();
  assert.equal(f.field('Elapsed time').textContent,'00:00:02');
});

test('Stopwatch keeps the latest broadcast over a delayed action reply',async t=>{
  const f=pendingStopwatch(t);
  f.toggle.click();
  f.changed({elapsed:0,running:true});
  f.changed({elapsed:4200,running:false});
  f.requests[1].resolve({elapsed:0,running:true});
  await f.flush();
  assert.equal(f.toggle.textContent,'Start');
  assert.equal(f.field('Elapsed time').textContent,'00:00:04');
});

test('Stopwatch accepts current status after failure and ignores closed panel reads',async t=>{
  const f=pendingStopwatch(t), other=pendingStopwatch(t);
  f.toggle.click();
  f.requests[1].reject(Error('denied'));
  await f.flush();
  f.requests[0].resolve({elapsed:3100,running:false});
  await f.flush();
  assert.equal(f.field('Elapsed time').textContent,'00:00:03');
  f.event(f.doc,'visibilitychange');
  f.doc.getElementById('sidebar-tool-close').click();
  f.requests[2].resolve({elapsed:0,running:false});
  await f.flush();
  assert.equal(f.field('Elapsed time').textContent,'00:00:03');
  f.open();
  f.event(f.doc,'visibilitychange');
  f.requests[3].resolve({elapsed:0,running:false});
  await f.flush();
  assert.equal(f.field('Elapsed time').textContent,'00:00:03');
  f.requests[4].resolve({elapsed:7000,running:true});
  other.requests[0].resolve({elapsed:5000,running:false});
  await f.flush();
  assert.equal(f.toggle.textContent,'Pause');
  assert.equal(other.field('Elapsed time').textContent,'00:00:05');
});

test('Stopwatch reflects ready, running and paused state without changing the clock or focus',async t=>{
  let now=0;
  const clock=require('../../code/src/main/sidebar-stopwatch').createStopwatch(()=>now);
  const f=utilityFixture(t,'stopwatch','popup',(_channel,action)=>clock(action));
  const win=f.doc.defaultView, timers=new Map();
  let sequence=0,hidden=false;
  t.mock.method(win.performance,'now',()=>now);
  t.mock.method(win,'setInterval',(fn,ms)=>{
    assert.equal(ms,250);
    const id=++sequence; timers.set(id,fn); return id;
  });
  t.mock.method(win,'clearInterval',id=>timers.delete(id));
  Object.defineProperty(f.doc,'hidden',{get:()=>hidden,configurable:true});
  const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
  const readout=f.field('Elapsed time'), status=f.panel.querySelector('[role="status"]');
  const card=readout.closest('.sidebar-stopwatch-readout');
  const [start,reset]=f.panel.querySelectorAll('.sidebar-stopwatch-actions button');
  const check=(phase,time,label)=>{
    assert.equal(card.dataset.phase,phase.toLowerCase());
    assert.equal(status.textContent,phase);
    assert.equal(readout.textContent,time);
    assert.equal(start.textContent,label);
  };
  await flush();
  assert.equal(readout.getAttribute('aria-live'),'off');
  assert.equal(start.querySelector('svg').getAttribute('aria-hidden'),'true');
  assert.equal(reset.textContent,'Reset');
  check('Ready','00:00:00','Start'); assert.equal(timers.size,0);
  start.focus();start.click();await flush();
  check('Running','00:00:00','Pause');assert.equal(f.doc.activeElement,start);assert.equal(timers.size,1);
  now=3723500; [...timers.values()][0](); check('Running','01:02:03','Pause');
  hidden=true; f.event(f.doc,'visibilitychange'); await flush(); assert.equal(timers.size,0);
  hidden=false; f.event(f.doc,'visibilitychange'); await flush(); assert.equal(timers.size,1);
  f.doc.getElementById('sidebar-tool-close').click(); assert.equal(timers.size,0);
  now+=2000; f.open(); await flush(); check('Running','01:02:05','Pause'); assert.equal(timers.size,1);
  start.focus();start.click();await flush();check('Paused','01:02:05','Start');
  assert.equal(f.doc.activeElement,start);assert.equal(timers.size,0);
  now+=5000; f.doc.getElementById('sidebar-tool-close').click();
  assert.equal(f.tools.apply({stopwatch:'inline'}),true); f.open(); await flush();
  assert.equal(f.panel.parentElement.id,'sidebar-tool-inline'); assert.equal(f.field('Elapsed time'),readout);
  check('Paused','01:02:05','Start'); assert.equal(timers.size,0);
  reset.focus(); reset.click();await flush();check('Ready','00:00:00','Start');
  assert.equal(f.doc.activeElement,reset); assert.equal(timers.size,0);
  assert.deepEqual(f.calls.filter(([,action])=>action!=='status'),[
    ['dex:sidebar-stopwatch','start'],['dex:sidebar-stopwatch','pause'],['dex:sidebar-stopwatch','reset'],
  ]);
});

function mediaTransportFixture(t, { audio = '<audio src="/tone"></audio>', audible = true } = {}) {
  const { EventEmitter } = require('node:events');
  const { JSDOM } = require('jsdom');
  const { createNowPlaying } = require('../../code/src/main/now-playing');
  const url = 'https://audio.test/listen';
  const worlds = [];
  function createDocument(markup) {
    const {window} = new JSDOM(markup, {url, runScripts:'outside-only'});
    worlds.push(window);
    const playback = new WeakMap();
    function player(el) {
      if (!playback.has(el)) playback.set(el,{paused:false,playCount:0,pauseCount:0,refuse:false,srcObject:null});
      return playback.get(el);
    }
    const proto = window.HTMLMediaElement.prototype;
    Object.defineProperties(proto,{
      paused:{get(){return player(this).paused;}},
      currentSrc:{get(){return this.getAttribute('src') || ''}},
      readyState:{get(){return 4;}},
      srcObject:{get(){return player(this).srcObject;}},
    });
    proto.pause = function() {
      const p=player(this); p.pauseCount++; p.paused=true;
      wc.audible=false; wc.emit('audio-state-changed');
    };
    proto.play = async function() {
      const p=player(this); p.playCount++;
      if (p.refuse) throw new Error('autoplay refused');
      p.paused=false; wc.audible=true; wc.emit('audio-state-changed');
    };
    return {window, document:window.document, player};
  }
  class Contents extends EventEmitter {
    frame={};
    mainFrame=this.frame;
    audible=audible;
    destroyed=false;
    muted=false;
    scripts=0;
    isDestroyed(){return this.destroyed;}
    isLoadingMainFrame(){return false;}
    getURL(){return url;}
    getTitle(){return 'Fixture';}
    isCurrentlyAudible(){return this.audible && !this.muted;}
    isAudioMuted(){return this.muted;}
    setAudioMuted(value){this.muted=value;}
    async executeJavaScriptInIsolatedWorld(world,[script],...extra){
      assert.ok(world>999);
      assert.equal(extra.length,0,'never grants a page gesture');
      this.scripts++;
      const current=origin;
      if (this.beforeScript) await this.beforeScript(this.scripts);
      return (this.runInNewDocument ? origin : current).window.eval(script.code);
    }
  }
  const wc=new Contents(), peer=new Contents();
  let origin=createDocument(audio);
  t.after(()=>worlds.forEach(w=>w.close()));
  const st={active:'local',tabs:new Map([['local',{view:{webContents:wc}}]])};
  const another={active:'peer',tabs:new Map([['peer',{view:{webContents:peer}}]])};
  const updates=[], selections=[];
  const controller=createNowPlaying((who,items)=>updates.push({who,items}),(who,id)=>selections.push([who,id]));
  return {
    controller,wc,peer,st,another,updates,selections,
    playback(command) {
      const row=updates.findLast(u=>u.who===st)?.items.find(item=>item.id==='local');
      return controller.action(st,'local',command,row?.documentId);
    },
    get document(){return origin.document;},
    get first(){return origin.document.querySelector('audio');},
    info(el=origin.document.querySelector('audio')){return origin.player(el);},
    reload(markup=audio){
      controller.forgetDocument(wc);
      wc.mainFrame={}; origin=createDocument(markup);
    },
  };
}

test('Now Playing pauses the chosen tab, retains its row through the event, and resumes only its paused players',async t=>{
  const f=mediaTransportFixture(t,{audio:'<audio src="/tone"></audio><audio muted src="/quiet"></audio><video src="/already-paused"></video>'});
  const ctl=f.controller;
  const quiet=f.document.querySelector('audio[muted]'), waiting=f.document.querySelector('video');
  quiet.muted=true;
  f.info(waiting).paused=true;
  assert.equal(f.playback('pause'),false);
  ctl.setVisible(f.st,true); ctl.setVisible(f.another,true);
  assert.equal(ctl.action(f.st,'peer','pause'),false);
  assert.equal(f.peer.scripts,0);
  assert.equal(ctl.apply(f.st,ctl.list(f.st)[0],'pause'),false,'Dexi action set is unchanged');
  assert.equal(await f.playback('pause'),true);
  assert.equal(f.wc.muted,false);
  assert.equal(f.info().pauseCount,1);
  assert.equal(f.info(quiet).pauseCount,0);
  assert.equal(f.info(waiting).pauseCount,0);
  assert.ok(f.updates.filter(u=>u.who===f.st).every(u=>u.items.length===1),'audibility event does not remove focused row before acknowledgment');
  assert.equal(f.updates.at(-1).items[0].paused,true);
  assert.equal(ctl.list(f.st).length,0,'paused tab does not change Dexi candidate list');
  ctl.setVisible(f.st,false);
  ctl.setVisible(f.st,true);
  assert.equal(f.updates.at(-1).items[0].paused,true);
  assert.equal(await f.playback('resume'),true);
  assert.equal(f.info().playCount,1);
  assert.equal(f.info(quiet).playCount,0);
  assert.equal(f.info(waiting).playCount,0);
  assert.equal(f.info().paused,false);
  assert.equal(f.updates.at(-1).items[0].paused,undefined);
});

test('Now Playing never resumes a new document or newer source and unsupported players stay unpaused',async t=>{
  const f=mediaTransportFixture(t);
  const ctl=f.controller;
  ctl.setVisible(f.st,true);
  assert.equal(await f.playback('pause'),true);
  f.first.setAttribute('src','/replacement');
  assert.equal(await f.playback('resume'),false);
  assert.equal(f.info().playCount,0);
  f.wc.audible=true;
  ctl.refresh(f.st);
  const onSecondPhase = f.wc.scripts+2;
  f.wc.runInNewDocument=true;
  f.wc.beforeScript=phase=>{if(phase===onSecondPhase)f.reload();};
  assert.equal(await f.playback('pause'),false);
  assert.equal(f.info().pauseCount,0,'an identical-URL new document lacks the prepare nonce');
  assert.equal(await f.playback('resume'),false);
  f.wc.beforeScript=null;
  f.reload('<div>Web Audio without an HTML player</div>');
  ctl.refresh(f.st);
  assert.equal(await f.playback('pause'),false);
  assert.equal(f.updates.at(-1).items[0].paused,undefined);
});

test('Now Playing batches only one user action and keeps the exact player retryable after autoplay refusal',async t=>{
  const f=mediaTransportFixture(t);
  const ctl=f.controller;
  ctl.setVisible(f.st,true);
  const first=f.playback('pause');
  assert.equal(await f.playback('pause'),false);
  assert.equal(await first,true);
  f.info().refuse=true;
  assert.equal(await f.playback('resume'),false);
  assert.equal(f.info().paused,true);
  assert.equal(f.updates.at(-1).items[0].paused,true);
  f.info().refuse=false;
  assert.equal(await f.playback('resume'),true);
  assert.equal(f.info().paused,false);
});

test('Now Playing keeps the same keyboard control when Pause becomes Resume',async t=>{
  const f=controlledMediaFocus(t);
  f.snapshot([{...audioRow('Track'),documentId:17},audioRow('Peer')]);
  const transport=f.control('Pause Track');
  transport.focus();
  transport.click();
  transport.click();
  assert.equal(transport.getAttribute('aria-disabled'),'true');
  assert.deepEqual(f.calls.filter(([channel])=>channel==='dex:now-playing-action'),[['dex:now-playing-action','Track','pause',17]]);
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  f.snapshot([{...audioRow('Track'),documentId:17,paused:true},audioRow('Peer')]);
  assert.equal(f.control('Resume Track'),transport);
  assert.equal(f.doc.activeElement,transport);
  assert.match(f.panel.querySelector('[data-playing-paused]').textContent,/Player paused/);
  transport.click();
  assert.deepEqual(f.calls.at(-1),['dex:now-playing-action','Track','resume',17]);
});

test('Focus timer uses a separate hourglass in both the catalog and compact launch button', t => {
  const html = require('node:fs').readFileSync(require.resolve('../../code/src/renderer/shell.html'),'utf8');
  const dom = new (require('jsdom').JSDOM)(html);
  t.after(()=>dom.window.close());
  const start = dom.window.document.getElementById('rm-start');
  const [timer, stopwatch] = ['timer','stopwatch'].map(id=>catalog.find(tool=>tool.id===id));
  assert.match(timer.iconPath,/^M5 3h14M5 21h14/,'hourglass has visibly distinct flat caps');
  assert.notEqual(timer.iconPath,stopwatch.iconPath);
  assert.equal(start.getAttribute('aria-label'),'Start focus timer');
  assert.equal(start.querySelector('svg path').getAttribute('d'),timer.iconPath);
  assert.equal(start.querySelector('svg').getAttribute('aria-hidden'),'true');
});

for (const command of ['pause','resume']) {
  test('Now Playing rejects stale '+command+' on identical reload and accepts the refreshed row',async t=>{
    const f=mediaTransportFixture(t), ui=controlledMediaFocus(t);
    const {controller:ctl,st,wc}=f;
    let result;
    ui.win.dexerion.invoke=async(channel,...args)=>{
      assert.equal(channel,'dex:now-playing-action');
      return result=Promise.resolve(ctl.action(st,...args));
    };
    const click=async label=>{
      result=null;
      ui.control(label+' Fixture').click();
      assert.ok(result);
      const ok=await result;
      await new Promise(resolve=>setImmediate(resolve));
      return ok;
    };
    ctl.setVisible(st,true);
    const latest=()=>f.updates.at(-1).items;
    if(command==='resume') assert.equal(await ctl.action(st,'local','pause',latest()[0].documentId),true);
    ui.snapshot(structuredClone(latest()));
    const label=command==='pause'?'Pause':'Resume';
    const original=ui.control(label+' Fixture');
    // Keep the old snapshot on screen while main observes a same-title, same-URL reload.
    f.reload();
    wc.audible=true;
    ctl.sync(st);
    const loading=latest()[0].documentId;
    wc.emit('did-navigate');
    await Promise.resolve();
    if(command==='resume') assert.equal(await ctl.action(st,'local','pause',latest()[0].documentId),true);
    const count=wc.scripts;
    assert.equal(await click(label),false);
    assert.equal(wc.scripts,count);
    assert.equal(ui.panel.querySelector('.sidebar-media-feedback').hidden,false);
    assert.equal(ctl.action(st,'local',command,loading),false);
    assert.equal(ctl.action(st,'local',command),false);
    ui.snapshot(structuredClone(latest()));
    assert.equal(ui.control(label+' Fixture'),original);
    assert.equal(await click(label),true);
    assert.equal(f.info().paused,command==='pause');
    assert.equal(ui.panel.querySelector('.sidebar-media-feedback').hidden,true);
  });
}

test('Now Playing keeps the displayed owner across focus, workspace and history changes only',async t=>{
  const f=mediaTransportFixture(t), other=mediaTransportFixture(t);
  const {controller:ctl,st,wc}=f;
  st.tabs.set('other',other.st.tabs.get('local'));
  ctl.setVisible(st,true);
  const displayed=f.updates.at(-1).items[0].documentId;
  st.active='other';
  st.tabs.get('local').workspaceId='two';
  f.document.defaultView.location.hash='track';
  wc.getURL=()=>f.document.URL;
  wc.emit('did-navigate-in-page',{},wc.getURL(),true);
  ctl.sync(st);
  assert.equal(await ctl.action(st,'local','pause',displayed),true);
  assert.equal(await ctl.action(st,'local','resume',displayed),true);
  assert.equal(other.wc.scripts,0);
  st.tabs.delete('other');
  st.tabs.set('local',other.st.tabs.get('local'));
  ctl.sync(st);
  assert.equal(await ctl.action(st,'local','pause',displayed),false);
  assert.equal(other.wc.scripts,0);
});

function routedPlayer(t, options) {
  const f=mediaTransportFixture(t,options), peer=mediaTransportFixture(t);
  const {controller:ctl,st,wc}=f;
  st.tabs.set('other',peer.st.tabs.get('local'));
  st.active='other';
  wc.getURL=()=>f.document.URL;
  ctl.setVisible(st,true);
  f.row=()=>f.updates.at(-1).items.find(item=>item.id==='local');
  f.route=(method='pushState')=>{
    const win=f.document.defaultView;
    if(method==='hash') win.location.hash='track';
    else win.history[method]({},'', '/album?track=2');
    wc.emit('did-navigate-in-page',{},wc.getURL(),true);
    ctl.sync(st);
  };
  t.after(()=>{
    assert.equal(peer.wc.scripts,0);
    assert.equal(st.active,'other');
    assert.deepEqual(f.selections,[]);
  });
  return f;
}

for(const method of ['hash','pushState','replaceState']) {
  test('Now Playing retains Resume across '+method+' and reopening',async t=>{
    const f=routedPlayer(t), id=f.row().documentId;
    assert.equal(await f.playback('pause'),true);
    f.route(method);
    assert.equal(f.row()?.paused,true);
    f.controller.setVisible(f.st,false);
    f.controller.setVisible(f.st,true);
    assert.equal(f.row().documentId,id);
    assert.equal(await f.playback('resume'),true);
    assert.equal(f.info().playCount,1);
  });
}

// Deliver navigation before the isolated script or after it runs but before
// its reply reaches main. Keep the mock's original world selection semantics.
function interceptMedia(f, step, when, callback) {
  const wc=f.wc, target=wc.scripts+step;
  if(when==='before') {
    wc.beforeScript=n=>{ if(n===target) callback(); };
  } else {
    const invoke=wc.executeJavaScriptInIsolatedWorld.bind(wc);
    wc.executeJavaScriptInIsolatedWorld=async(...args)=>{
      const result=await invoke(...args);
      if(wc.scripts===target) callback();
      return result;
    };
  }
}

for(const command of ['pause','resume']) {
  for(const [step,when] of [[1,'after'],[2,'before'],[2,'after']]) {
    test('Now Playing route '+when+' script '+step+' of '+command,async t=>{
      const f=routedPlayer(t), id=f.row().documentId;
      if(command==='resume') assert.equal(await f.playback('pause'),true);
      interceptMedia(f,step,when,()=>f.route());
      assert.equal(await f.playback(command),true);
      assert.equal(f.row().documentId,id);
      if(command==='pause') {
        assert.ok(f.row().paused);
        assert.equal(await f.playback('resume'),true);
      }
      assert.equal(f.info().pauseCount,1);
      assert.equal(f.info().playCount,1);
      assert.equal(f.row().paused,undefined);
    });
  }

  for(const kind of ['node','src','srcObject']) {
    test('Now Playing never transfers '+command+' to a changed '+kind+' on a route',async t=>{
      const f=routedPlayer(t), original=f.first;
      if(command==='resume') assert.equal(await f.playback('pause'),true);
      interceptMedia(f,2,'before',()=>{
        f.route();
        if(kind==='node') original.replaceWith(original.cloneNode());
        if(kind==='src') original.setAttribute('src','/next');
        if(kind==='srcObject') f.info().srcObject={};
        f.info().paused=command==='resume';
      });
      assert.equal(await f.playback(command),false);
      for(const el of [original,f.first]) {
        assert.equal(f.info(el).playCount,0);
        assert.equal(f.info(el).pauseCount,command==='resume' && el===original ? 1 : 0);
      }
    });
  }

  for(const [step,when] of [[1,'before'],[1,'after'],[2,'before'],[2,'after']]) {
    test('Now Playing drops '+command+' on reload '+when+' script '+step,async t=>{
      const f=routedPlayer(t), id=f.row().documentId;
      if(command==='resume') assert.equal(await f.playback('pause'),true);
      f.wc.runInNewDocument=true;
      interceptMedia(f,step,when,()=>{
        f.reload();
        f.wc.audible=true;
        f.controller.sync(f.st);
        f.wc.emit('did-navigate');
      });
      assert.equal(await f.playback(command),false);
      assert.notEqual(f.row().documentId,id);
      assert.equal(f.row().paused,undefined);
      assert.equal(f.info().pauseCount,0);
      assert.equal(f.info().playCount,0);
      assert.equal(f.controller.action(f.st,'local',command,id),false);
    });
  }
}

test('Now Playing rejects a route mismatch before Pause can capture its players',async t=>{
  const f=routedPlayer(t);
  interceptMedia(f,1,'before',()=>f.route());
  assert.equal(await f.playback('pause'),false);
  assert.equal(f.info().pauseCount,0);
  assert.equal(await f.playback('pause'),true);
});

test('Now Playing retries only the refused route player after mixed results',async t=>{
  const f=routedPlayer(t,{audio:'<audio src="/a"></audio><video src="/b"></video>'});
  const b=f.document.querySelector('video');
  assert.equal(await f.playback('pause'),true);
  f.info(b).refuse=true;
  f.route();
  assert.equal(await f.playback('resume'),false);
  assert.equal(f.row().paused,true);
  f.info(b).refuse=false;
  f.route('hash');
  assert.equal(await f.playback('resume'),true);
  assert.equal(f.info().playCount,1);
  assert.equal(f.info(b).playCount,2);
});

test('Now Playing drops saved route state on navigation while hidden',async t=>{
  const f=routedPlayer(t), id=f.row().documentId;
  assert.equal(await f.playback('pause'),true);
  f.controller.setVisible(f.st,false);
  f.reload();
  f.route();
  f.wc.audible=true;
  f.controller.setVisible(f.st,true);
  assert.notEqual(f.row().documentId,id);
  assert.equal(f.row().paused,undefined);
  assert.equal(f.controller.action(f.st,'local','resume',id),false);
  assert.equal(f.info().playCount,0);
});

test('Now Playing delayed old Pause reply cannot consume a new pending Pause',async t=>{
  const f=routedPlayer(t), wc=f.wc;
  const invoke=wc.executeJavaScriptInIsolatedWorld.bind(wc);
  let release, ready;
  const gate=new Promise(resolve=>release=resolve), started=new Promise(resolve=>ready=resolve);
  wc.executeJavaScriptInIsolatedWorld=async(...args)=>{
    const result=await invoke(...args);
    if(wc.scripts===2){ ready(); await gate; }
    return result;
  };
  const old=f.playback('pause');
  await started;
  f.reload();
  wc.audible=true;
  wc.emit('did-navigate');
  await Promise.resolve();
  const fresh=f.playback('pause');
  release();
  assert.equal(await old,false);
  assert.equal(await fresh,true);
  assert.equal(await f.playback('resume'),true);
  assert.equal(f.info().playCount,1);
});

test('Now Playing retains a pause when the route notification trails the reply',async t=>{
  const f=routedPlayer(t), original=f.wc.getURL();
  f.wc.getURL=()=>original;
  interceptMedia(f,2,'after',()=>f.document.defaultView.history.replaceState({},'','/late'));
  assert.equal(await f.playback('pause'),true);
  f.wc.getURL=()=>f.document.URL;
  f.wc.emit('did-navigate-in-page',{},f.wc.getURL(),true);
  f.controller.sync(f.st);
  assert.ok(f.row()?.paused);
  assert.equal(await f.playback('resume'),true);
});

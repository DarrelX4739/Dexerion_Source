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

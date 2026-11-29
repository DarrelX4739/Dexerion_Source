'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const workspaceTabs = require('../../code/src/main/workspaces');
const pinnedTabs = require('../../code/src/main/pinned-tabs');

// Keep the real window lifecycle, session snapshot, and persistence functions.
// Stub Electron's two relevant events so the close-vs-render race is repeatable
// without relying on machine load or replacing production app timing.
const file = path.join(__dirname, '../../code/src/main/browser.js');
const source = fs.readFileSync(file, 'utf8');
function between(first, last) {
  const i = source.indexOf(first);
  const j = source.indexOf(last, i + first.length);
  assert(i >= 0 && j > i, 'Expected actual browser lifecycle functions.');
  return source.slice(i, j);
}
function fixture() {
  class Window extends EventEmitter {
    constructor() { super(); this.webContents = new EventEmitter(); }
    loadFile() {} // Tests deliberately control shell-ready.
    isFullScreen() { return false; }
    close() { this.emit('close'); this.emit('closed'); }
  }
  const windows = new Map();
  const S = {settings:{},tabs:{windows:[]}};
  const persisted = [];
  let tabNo = 0;
  const context = vm.createContext({
    BrowserWindow:Window, windows, winSeq:0, S, BRAND:{name:'Dexerion'}, path, process, __dirname,
    customWindowFrame:false, workspaceTabs, pinnedTabs, isOnboardingUrl:()=>false,
    APP_ICON:null, sesFor(){}, getAccountMeta:()=>({}), pushState(){}, flushAccounts(){},
    GROUP_COLORS:['blue'], sweepGroups(){}, clearTimeout(){}, setTimeout(){return 1;},
    snipState:new Map(),reportOverlayState:new Map(),siteOverlayState:new Map(),siteActiveHostByWin:new Map(),
    agentInstance:null,searchInstance:null,clearNet(){},clearSkillAsks(){},
    clearCredentialChoice(){},nowPlaying:{setVisible(){}},closeOptionsMenu(){},
    closeSuggest(){},disposeSuggestView(){},readerPages:new Map(),
    profile:{save(){persisted.push(JSON.parse(JSON.stringify(S.tabs.windows)));}},
    newTab(winId,url,_quiet,{workspaceId}){
      const st=windows.get(winId);const id=++tabNo;st.order.push(id);st.tabs.set(id,{id,url,title:'Loaded',workspaceId});return id;
    },
    ensureWorkspaceTab(st,id){st.active=id;},
  });
  vm.runInContext(between('  function newWindow(', '  function windowCount()')+
    between('  const CLOSE_GRACE_MS', '  // Hang fix: persistAll()'), context);
  return {open:saved=>windows.get(context.newWindow(null,'personal',saved)),persisted, persist:context.persistAll};
}
const workId = 'c92b0d65-8736-4cd7-9384-6f793d13c56e';
const saved = {tabs:[{url:'https://one.example/',title:'One',groupId:'g1',workspaceId:'main'},{url:'https://two.example/',title:'Two',groupId:null,workspaceId:workId}],
  groups:[{id:'g1',name:'Work',color:'blue'}],activeIndex:1,activeWorkspace:workId,
  workspaces:[{id:'main',name:'Main',activeIndex:0},{id:workId,name:'Work',activeIndex:1}]};

test('closing a restored native window before shell-ready preserves the old session', () => {
  const f=fixture(), st=f.open(saved);
  assert.equal(st.order.length, 0);
  st.win.close();
  assert.deepEqual(f.persisted.at(-1), [{accountId:'personal',...saved}]);
});
test('after shell-ready, real tab state takes over and a closed tab does not reappear', () => {
  const f=fixture(), st=f.open(saved);
  st.win.webContents.emit('did-finish-load');
  assert.equal(st.order.length, 2);
  assert.equal(st.active, st.order[1]);
  st.tabs.delete(st.order.shift());
  f.persist();
  assert.deepEqual(f.persisted.at(-1)[0].tabs, [{url:'https://two.example/',title:'Loaded',groupId:null,workspaceId:workId}]);
  assert.equal(f.persisted.at(-1)[0].activeIndex,0);
  assert.equal(f.persisted.at(-1)[0].activeWorkspace,workId);
});

function restore(windows, settings = {}) {
  const opened = [], registered = new Set(['default', 'work']);
  const S = { tabs: { windows }, settings, defaultAccountId: 'work' };
  const scope = vm.createContext({ S, getAccountMeta:id => registered.has(id),
    newWindow:(_urls, aid, saved, opts) => opened.push([aid, saved?.tabs, Boolean(opts.onReady)]),
  });
  vm.runInContext(between('  function restoreSessionOrNewTab(', '  function openOnboarding('), scope);
  scope.restoreSessionOrNewTab();
  return opened.map(entry => JSON.parse(JSON.stringify(entry)));
}
test('stale or deleted account rows never restore as the currently selected default account', () => {
  const url = 'https://one.example/', tabs = [{url}];
  const deleted = { accountId: 'deleted', tabs: [{url:'https://removed.example/'}] };
  assert.deepEqual(restore([...Array(11).fill(deleted), { accountId:'work', tabs }, { tabs }]),
    [['work',tabs,true], ['default',tabs,false]]);
  assert.deepEqual(restore([deleted]), [['work',null,true]]);
});

test('automatic restore defaults on, while explicit off starts only the selected default profile', () => {
  const tabs = [{url:'https://fixture.invalid/previous'}];
  const windows = [{ accountId:'default', tabs }];
  assert.deepEqual(restore(windows), [['default',tabs,true]]);
  assert.deepEqual(restore(windows, {restoreSession:true}), [['default',tabs,true]]);
  assert.deepEqual(restore(windows, {restoreSession:false}), [['work',null,true]]);
});

test('large restored windows pass every saved tab to lazy materialization', () => {
  const tabs = Array.from({length: 96}, (_, i) => ({url: 'https://fixture.invalid/' + i}));
  const [window] = restore([{accountId: 'work', tabs, activeIndex: 95}]);
  assert.deepEqual(window, ['work', tabs, true]);
});

test('deleting an account removes its on-disk session and pending close-grace rows without touching other profiles', async () => {
  const directory = require('node:os').tmpdir();
  const data = { defaultAccountId:'retired', tabs:{windows:[
    {accountId:'retired',tabs:[{url:'https://removed.example/'}]},
    {accountId:'default',tabs:[{url:'https://kept.example/'}]},
  ]}};
  const accounts = [{id:'retired'},{id:'default'}], pendingRows = new Map([[2,data.tabs.windows[1]]]);
  const windows = new Map([[1,{accountId:'retired',win:{close(){pendingRows.set(1,data.tabs.windows[0]);}}}]]);
  let remove, saved;
  const context = vm.createContext({ ipcMain:{handle(_event,cb){remove=cb;}}, needChrome(){}, listAccounts:()=>accounts,
    windows, pendingRows, S:data, readerPages:new Map(), accountCache:new Map(), accountPopupBlocks:new Map(),
    accountKeywords:new Map(), accountReaderAppearance:new Map(), accountDownloadRules:new Map(), accountSessions:new Map(),
    fs:{rmSync(){},unlinkSync(){}}, path, profile:{dir:directory, accountDir:()=>directory, requireAccountRegistry(){},
      saveSoon(){saved=JSON.parse(JSON.stringify(data));}}, sesFor:()=>({clearStorageData:async()=>{}}), broadcastState(){},
  });
  vm.runInContext(between("  ipcMain.handle('dex:account-delete'", '  // ---------- password manager IPC'), context);
  assert.equal(await remove({},'retired'), true);
  assert.deepEqual(saved.tabs.windows, [{accountId:'default',tabs:[{url:'https://kept.example/'}]}]);
  assert.deepEqual([...pendingRows.keys()], [2]);
  assert.equal(saved.defaultAccountId, 'default');
  assert.deepEqual(restore(saved.tabs.windows), [['default',saved.tabs.windows[0].tabs,true]]);
});

test('simultaneous account creation cannot share a partition or write into a registry awaiting recovery', async () => {
  const accounts = [], touched = [];
  let locked = true;
  const root = vm.createContext({ Date:{now:()=>1800000000000}, crypto:require('node:crypto'), AVATAR_COLORS:['teal'],
    S:{accounts},listAccounts:()=>accounts, accountPublic:id=>accounts.find(a=>a.id===id),
    accData:id=>touched.push(['load',id]),saveAcc:id=>touched.push(['save',id]), sesFor:id=>touched.push(['partition',id]),
    profile:{requireAccountRegistry(){if(locked)throw Error('registry requires recovery');},saveSoon(){touched.push(['registry']);}},
  });
  vm.runInContext(between('  async function createAccount(', "  ipcMain.handle('dex:account-list'"), root);
  await assert.rejects(root.createAccount('Work'), /recovery/);
  assert.deepEqual(touched,[]);
  assert.equal(accounts.length,0);
  locked = false;
  const [one,two] = await Promise.all([root.createAccount('Personal'), root.createAccount('Work')]);
  assert.notEqual(one.id,two.id);
  assert.deepEqual(touched.filter(x=>x[0]==='partition').map(x=>x[1]), [one.id,two.id]);
});

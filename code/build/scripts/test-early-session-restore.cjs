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
function fixture({savedWindows=[],settings={},registryNeedsRecovery=false} = {}) {
  let focused = null;
  class Window extends EventEmitter {
    static getFocusedWindow() { return focused; }
    constructor() {
      super();
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} });
      this.visible = true; this.minimized = false; this.actions = [];
    }
    isDestroyed() { return Boolean(this.destroyed); }
    isVisible() { return this.visible; }
    isMinimized() { return this.minimized; }
    isFocused() { return focused === this; }
    restore() { this.minimized = false; this.actions.push('restore'); }
    show() { this.visible = true; this.actions.push('show'); }
    focus() { focused = this; this.actions.push('focus'); }
    loadFile() {} // Tests deliberately control shell-ready.
    isFullScreen() { return false; }
    close() {
      const event={defaultPrevented:false,preventDefault(){this.defaultPrevented=true;}};
      this.emit("close",event);
      if (!event.defaultPrevented) { this.destroyed = true; this.emit("closed"); }
    }
  }
  const windows = new Map();
  const S = {settings,tabs:{windows:savedWindows},defaultAccountId:"personal"};
  const persisted = [], timerCallbacks = new Map();
  const registered = new Set(["default","personal","work"]);
  let timerNo = 0;
  let tabNo = 0;
  const context = vm.createContext({
    BrowserWindow:Window, windows, winSeq:0, lastAudioWin:null, S, BRAND:{name:'Dexerion'}, path, process, __dirname,
    nativeShellUrl:'file:///fixture/shell.html', localUiPages:new WeakMap(),
    customWindowFrame:false, workspaceTabs, pinnedTabs, uiZoom:require('../../code/src/main/ui-zoom'), isOnboardingUrl:()=>false,
    APP_ICON:null, sesFor(){}, getAccountMeta:id=>registered.has(id), pushState(){}, flushAccounts(){},
    GROUP_COLORS:['blue'], sweepGroups(){}, clearTimeout(id){timerCallbacks.delete(id);},
    setTimeout(fn){const id=++timerNo;timerCallbacks.set(id,fn);return id;},
    snipState:new Map(),reportOverlayState:new Map(),siteOverlayState:new Map(),siteActiveHostByWin:new Map(),
    agentInstance:null,searchInstance:null,clearNet(){},clearSkillAsks(){},
    clearCredentialChoice(){},nowPlaying:{setVisible(){}},closeOptionsMenu(){},watchOptionsMenuKeys(){},
    closeSuggest(){},disposeSuggestView(){},readerPages:new Map(),
    profile:{accountRegistryNeedsRecovery:registryNeedsRecovery,save(){persisted.push(JSON.parse(JSON.stringify(S.tabs.windows)));}},
    newTab(winId,url,background,{workspaceId} = {}){
      const st=windows.get(winId);const id=++tabNo;
      st.order.push(id);st.tabs.set(id,{id,url,title:'Loaded',workspaceId:workspaceId ?? st.activeWorkspace});
      if (!background) st.active = id;
      return id;
    },
    ensureWorkspaceTab(st,id){st.active=id;},
  });
  vm.runInContext(between('  function newWindow(', '  function windowCount()')+
    between('  function showExternalWindow(', '  // ---------- tabs')+
    between("  const CLOSE_GRACE_MS", "  // Hang fix: persistAll()")+
    between("  function restoreSessionOrNewTab(", "  function openOnboarding("), context);
  return {open:saved=>windows.get(context.newWindow(null,"personal",saved)),persisted, persist:context.persistAll,
    restore:context.restoreSessionOrNewTab, context, windows, registered, openExternal:context.openExternalUrl,
    runTimers(){for (const [id,fn] of timerCallbacks) { timerCallbacks.delete(id); fn(); }},
  };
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

test('stored windows allocate and load ordinary tabs and shared pins only on first selection', () => {
  const pin = {url:'https://fixture.invalid/pin',workspaceId:workId,pinned:true};
  const row = {...saved,accountId:'personal',tabs:[...saved.tabs,pin]};
  const {context,restore,windows} = fixture({savedWindows:[row]});
  const views = [], loads = [];
  // Replace the lifecycle fixture's tab stubs with the real creation and activation paths.
  Object.assign(context, {
    tabSeq:0, parity:require('../../code/src/main/browser-parity'),
    sleepGuard:require('../../code/src/main/sleep-guard').createSleepGuard(),
    layout(){}, detachView(){}, persistSoon(){}, clearTabCredentials(){}, nowPlaying:{sync(){},setVisible(){}},
    createTabView(_winId,id) {
      views.push(id);
      return {setVisible(){},webContents:{stopFindInPage(){},async loadURL(url){loads.push([id,url]);}}};
    },
  });
  vm.runInContext(between('  function resolveInput(', '  let privateWindows;')+
    between('  function newTab(', '  function sleepDecision(')+
    between('  function clearSplit(', '  function splitSurfaceAvailable(')+
    between('  function ensureWorkspaceTab(', '  function moveToWorkspace('), context);

  restore();
  const [st] = windows.values();
  st.win.webContents.emit('did-finish-load');
  const byUrl = new Map(Array.from(st.tabs.values(), tab => [tab.url,tab]));
  const [main,work,shared] = row.tabs.map(tab => byUrl.get(tab.url));
  assert.ok(main && work && shared?.pinned);
  assert.equal(main.pinned,false);
  assert.equal(work.pinned,false);
  function checkSelection(...selected) {
    assert.equal(st.active,selected.at(-1).id);
    assert.deepEqual(views,selected.map(tab => tab.id), 'only selected tabs should allocate a view, once each');
    assert.deepEqual(loads,selected.map(tab => [tab.id,tab.url]), 'only selected tabs should load, once each');
  }
  checkSelection(work);
  assert.equal(main.view,null);
  assert.equal(shared.view,null);

  context.selectWorkspace(st,'main');
  checkSelection(work,main);
  assert.equal(shared.view,null);
  context.focusWorkspaceTab(st,shared.id);
  assert.equal(st.activeWorkspace,'main');
  checkSelection(work,main,shared);
  context.focusWorkspaceTab(st,shared.id);
  checkSelection(work,main,shared);
});

test('external activation restores and shows the existing normal window without duplicating it', () => {
  const f=fixture(), existing=f.open(saved);
  existing.win.webContents.emit('did-finish-load');
  existing.win.minimized=true;
  existing.win.visible=false;
  f.openExternal('https://incoming.example/');
  assert.equal(f.windows.size,1);
  assert.deepEqual(existing.win.actions,['restore','show','focus']);
  assert.equal(existing.tabs.get(existing.active).url,'https://incoming.example/');
  assert.equal(existing.tabs.size,3);
});

test('launch during session restore opens incoming URLs after saved tabs, in order', () => {
  const f=fixture(), preferred=f.open(saved), second=f.open(saved);
  second.win.focus();
  const first='https://incoming.example/1', last='https://incoming.example/2';
  f.openExternal(first,preferred.id);
  f.openExternal(last,preferred.id);
  assert.equal(preferred.tabs.size,0);
  preferred.win.webContents.emit('did-finish-load');
  assert.deepEqual(Array.from(preferred.tabs.values(),tab=>tab.url), [...saved.tabs.map(tab=>tab.url),first,last]);
  assert.equal(preferred.tabs.get(preferred.active).url,last);
  assert.deepEqual(preferred.win.actions,['focus']);
  assert.equal(second.tabs.size,0);
});

test('two cold handoffs into a windowless instance open in one new normal window', () => {
  const f=fixture();
  const preview=f.open(saved);
  preview.preview=true;
  preview.win.focus();
  const first='https://incoming.example/1', last='https://incoming.example/2';
  f.openExternal(first);
  f.openExternal(last);
  const normal=[...f.windows.values()].filter(st=>!st.preview);
  assert.equal(normal.length,1);
  normal[0].win.webContents.emit('did-finish-load');
  assert.deepEqual(Array.from(normal[0].tabs.values(),tab=>tab.url),[first,last]);
  assert.equal(normal[0].tabs.get(normal[0].active).url,last);
  assert.equal(preview.tabs.size,0);
});

function largeSession() {
  return Array.from({length:14},(_,i)=>({
    accountId:i===1 ? "unknown" : i===13 ? "work" : "personal",
    tabs:[{url:"https://fixture.invalid/window-"+i,title:"Window "+i,groupId:null,workspaceId:"main",pinned:i===12}],
    groups:[],activeIndex:0,activeWorkspace:"main",workspaces:[{id:"main",name:"Main",activeIndex:0}],
    ...(i>=11 ? { futureMetadata:{ ordinal:i } } : {}),
  }));
}

test("only ten windows open and the exact remaining rows survive quit before any shell is ready and a restart",()=>{
  const rows=largeSession(), valid=rows.filter(row=>row.accountId!=="unknown");
  const f=fixture({savedWindows:rows});
  f.restore();
  assert.equal(f.windows.size,10);
  assert.ok([...f.windows.values()].every(st=>st.order.length===0));
  for (const st of [...f.windows.values()]) st.win.close();
  assert.equal(f.windows.size,0);
  assert.deepEqual(f.persisted.at(-1).map(row=>row.tabs[0].url), valid.map(row=>row.tabs[0].url));
  assert.deepEqual(f.persisted.at(-1).slice(10),valid.slice(10));
  const next=fixture({savedWindows:f.persisted.at(-1)});
  next.restore();
  assert.equal(next.windows.size,10);
  next.persist();
  assert.deepEqual(next.persisted.at(-1),f.persisted.at(-1));
});

test("closing one window deliberately makes the oldest deferred row eligible before a newly opened window",()=>{
  const f=fixture({savedWindows:largeSession()});
  f.restore();
  const first=[...f.windows.values()][0];
  first.win.close();
  f.runTimers();
  const fresh={...saved, tabs:[{url:"https://fixture.invalid/new"}]};
  f.open(fresh);
  f.persist();
  const persisted=f.persisted.at(-1);
  assert.ok(!persisted.some(row=>row.tabs[0].url==="https://fixture.invalid/window-0"));
  assert.equal(persisted[9].tabs[0].url,"https://fixture.invalid/window-11");
  assert.equal(persisted.at(-1).tabs[0].url,"https://fixture.invalid/new");
  const restart=fixture({savedWindows:persisted});
  restart.restore();
  assert.equal(restart.windows.size,10);
  assert.equal([...restart.windows.values()].at(-1).pendingRestore.tabs[0].url,persisted[9].tabs[0].url);
});

test("quit veto and account removal cannot drop retained profiles or migrate another account into Personal",()=>{
  const f=fixture({savedWindows:largeSession()});
  f.restore();
  const first=[...f.windows.values()][0];
  first.win.once("close",event=>event.preventDefault());
  first.win.close();
  assert.equal(f.windows.size,10);
  assert.ok(f.persisted.at(-1).some(row=>row.accountId==="work"));
  f.registered.delete("work");
  f.persist();
  assert.ok(!f.persisted.at(-1).some(row=>!f.registered.has(row.accountId)));
  assert.ok(!f.persisted.at(-1).some(row=>row.tabs[0].url==="https://fixture.invalid/window-13"));
  assert.equal(f.persisted.at(-1).length,12);
});

test("a damaged account registry cannot erase unrecognized saved windows during a fallback-profile save",()=>{
  const rows=largeSession(), f=fixture({savedWindows:rows,registryNeedsRecovery:true});
  f.registered.delete("work");
  f.restore();
  assert.ok([...f.windows.values()].every(st=>st.accountId!=="work"));
  f.persist();
  assert.deepEqual(f.persisted.at(-1),rows);
});

function restore(windows, settings = {}) {
  const opened = [], registered = new Set(['default', 'work']);
  const S = { tabs: { windows }, settings, defaultAccountId: 'work' };
  const scope = vm.createContext({ S, getAccountMeta:id => registered.has(id),
    newWindow:(_urls, aid, saved, opts) => opened.push([aid, saved?.tabs, Boolean(opts.onReady)]),
  });
  vm.runInContext(between('  const CLOSE_GRACE_MS', '  function restorableTabUrl(')+
    between('  function restoreSessionOrNewTab(', '  function openOnboarding('), scope);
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
  const retireKey=Symbol(), keepKey=Symbol();
  const deferredRestoreRows=new Map([[retireKey,data.tabs.windows[0]],[keepKey,data.tabs.windows[1]]]);
  const accountTimers = new Map([['retired', {timer:11}], ['default', {timer:12}]]);
  const cancelled = [], clearedZoom = [];
  const { createMediaSitePermissions } = require('../../code/src/main/media-site-permissions');
  const site = 'https://camera.fixture.test';
  const permissions = () => createMediaSitePermissions({
    read: () => [{origin:site,camera:true,microphone:false}], write: () => true,
  });
  const retiringMedia = permissions(), retainedMedia = permissions();
  const accountMediaPermissions = new Map([['retired',retiringMedia], ['default',retainedMedia]]);
  assert.equal(retiringMedia.allows(site,'media:video'),true);
  let remove, saved;
  const context = vm.createContext({ accountTimers, clearTimeout: timer => cancelled.push(timer), ipcMain:{handle(_event,cb){remove=cb;}}, needChrome(){}, listAccounts:()=>accounts,
    windows, pendingRows, deferredRestoreRows, S:data, readerPages:new Map(), accountCache:new Map(), accountPopupBlocks:new Map(),
    accountKeywords:new Map(), accountReaderAppearance:new Map(), accountDownloadRules:new Map(), accountSessions:new Map(),
    accountMediaPermissions, websiteZoom:{clearAccount:id=>clearedZoom.push(id)},
    fs:{rmSync(){},unlinkSync(){}}, path, profile:{dir:directory, accountDir:()=>directory, requireAccountRegistry(){},
      saveSoon(){saved=JSON.parse(JSON.stringify(data));}}, sesFor:()=>({clearStorageData:async()=>{}}), broadcastState(){},
  });
  vm.runInContext(between("  ipcMain.handle('dex:account-delete'", '  // ---------- password manager IPC'), context);
  assert.equal(await remove({},'retired'), true);
  assert.deepEqual(saved.tabs.windows, [{accountId:'default',tabs:[{url:'https://kept.example/'}]}]);
  assert.deepEqual([...pendingRows.keys()], [2]);
  assert.deepEqual([...deferredRestoreRows.keys()], [keepKey]);
  assert.deepEqual(cancelled, [11]);
  assert.deepEqual(clearedZoom, ['retired']);
  assert.equal(accountMediaPermissions.has('retired'),false);
  assert.equal(retiringMedia.allows(site,'media:video'),false);
  assert.equal(accountMediaPermissions.get('default'),retainedMedia);
  assert.equal(retainedMedia.allows(site,'media:video'),true);
  assert.deepEqual([...accountTimers.keys()], ['default']);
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

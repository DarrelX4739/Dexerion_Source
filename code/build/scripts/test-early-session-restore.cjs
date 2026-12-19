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
function fixture({savedWindows=[],settings={},registryNeedsRecovery=false,profileStore=null} = {}) {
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
  const S = profileStore?.data || {settings,tabs:{windows:savedWindows},defaultAccountId:"personal"};
  const persisted = [], timerCallbacks = new Map();
  const registered = new Set(["default","personal","work"]);
  let timerNo = 0;
  let tabNo = 0;
  const context = vm.createContext({
    BrowserWindow:Window, windows, winSeq:0, lastAudioWin:null, S, BRAND:{name:'Dexerion'}, path, process, __dirname,
    nativeShellUrl:'file:///fixture/shell.html', localUiPages:new WeakMap(),
    customWindowFrame:false, workspaceTabs, pinnedTabs, uiZoom:require('../../code/src/main/ui-zoom'), isOnboardingUrl:()=>false,
    APP_ICON:null, maybeOpenWelcome(){}, sesFor(){}, getAccountMeta:id=>registered.has(id), pushState(){}, flushAccounts(){},
    GROUP_COLORS:['blue'], sweepGroups(){}, clearTimeout(id){timerCallbacks.delete(id);},
    setTimeout(fn){const id=++timerNo;timerCallbacks.set(id,fn);return id;},
    snipState:new Map(),reportOverlayState:new Map(),siteOverlayState:new Map(),siteActiveHostByWin:new Map(),
    agentInstance:null,searchInstance:null,credentialPrompts:new Map(),clearSkillAsks(){},
    clearCredentialChoice(){},nowPlaying:{setVisible(){}},closeOptionsMenu(){},watchOptionsMenuKeys(){},
    closeSuggest(){},disposeSuggestView(){},readerPages:new Map(),
    profile:profileStore || {accountRegistryNeedsRecovery:registryNeedsRecovery,save(){persisted.push(JSON.parse(JSON.stringify(S.tabs.windows)));}},
    newTab(winId,url,background,{workspaceId,pinned=false} = {}){
      const st=windows.get(winId);const id=++tabNo;
      st.order.push(id);st.tabs.set(id,{id,url,title:'Loaded',pinned,workspaceId:workspaceId ?? st.activeWorkspace});
      if (!background) st.active = id;
      return id;
    },
    ensureWorkspaceTab(st,id){st.active=id;},
  });
  vm.runInContext(between('  function newWindow(', '  function windowCount()')+
    between('  function clearCredentialPrompt(', '  function clearTabIdentifier(')+
    between('  function tabNet(', '  // The page shows what')+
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
    newWindow:(_urls, aid, saved, opts) => opened.push([aid, saved?.tabs, Boolean(opts.startup || opts.onReady)]),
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
  const context = vm.createContext({ pendingStartup:null, accountTimers, clearTimeout: timer => cancelled.push(timer), ipcMain:{handle(_event,cb){remove=cb;}}, needChrome(){}, listAccounts:()=>accounts,
    windows, pendingRows, deferredRestoreRows, S:data, readerPages:new Map(), accountCache:new Map(), accountPopupBlocks:new Map(),
    accountKeywords:new Map(), accountReaderAppearance:new Map(), accountDownloadRules:new Map(), accountSessions:new Map(),
    accountMediaPermissions, websiteZoom:{clearAccount:id=>clearedZoom.push(id)},
    fs:{rmSync(){},unlinkSync(){}}, path, profile:{dir:directory, accountDir:()=>directory, requireAccountRegistry(){},
      saveSoon(){saved=JSON.parse(JSON.stringify(data));}}, sessionModule:{session:{fromPartition:()=>({clearStorageData:async()=>{}})}}, broadcastState(){},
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


for (const scenario of ['cold', 'cold-clear-rejects', 'warm', 'unknown', 'unreadable']) {
  test('account deletion avoids browsing session setup: ' + scenario, async () => {
    const owned = 'retired', other = 'work';
    const accounts = [{id:'default'}, {id:owned}, {id:other}];
    const effects = [], memory = {defaultAccountId:owned, tabs:{windows:[]}};
    const empty = () => new Map();
    const cached = new Map(), warm = scenario === 'warm';
    const storage = { async clearStorageData() {
      effects.push(['clear', this]);
      if (scenario === 'cold-clear-rejects') throw new Error('synthetic clear failure');
      await new Promise(resolve => { finishClear = resolve; });
    } };
    const survivor = () => ({clearStorageData(){ effects.push(['wrong-clear']); }});
    const defaultSession = survivor(), otherSession = survivor();
    cached.set('default', defaultSession);
    cached.set(other, otherSession);
    if (warm) cached.set(owned, storage);
    const windows = new Map();
    if (warm) windows.set(1, {accountId:owned, win:{close(){ effects.push(['close']); }}});
    windows.set(2, {accountId:other, win:{close(){ effects.push(['wrong-close']); }}});
    let remove, finishClear;
    const activeFactory = {fromPartition(key) { effects.push(['factory', key, this]); return storage; }};
    const unexpected = () => { effects.push(['bootstrap']); };
    const context = vm.createContext({
      ipcMain:{handle(name, cb){ assert.equal(name, 'dex:account-delete'); remove = cb; }},
      pendingStartup:null, needChrome(){}, listAccounts:()=>accounts, windows,
      pendingRows:empty(), deferredRestoreRows:empty(), accountTimers:empty(), accountCache:empty(),
      accountPopupBlocks:empty(), accountMediaPermissions:empty(), accountKeywords:empty(),
      accountReaderAppearance:empty(), accountDownloadRules:empty(), readerPages:empty(),
      websiteZoom:{clearAccount(){}}, S:memory, accountSessions:cached,
      sessionModule:{session:activeFactory}, configureBrowserSession:unexpected,
      protectBrowsingSession:unexpected, installInternalProtocol:unexpected, setupDownloadHandling:unexpected,
      installBlockGuard:unexpected, extensions:{async addSession(){ unexpected(); }},
      fs:{rmSync(){},unlinkSync(){}}, path,
      profile:{dir:'/fixture', accountDir:()=>'/fixture/account',
        requireAccountRegistry(){ if (scenario === 'unreadable') throw Error('unavailable'); },
        saveSoon(){ effects.push(['save']); }},
      broadcastState(){ effects.push(['broadcast']); },
    });
    vm.runInContext(between('  function sesFor(accountId)', '  function sessKey('), context);
    vm.runInContext(between("  ipcMain.handle('dex:account-delete'", '  // ---------- password manager IPC'), context);
    if (scenario === 'unknown' || scenario === 'unreadable') {
      await assert.rejects(remove({}, scenario === 'unknown' ? 'unknown' : owned),
        scenario === 'unknown' ? /unknown account/ : /unavailable/);
      assert.deepEqual(effects, []);
      assert.deepEqual(accounts.map(row => row.id), ['default', owned, other]);
      assert.equal(memory.defaultAccountId, owned);
    } else {
      const deletion = remove({}, owned);
      const beforeSave = warm ? [['close'], ['clear', storage]]
        : [['factory', 'persist:dexacc-' + owned, activeFactory], ['clear', storage]];
      // Always settle the mocked operation, even on a RED assertion.
      try {
        assert.deepEqual(effects, beforeSave);
        assert.equal(effects[1][1], storage);
        if (!warm) assert.equal(effects[0][2], activeFactory);
      }
      finally { finishClear?.(); await deletion; }
      assert.equal(await deletion, true);
      assert.deepEqual(effects, [...beforeSave, ['save'], ['broadcast']]);
      assert.deepEqual(accounts.map(row => row.id), ['default', other]);
      assert.equal(cached.has(owned), false);
      assert.equal(memory.defaultAccountId, 'default');
    }
    assert.equal(cached.get('default'), defaultSession);
    assert.equal(cached.get(other), otherSession);
  });
}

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

// Exercise the main-process queue as well as the window lifecycle. Only the
// startup hooks run here, with no app bootstrap, profile I/O or native launch.
function launch(accounts, urls = ['https://incoming.example/cold']) {
  const f = fixture({savedWindows:accounts.map((accountId,i) => ({
    accountId, tabs:[{url:'https://saved.example/' + i}],
  }))});
  const main = fs.readFileSync(path.join(__dirname, '../../code/main.js'), 'utf8');
  function section(start, end) {
    const i = main.indexOf(start), j = main.indexOf(end, i + start.length);
    assert.ok(i >= 0 && j > i);
    return main.slice(i, j);
  }
  const app = new EventEmitter(), scheduled = [];
  Object.assign(f.context, {
    app, process:{argv:['dexerion', ...urls], env:{}}, traceRestore:null,
    browser:{restoreSessionOrNewTab:f.restore, openExternalUrl:f.openExternal},
    ...require('../../code/src/main/defaultbrowser'),
    updater:{status:()=>({supported:false})},
    scheduleReleaseStartup:win=>scheduled.push(win),
  });
  vm.runInContext(section('const startupLinks =', 'async function startup()') +
    section("  app.on('second-instance'", '  startup();') +
    section('  browser.restoreSessionOrNewTab({', "  traceStartup('shell restoration requested')"), f.context);
  return {...f, scheduled, states:[...f.windows.values()],
    forward:url=>app.emit('second-instance', {}, ['dexerion'], null, {launchUrls:[url]}),
    queued:()=>Array.from(vm.runInContext('startupLinks', f.context)),
  };
}
const loaded = st => st.win.webContents.emit('did-finish-load');
const tabUrls = st => Array.from(st.tabs.values(), tab => tab.url);
const cold = 'https://incoming.example/cold', early = 'http://incoming.example/early';
const warm = 'https://incoming.example/warm';

for (const readyFirst of [true,false]) {
  test('startup owner closes with replacement ' + (readyFirst ? 'ready' : 'loading'), () => {
    const f = launch(['personal','personal']);
    const [a,b] = f.states;
    b.win.minimized = true;
    b.win.visible = false;
    f.forward(early);
    if (readyFirst) loaded(b);
    assert.deepEqual(f.queued(), [cold,early]);
    assert.deepEqual(b.win.actions, []);
    a.win.close();
    if (!readyFirst) {
      assert.deepEqual(f.queued(), [cold,early]);
      assert.deepEqual(b.win.actions, []);
      loaded(b);
    }
    f.runTimers();
    assert.deepEqual(f.queued(), []);
    assert.deepEqual(tabUrls(b), ['https://saved.example/1',cold,early]);
    assert.deepEqual(b.win.actions, ['restore','show','focus']);
    loaded(b);
    f.forward(warm);
    assert.deepEqual(tabUrls(b), ['https://saved.example/1',cold,early,warm]);
    assert.equal(b.tabs.get(b.active).url, warm);
    assert.deepEqual(b.win.actions, ['restore','show','focus']);
    assert.deepEqual(f.scheduled, [b.win]);
  });
}

test('a vetoed close keeps startup on the original even if another shell is ready', () => {
  const f = launch(['personal','personal']);
  const [a,b] = f.states;
  loaded(b);
  a.win.once('close', e=>e.preventDefault());
  a.win.close();
  assert.deepEqual(f.queued(), [cold]);
  loaded(a);
  a.win.close();
  f.forward(warm);
  assert.deepEqual(tabUrls(a), ['https://saved.example/0',cold]);
  assert.deepEqual(tabUrls(b), ['https://saved.example/1',warm]);
  assert.deepEqual(f.scheduled, [a.win]);
});

test('only a live, normal shell of the original account can take the queue', () => {
  const f = launch(['personal','work','personal','personal','personal']);
  const [a,work,privateWin,preview,dead] = f.states;
  privateWin.private = true;
  preview.preview = true;
  for (const st of [work,privateWin,preview,dead]) loaded(st);
  dead.win.destroyed = true;
  work.win.focus();
  a.win.close();
  f.forward(early);
  assert.deepEqual(f.queued(), [cold,early]);
  assert.deepEqual(f.scheduled, []);
  const next = f.open(saved);
  assert.deepEqual(f.queued(), [cold,early]);
  loaded(next);
  assert.deepEqual(tabUrls(next), [...saved.tabs.map(t=>t.url),cold,early]);
  assert.deepEqual(f.scheduled, [next.win]);
  for (const st of [work,privateWin,preview,dead]) assert.equal(st.tabs.size, 1);
});

test('a close during readiness and a late load cannot claim startup twice', () => {
  const f = launch(['personal','personal','personal']);
  const [a,b,c] = f.states;
  loaded(b);
  loaded(c);
  const ensure = f.context.ensureWorkspaceTab;
  f.context.ensureWorkspaceTab = (st,id) => { ensure(st,id); st.win.close(); };
  loaded(a);
  assert.deepEqual(tabUrls(b), ['https://saved.example/1',cold]);
  assert.deepEqual(tabUrls(c), ['https://saved.example/2']);
  assert.deepEqual(f.scheduled, [b.win]);
});

test('default startup waits for a new same-account shell after an early close', () => {
  const f = launch([]);
  f.states[0].win.close();
  const next = f.windows.get(f.context.newWindow());
  loaded(next);
  assert.deepEqual(tabUrls(next), ['dexerion://newtab',cold]);
  assert.deepEqual(f.scheduled, [next.win]);
});

test('ordinary no-link startup keeps the welcome hook and does not force activation', () => {
  const f = launch(['personal'], []);
  let greetings = 0;
  f.context.maybeOpenWelcome = () => greetings++;
  const [a] = f.states;
  loaded(a);
  loaded(a);
  assert.equal(greetings,1);
  assert.deepEqual(a.win.actions, []);
  assert.deepEqual(f.scheduled, [a.win]);
});

test('a later warm activation surfaces the survivor after early close and session shrink', () => {
  const f = launch(['personal','personal']);
  const [a,b] = f.states;
  a.win.close();
  loaded(b);
  f.runTimers();
  assert.deepEqual(tabUrls(b), ['https://saved.example/1',cold]);
  b.win.actions.length = 0;
  b.win.visible = false;
  b.win.minimized = true;
  b.win.isFocused = () => false;
  f.forward(warm);
  assert.deepEqual(b.win.actions, ['restore','show','focus']);
  assert.deepEqual(tabUrls(b), ['https://saved.example/1',cold,warm]);
  assert.deepEqual(f.queued(), []);
});

test('recovery without launch links does not greet or activate another window', () => {
  const f = launch(['personal','personal'], []);
  let greetings = 0;
  f.context.maybeOpenWelcome = () => greetings++;
  const [a,b] = f.states;
  loaded(b);
  a.win.close();
  assert.equal(greetings,0);
  assert.deepEqual(b.win.actions, []);
  assert.deepEqual(f.scheduled, [b.win]);
  f.forward(warm);
  assert.deepEqual(tabUrls(b), ['https://saved.example/1',warm]);
});

test('closing during activation cannot redirect the rest of a startup batch to Work', () => {
  const f = launch(['personal','personal','work'], [cold,early]);
  const [a,b,work] = f.states;
  loaded(work);
  loaded(b);
  work.win.focus();
  b.win.focus = () => b.win.close();
  a.win.close();
  assert.deepEqual(tabUrls(work), ['https://saved.example/2']);
  assert.deepEqual(tabUrls(b), ['https://saved.example/1',cold,early]);
  assert.deepEqual(f.queued(), []);
  assert.deepEqual(f.scheduled, []);
});

// Native private chrome has its own registry. A synthetic private flag here
// exercises the normal map's selection contract without registering real chrome.
for (const kind of ['private-marked','work']) {
  test('unbound warm activation retains focused ' + kind + ' selection', () => {
    const f = launch(['personal',kind === 'work' ? 'work' : 'personal'], []);
    const [owner,focused] = f.states;
    focused.private = kind === 'private-marked';
    loaded(owner);
    loaded(focused);
    focused.win.focus();
    focused.win.actions.length = 0;
    focused.win.minimized = true;
    focused.win.visible = false;
    f.forward(warm);
    assert.deepEqual(tabUrls(owner), ['https://saved.example/0']);
    assert.deepEqual(owner.win.actions, []);
    assert.deepEqual(tabUrls(focused), ['https://saved.example/1',warm]);
    assert.equal(focused.tabs.get(focused.active).url, warm);
    assert.deepEqual(focused.win.actions, ['restore','show']);
  });
}

test('unbound warm activation retains the normal fallback for focus outside the registry', () => {
  const f = launch(['personal','work'], []);
  const [owner,work] = f.states;
  loaded(owner);
  loaded(work);
  f.context.lastAudioWin = work.id;
  const outside = new f.context.BrowserWindow();
  outside.focus();
  f.forward(warm);
  assert.deepEqual(tabUrls(owner), ['https://saved.example/0']);
  assert.deepEqual(tabUrls(work), ['https://saved.example/1',warm]);
  assert.deepEqual(work.win.actions, ['focus']);
  assert.deepEqual(outside.actions, ['focus']);
});

function closeOnFirstAppend(f, target, callback) {
  const attempts = [];
  const add = f.context.newTab;
  f.context.newTab = (id,url,background,opts) => {
    const result = add(id,url,background,opts);
    if (opts?.restoring) return result;
    attempts.push([id,url]);
    if (id === target.id && url === cold) {
      target.win.close();
      callback?.();
    }
    return result;
  };
  return attempts;
}

for (const timing of ['ready','delayed','during append']) {
  test('startup resumes only the untouched tail with a survivor ' + timing, () => {
    const f = launch(['personal','personal','personal'], [cold,early]);
    const [a,b,c] = f.states;
    const during = 'https://incoming.example/during';
    const attempts = closeOnFirstAppend(f,b,() => {
      if (timing === 'during append') loaded(c);
      f.forward(during);
    });
    loaded(b);
    if (timing === 'ready') loaded(c);
    a.win.close();
    if (timing === 'delayed') {
      assert.deepEqual(f.queued(), [early,during]);
      assert.deepEqual(f.scheduled, []);
      loaded(c);
    }
    assert.deepEqual(attempts, [[b.id,cold],[c.id,early],[c.id,during]]);
    assert.deepEqual(f.queued(), []);
    assert.deepEqual(c.win.actions, ['focus']);
    assert.deepEqual(b.win.actions, []);
    loaded(c);
    f.forward(warm);
    assert.deepEqual(tabUrls(c), ['https://saved.example/2',early,during,warm]);
    assert.deepEqual(f.scheduled, [c.win]);
  });
}

test('a bound tail waits for a newly loaded normal shell in the original account', () => {
  const f = launch(['personal','work','personal','personal','personal'], [cold,early]);
  const [a,work,privateWin,preview,dead] = f.states;
  privateWin.private = true;
  preview.preview = true;
  for (const st of [work,privateWin,preview,dead]) loaded(st);
  dead.win.destroyed = true;
  work.win.focus();
  const attempts = closeOnFirstAppend(f,a);
  loaded(a);
  f.runTimers();
  f.forward(warm);
  assert.deepEqual(f.queued(), [early,warm]);
  assert.deepEqual(attempts, [[a.id,cold]]);
  const next = f.open(saved);
  assert.equal(next.pendingExternalLinks, undefined);
  assert.deepEqual(f.queued(), [early,warm]);
  loaded(next);
  assert.deepEqual(attempts, [[a.id,cold],[next.id,early],[next.id,warm]]);
  for (const st of [work,privateWin,preview,dead]) assert.equal(st.tabs.size,1);
  assert.deepEqual(f.scheduled, [next.win]);
});

test('a missing account lookup cannot transfer its pending startup tail', () => {
  const f = launch(['personal','personal','work'], [cold,early]);
  const [a,b,work] = f.states;
  const attempts = closeOnFirstAppend(f,a,()=>f.registered.delete('personal'));
  loaded(b);
  loaded(work);
  loaded(a);
  const next = f.windows.get(f.context.newWindow(null,'work'));
  loaded(next);
  assert.deepEqual(f.queued(), [early]);
  assert.deepEqual(attempts, [[a.id,cold]]);
  assert.deepEqual(f.scheduled, []);
});

test('an ambiguous throwing append is never replayed on the survivor', () => {
  const f = launch(['personal','personal'], [cold,early]);
  const [a,b] = f.states;
  const attempts = closeOnFirstAppend(f,a,()=>{ throw Error('fixture after append'); });
  loaded(b);
  loaded(a);
  assert.deepEqual(attempts, [[a.id,cold],[b.id,early]]);
  assert.deepEqual(f.queued(), []);
  assert.deepEqual(f.scheduled, [b.win]);
});

test('partial delivery does not reset the 100-link startup budget', () => {
  const urls = [cold,...Array.from({length:99},(_,i)=>'https://incoming.example/'+i)];
  const f = launch(['personal','personal'],urls);
  const [a,b] = f.states;
  const attempts = closeOnFirstAppend(f,a);
  loaded(a);
  f.forward(early);
  assert.deepEqual(f.queued(), urls.slice(1));
  loaded(b);
  assert.deepEqual(attempts.map(([,url])=>url),urls);
  f.forward(warm);
  assert.equal(b.tabs.get(b.active).url,warm);
});

for (const ready of [true,false]) {
  test('final append closes the replacement and hooks wait for a live survivor, ready=' + ready, () => {
    const f = launch(['personal','personal','personal']);
    const [a,b,c] = f.states;
    const attempts = closeOnFirstAppend(f,b);
    loaded(b);
    if (ready) loaded(c);
    a.win.close();
    assert.deepEqual(f.queued(), []);
    assert.deepEqual(attempts, [[b.id,cold]]);
    if (!ready) {
      assert.deepEqual(f.scheduled, []);
      loaded(c);
    }
    loaded(c);
    assert.deepEqual(f.scheduled, [c.win]);
    assert.deepEqual(c.win.actions, ['focus']);
    assert.deepEqual(tabUrls(c), ['https://saved.example/2']);
    f.forward(warm);
    assert.deepEqual(attempts, [[b.id,cold],[c.id,warm]]);
  });
}

// Run the real deletion handler against the same in-memory window registry.
// All account data, files, sessions and IPC are fixture objects.
function deletionHandler(f) {
  let remove;
  const ctx = f.context;
  const accounts = [...f.registered].map(id=>({id}));
  Object.assign(ctx, {
    ipcMain:{handle(_name,fn){remove=fn;}}, needChrome(){}, listAccounts:()=>accounts,
    getAccountMeta:id=>accounts.find(row=>row.id===id),
    accountTimers:new Map(), accountCache:new Map(), accountPopupBlocks:new Map(),
    accountMediaPermissions:new Map(), accountKeywords:new Map(), accountReaderAppearance:new Map(),
    websiteZoom:{clearAccount(){}}, accountDownloadRules:new Map(), accountSessions:new Map(),
    fs:{rmSync(){},unlinkSync(){}}, sessionModule:{session:{fromPartition:()=>({clearStorageData:async()=>{}})}}, broadcastState(){},
  });
  Object.assign(ctx.profile, {
    dir:'/fixture', accountDir:()=>'/fixture/account', saveSoon(){},
    requireAccountRegistry(){if (this.accountRegistryNeedsRecovery) throw Error('unavailable');},
  });
  vm.runInContext(between("  ipcMain.handle('dex:account-delete'", '  // ---------- password manager IPC'),ctx);
  return () => remove({},'personal');
}

for (const urls of [[],[cold,early]]) {
  test('confirmed retirement discards only prior startup URLs and admits a fresh warm link, count=' + urls.length, async () => {
    const f = launch(['personal','personal','work'],urls);
    const [a,b,work] = f.states;
    const remove = deletionHandler(f);
    loaded(b);
    loaded(work);
    work.win.focus();
    await remove();
    assert.equal(a.win.destroyed,true);
    assert.deepEqual(tabUrls(b), ['https://saved.example/1']);
    assert.deepEqual(f.queued(), []);
    assert.deepEqual(f.scheduled, []);
    assert.deepEqual(tabUrls(work), ['https://saved.example/2']);
    f.forward(warm);
    assert.deepEqual(tabUrls(work), ['https://saved.example/2',warm]);
    assert.deepEqual(f.queued(), []);
  });
}

test('unavailable registry cannot cancel startup or admit queued links to another account', async () => {
  const f = launch(['personal','personal','work']);
  const [a,b,work] = f.states;
  const remove = deletionHandler(f);
  loaded(work);
  work.win.focus();
  f.context.profile.accountRegistryNeedsRecovery = true;
  await assert.rejects(remove(), /unavailable/);
  const lookup = f.context.getAccountMeta;
  f.context.getAccountMeta = id=>id==='personal' ? null : lookup(id);
  a.win.close();
  f.forward(early);
  assert.deepEqual(f.queued(), [cold,early]);
  assert.deepEqual(tabUrls(work), ['https://saved.example/2']);
  f.context.profile.accountRegistryNeedsRecovery = false;
  f.context.getAccountMeta = lookup;
  loaded(b);
  assert.deepEqual(tabUrls(b), ['https://saved.example/1',cold,early]);
  assert.deepEqual(f.scheduled, [b.win]);
});

test('retirement during append cancels the untouched tail without completing the old batch', async () => {
  const f = launch(['personal','work'],[cold,early]);
  const [a,work] = f.states;
  const remove = deletionHandler(f);
  loaded(work);
  work.win.focus();
  const add = f.context.newTab;
  let done;
  f.context.newTab = (id,url,...args) => {
    const result = add(id,url,...args);
    if (url===cold) done = remove();
    return result;
  };
  loaded(a);
  await done;
  assert.deepEqual(tabUrls(a), ['https://saved.example/0',cold]);
  assert.deepEqual(f.queued(), []);
  assert.deepEqual(f.scheduled, []);
  f.forward(warm);
  assert.deepEqual(tabUrls(work), ['https://saved.example/1',warm]);
});

test('retiring an already closed owner releases later warm admission without another load', async () => {
  const f = launch(['personal','work']);
  const [a,work] = f.states;
  const remove = deletionHandler(f);
  loaded(work);
  work.win.focus();
  a.win.close();
  f.forward(early);
  assert.deepEqual(f.queued(), [cold,early]);
  await remove();
  assert.deepEqual(f.queued(), []);
  f.forward(warm);
  assert.deepEqual(tabUrls(work), ['https://saved.example/1',warm]);
  assert.deepEqual(f.scheduled, []);
});

for (const action of ['show','focus']) {
  test('close during ' + action + ' transfers only the first-ready hook to a live survivor', () => {
    const f = launch(['personal','personal','personal']);
    const [a,b,c] = f.states;
    loaded(b);
    loaded(c);
    b.win.visible = action !== 'show';
    b.win[action] = () => { b.win.actions.push(action); b.win.close(); };
    a.win.close();
    assert.deepEqual(tabUrls(b), ['https://saved.example/1',cold]);
    assert.deepEqual(f.queued(), []);
    assert.deepEqual(f.scheduled, [c.win]);
    assert.deepEqual(c.win.actions, []);
    assert.deepEqual(tabUrls(c), ['https://saved.example/2']);
    assert.equal(b.win.actions.filter(event=>event===action).length, 1);
    loaded(c);
    assert.deepEqual(f.scheduled, [c.win]);
    assert.deepEqual(c.win.actions, []);
  });
}

for (const candidate of ['absent','loading','destroyed','private','preview','work','deleted']) {
  test('close during activation skips the hook with no eligible survivor: ' + candidate, () => {
    const accounts = ['personal','personal'];
    if (candidate !== 'absent') accounts.push(candidate === 'work' ? 'work' : 'personal');
    const f = launch(accounts);
    const [a,b,c] = f.states;
    loaded(b);
    if (c && candidate !== 'loading') loaded(c);
    if (candidate === 'destroyed') c.win.destroyed = true;
    if (candidate === 'private') c.private = true;
    if (candidate === 'preview') c.preview = true;
    b.win.focus = () => {
      b.win.close();
      if (candidate === 'deleted') f.registered.delete('personal');
    };
    a.win.close();
    if (candidate === 'loading') loaded(c);
    assert.deepEqual(f.scheduled, []);
    assert.deepEqual(f.queued(), []);
    assert.deepEqual(tabUrls(b), ['https://saved.example/1',cold]);
    if (c) {
      assert.deepEqual(c.win.actions, []);
      assert.deepEqual(tabUrls(c), ['https://saved.example/2']);
    }
  });
}

function undoFixture(settings = {}) {
  const f = fixture({settings});
  const st = f.open(saved);
  st.win.webContents.emit('did-finish-load');
  const account = {closedTabs: []}, saves = [];
  Object.assign(f.context, {
    require: require('node:module').createRequire(file),
    accData(id) { assert.equal(id, st.accountId); return account; },
    saveAcc(id) { saves.push(id); },
    nowPlaying: {sync() {}},
  });
  vm.runInContext(between('  function closeTab(', '  function duplicateTab(') +
    between('  function reopenClosed(', '  function clearSplit(') +
    between('  function pushClosed(', '  // ---------- profile-scoped password manager') +
    between('  let persistTimer =', '  // Hang fix: resize'), f.context);
  return {...f, st, account, saves, undo: () => f.context.reopenClosed(st.id)};
}

test('undo after close persistence refreshes only the live session, retaining pending windows', () => {
  const {context, st, account, saves, undo, runTimers, persisted} = undoFixture();
  const other = {...saved, accountId: 'work'};
  context.newWindow(null, 'work', other);
  let closes = 0;
  st.tabs.get(st.active).view = {webContents: {close() { closes++; }}};
  context.closeTab(st.id, st.active);
  assert.equal(closes, 1);
  runTimers();
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0][0].tabs.length, 1);
  const url = saved.tabs[1].url;
  assert.equal(undo().url, url);
  assert.equal(account.closedTabs.length, 0);
  assert.deepEqual(saves, ['personal', 'personal']);
  assert.equal(persisted.length, 1);
  runTimers();
  assert.equal(persisted.length, 2);
  const [row, pending] = persisted[1];
  assert.equal(row.accountId, 'personal');
  assert.equal(row.activeWorkspace, workId);
  assert.equal(row.tabs[row.activeIndex].url, url);
  assert.equal(row.tabs[row.activeIndex].workspaceId, workId);
  assert.deepEqual(pending, other);
});

test('undo coalesces with close and respects disabled restore without disabling manual undo', () => {
  for (const restoreSession of [true, false]) {
    const {context, st, undo, runTimers, persisted} = undoFixture({restoreSession});
    context.closeTab(st.id, st.active);
    if (!restoreSession) runTimers();
    assert.equal(undo().url, saved.tabs[1].url);
    runTimers();
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0][0].tabs.length, restoreSession ? 2 : 1);
  }
});

test('failed or ineligible undo leaves the stack untouched and schedules no saves', () => {
  const {context, registered, st, account, saves, undo, runTimers, persisted} = undoFixture();
  assert.equal(undo(), null);
  account.closedTabs = [{url: 'malformed'}];
  assert.equal(undo(), null);
  const entries = account.closedTabs = [saved.tabs[1]];
  for (const flag of ['preview', 'private']) {
    st[flag] = true;
    assert.equal(undo(), null);
    st[flag] = false;
  }
  registered.delete(st.accountId);
  assert.equal(undo(), null);
  registered.add(st.accountId);
  context.newTab = () => null;
  assert.equal(undo(), null);
  context.newTab = () => { throw new Error('view creation failed'); };
  assert.throws(undo, /view creation failed/);
  runTimers();
  assert.equal(account.closedTabs, entries);
  assert.equal(entries.length, 1);
  assert.deepEqual(saves, []);
  assert.deepEqual(persisted, []);
});

function libraryReopenFixture({enabled=true, failConsume=false, rejectOpen=false}={}) {
  const f=undoFixture({restoreSession:enabled}), st=f.st, X=st.tabs.get(st.active).url;
  f.context.closeTab(st.id,st.active);
  f.runTimers();
  assert.equal(f.persisted.length,1);
  assert.equal(f.persisted[0][0].tabs.some(tab=>tab.url===X),false);
  let diskRecent=structuredClone(f.account.closedTabs);
  const recentlyId=f.context.newTab(st.id,'dexerion://recently-closed',false);
  const C=f.context, timers=new Map(), fired=[], writes=[], handlers=new Map();
  let clock=0, timerId=0;
  const senderFrame={url:'dexerion://recently-closed'}, event={senderFrame,sender:{mainFrame:senderFrame}};
  st.win.webContents.send=()=>{};
  f.account.history=[]; f.account.topSites={};
  Object.assign(C,{
    URL, ipcMain:{handle:(name,cb)=>handlers.set(name,cb)},
    chromeSender:()=>({st,tab:recentlyId,internal:true}), writeJsonAtomic(){throw Error('unexpected raw file write');},
    accountCache:new Map([[st.accountId,f.account]]), accountTimers:new Map(),
    setTimeout(fn,delay){const id=++timerId;timers.set(id,{fn,when:clock+delay});return id;},
    clearTimeout(id){timers.delete(id);},
    tabSeq:100, resolveInput:value=>value,
    createTabView(){
      if (rejectOpen) throw Error('fixture could not create a view');
      return {webContents:{loadURL(){return Promise.resolve();}},setVisible(){}};
    },
    sleepGuard:{invalidate(){}}, detachView(){}, layout(){}, closeSuggest(){}, closeOptionsMenu(){},
    clearTabCredentials(){}, nowPlaying:{sync(){}}, profile:{
      accountRegistryNeedsRecovery:false,
      save(){f.persisted.push(JSON.parse(JSON.stringify(C.S.tabs.windows)));},
      canReadClosedTabs(){return true;},
      saveClosedTabs(id,rows){
        assert.equal(id,st.accountId);
        writes.push('closed');
        if(failConsume)return false;
        diskRecent=structuredClone(rows);return true;
      },
      saveAccountData(id,data,opts){
        assert.equal(id,st.accountId);
        writes.push(opts?.navigationOnly?'navigation':'full');
        if(!opts?.navigationOnly && !failConsume)diskRecent=structuredClone(data.closedTabs);
        return true;
      },
    },
  });
  vm.runInContext(between('  function newTab(', '  // Recreate a slept tab')+
    between('  function saveAcc(', '  const cleanUaString')+
    between('  function shouldRecord(', '  function pushClosed(')+
    between("  const libraryPages=require('./library-pages').registerLibraryPages(", '  function parityPage('), C);
  const row=f.account.closedTabs.at(-1);
  assert.equal(row.url,X);
  return {...f, X, fired, writes,
    recent:()=>diskRecent.map(row=>row.url),
    act:(action)=>handlers.get('dex:recently-closed-'+action)(event,row.id),
    ordinaryNavigation(){
      C.addHistory(st.id,{url:X,title:'Fictional page'}); C.trackTopSite(st.id,X);
    },
    drain(){
      while(timers.size){
        const [id,task]=[...timers].sort((a,b)=>a[1].when-b[1].when)[0];
        timers.delete(id); clock=task.when; fired.push(clock); task.fn();
      }
    },
    restoredContains(){
      const durable=structuredClone(f.persisted.at(-1));
      const restarted=fixture({savedWindows:durable,settings:{restoreSession:enabled}});
      restarted.restore();
      restarted.windows.forEach(loaded);
      return [...restarted.windows.values()].some(w=>tabUrls(w).includes(X));
    },
  };
}

test('Recently Closed Library Reopen uses the same settled startup snapshot as keyboard Reopen',()=>{
  for(const origin of ['library','keyboard']){
    const f=libraryReopenFixture();
    if(origin==='library')assert.equal(f.act('restore').ok,true);
    else assert.equal(f.undo().url,f.X);
    assert.equal(f.st.tabs.get(f.st.active).url,f.X);
    assert.equal(f.persisted.length,1,'no immediate whole-session save');
    assert.equal(f.restoredContains(),false,'no promise of a startup snapshot before the debounce');
    f.ordinaryNavigation();
    f.drain();
    assert.deepEqual(f.fired,[400,800]);
    assert.equal(f.persisted.length,2);
    assert.deepEqual(f.recent(),[]);
    assert.equal(f.restoredContains(),true);
    assert.deepEqual(f.writes,origin==='library'?['closed','navigation','full']:['full','full']);
  }
});

test('Recently Closed Library Reopen still schedules a snapshot after failed consumption and reports it honestly',()=>{
  const f=libraryReopenFixture({failConsume:true});
  const receipt=f.act('restore');
  assert.equal(receipt.ok,false);
  assert.equal(receipt.reason,'opened-not-consumed');
  assert.equal(f.st.tabs.get(f.st.active).url,f.X);
  assert.deepEqual(f.recent(),[f.X]);
  f.drain();
  assert.deepEqual(f.fired,[800]);
  assert.equal(f.restoredContains(),true);
  assert.deepEqual(f.recent(),[f.X]);
});

test('Recently Closed Library restores only admitted opens and respects disabled startup restore',()=>{
  const off=libraryReopenFixture({enabled:false});
  assert.equal(off.act('restore').ok,true);
  assert.equal(off.st.tabs.get(off.st.active).url,off.X);
  off.drain(); assert.deepEqual(off.fired,[]); assert.equal(off.persisted.length,1);
  assert.deepEqual(off.recent(),[]); assert.equal(off.restoredContains(),false);

  const reject=libraryReopenFixture({rejectOpen:true});
  const failed=reject.act('restore');
  assert.equal(failed.ok,false); assert.equal(failed.reason,'open-failed');
  reject.drain(); assert.deepEqual(reject.fired,[]); assert.deepEqual(reject.recent(),[reject.X]);
  assert.ok(!tabUrls(reject.st).includes(reject.X)); assert.deepEqual(reject.writes,[]);

  const removed=libraryReopenFixture();
  assert.equal(removed.act('remove').ok,true);
  removed.drain(); assert.deepEqual(removed.fired,[]); assert.deepEqual(removed.recent(),[]);
  assert.ok(!tabUrls(removed.st).includes(removed.X)); assert.deepEqual(removed.writes,['closed']);
});

test('Recently Closed Library automatic restore retains the existing normal quit flush control',()=>{
  const f=libraryReopenFixture();
  assert.equal(f.act('restore').ok,true);
  assert.equal(f.restoredContains(),false);
  f.persist(); // Same full live-session snapshot reached by the normal close/quit hook.
  assert.deepEqual(f.recent(),[]);
  assert.equal(f.restoredContains(),true);
});

// Independent WebContentsViews survive their BrowserWindow in Electron 44.
// Model synchronous destruction too, so callbacks can re-enter the close path.
function viewFixture() {
  const f = fixture(), live = new Set(), observed = new Set(), sessions = new Map();
  const zoom = require('../../code/src/main/website-zoom').createWebsiteZoom({
    isAccount: id => f.registered.has(id), responses: {subscribe: () => () => {}},
  });
  function open(account = 'personal') {
    const st = f.windows.get(f.context.newWindow(null, account, saved));
    loaded(st);
    if (!sessions.has(account)) sessions.set(account, {});
    for (const tab of st.tabs.values()) {
      const wc = new EventEmitter();
      Object.assign(wc, {
        id: tab.id, session: sessions.get(account), setZoomMode() {},
        isDestroyed: () => !live.has(wc),
        close(options) {
          if (options?.waitForBeforeUnload || !live.delete(wc)) return;
          wc.emit('destroyed');
        },
      });
      // refresh visits each real zoom subscription, even without a document.
      Object.defineProperty(wc, 'mainFrame', {get() { observed.add(wc); }});
      live.add(wc);
      tab.view = {webContents: wc};
      zoom.bind(wc, account, () => f.windows.has(st.id));
    }
    return st;
  }
  return {...f, open, live, owners() { observed.clear(); zoom.refresh(); return observed.size; }};
}

test('12 confirmed closes release active and detached contents and their zoom owners', () => {
  const f = viewFixture(), survivor = f.open('work');
  const expected = new Set(f.live);
  for (let i = 0; i < 12; ++i) {
    const st = f.open(i % 2 ? 'work' : 'personal');
    st.win.close();
    f.runTimers();
  }
  assert.deepEqual([f.live.size, f.owners()], [2, 2]);
  assert.deepEqual(f.live, expected);
  assert.equal(f.windows.get(survivor.id), survivor);
  assert.deepEqual(f.persisted.at(-1).map(row => row.accountId), ['work']);
});

test('veto preserves prompt and tabs, confirmed close cancels only its prompt silently', () => {
  const f = viewFixture(), a = f.open(), b = f.open();
  const {credentialPrompts, setTimeout} = f.context;
  const fired = [];
  const remove = credentialPrompts.delete.bind(credentialPrompts);
  credentialPrompts.delete = id => {
    assert.equal(f.windows.get(id), a);
    return remove(id);
  };
  for (const st of [a, b]) {
    st.win.webContents.send = () => fired.push('dismiss');
    credentialPrompts.set(st.id, {timer: setTimeout(() => fired.push(st.id))});
  }
  a.win.once('close', event => event.preventDefault());
  a.win.close();
  assert.equal(f.live.size, 4);
  assert.equal(credentialPrompts.size, 2);
  a.win.close();
  f.runTimers();
  assert.deepEqual(fired, [b.id]);
  assert.deepEqual([...credentialPrompts.keys()], [b.id]);
  assert.equal(f.live.size, 2);
});

test('quit snapshots precede fenced, reentrant disposal and retain both rows', () => {
  const f = viewFixture(), a = f.open(), b = f.open('work');
  f.persist();
  const expected = f.persisted.at(-1), seen = [];
  for (const st of [a, b]) {
    const first = st.tabs.values().next().value.view.webContents;
    first.once('destroyed', () => {
      seen.push(f.windows.has(st.id));
      st.tabs.clear();
      f.persist();
    });
    st.win.close();
  }
  f.runTimers();
  assert.deepEqual(seen, [false, false]);
  assert.deepEqual(f.persisted.at(-1), expected);
  assert.equal(f.live.size, 0);
});

test('retired owner still releases live tabs despite missing, dead or failing views', () => {
  const f = viewFixture(), st = f.open();
  f.registered.delete(st.accountId);
  let retried = false;
  st.tabs = new Map([
    [-1, {}], [-2, {view:null}],
    [-3, {view:{webContents:{isDestroyed:()=>true, close(){ retried = true; }}}}],
    [-4, {view:{webContents:{isDestroyed:()=>false, close(){ throw Error('gone'); }}}}],
    ...st.tabs,
  ]);
  st.win.close();
  f.persist();
  assert.equal(retried, false);
  assert.deepEqual(f.persisted.at(-1), []);
  assert.equal(f.live.size, 0);
});

// A voluntary restart must keep the live windows if it cannot put their
// regular snapshot on durable storage. The OS quit path remains unchanged.
const {createGraphicsRestart,restartOptions}=require('../../code/src/main/graphics-restart');
const restartAdaptivePower=require('../../code/src/main/adaptive-power');
const restartRoot=path.resolve('/virtual-dexerion-restart');
const restartMain=fs.readFileSync(path.join(__dirname,'../../code/main.js'),'utf8');
function restartSource(text,a,z){
  const i=text.indexOf(a), j=text.indexOf(z,i+a.length);
  assert(i>=0&&j>i,a); return text.slice(i,j);
}
const restartOld='https://stored.fixture/old', restartOne='https://new.fixture/one', restartTwo='https://new.fixture/two';
const restartAfter='https://new.fixture/after-admission', restartPrivate='https://private.fixture/isolated';
const restartPreview='https://preview.fixture/isolated';
const restartRow=(url,accountId='personal',pinned=false)=>({
  accountId,activeIndex:0,activeWorkspace:'main',
  tabs:[{url,title:url,workspaceId:'main',...(pinned?{pinned:true}:{})}],
  workspaces:[{name:'Main',id:'main',activeIndex:0}],groups:[],
});

function restartMemoryStore(restoreSession) {
  const bytes=new Map(), handles=new Map(), attempts=[];
  const disk=f=>path.join(restartRoot,f);
  const seed=(f,v)=>bytes.set(disk(f),JSON.stringify(v));
  seed('settings.json',{restoreSession,gpuMode:'hardware'});
  seed('tabs.json',{windows:[restartRow(restartOld)]});
  seed('accounts.json',{defaultAccountId:'personal',accounts:['default','personal','work'].map(id=>({id,name:id}))});
  const faultError=(code='ENOENT')=>Object.assign(Error('fixture '+code),{code});
  let fd=0, armed=false, fail=()=>false, readLocks=0;
  return {attempts, start(fn){armed=true;fail=fn;}, raw:f=>bytes.get(disk(f)),
    lockReads(count){readLocks=count;},
    corrupt(f){bytes.set(disk(f),'{broken fixture');},
    supersede(f,v){seed(f,v);},
    fs:{readFileSync(f){
      if(f===disk('tabs.json')&&readLocks>0){readLocks--;throw faultError('EACCES');}
      if(!bytes.has(f))throw faultError();return bytes.get(f);
    },existsSync:f=>bytes.has(f),
      lstatSync(f){if(!bytes.has(f))throw faultError();return {isSymbolicLink:()=>false};}, mkdirSync(){},
      openSync(f,flags){
        if(flags==='wx'&&bytes.has(f))throw faultError('EEXIST');
        handles.set(++fd,{f,flushed:false});bytes.set(f,'');return fd;
      },
      writeFileSync(n,data){assert(handles.has(n));bytes.set(handles.get(n).f,String(data));},
      fsyncSync(n){assert(handles.has(n));handles.get(n).flushed=true;},
      closeSync(n){assert(handles.has(n));}, // Keep metadata to witness flush ordering at rename.
      unlinkSync(f){bytes.delete(f);},
      renameSync(from,to){
        assert(bytes.has(from));
        const name=path.basename(to), value=JSON.parse(bytes.get(from));
        const write=[...handles.values()].findLast(x=>x.f===from);
        assert.equal(write.flushed,true);
        const failed=armed&&fail(name,attempts);
        if(armed&&['tabs.json','closed-tabs.json'].includes(name))
          attempts.push({name,ok:!failed,strict:from.includes('.explicit-'),rows:value.windows?.map(w=>w.tabs[0].url)});
        if(failed)throw faultError('EACCES');
        bytes.set(to,bytes.get(from));bytes.delete(from);
      },
    },
  };
}
function restartProfile(app,memory){
  const filename=require.resolve('../../code/src/main/profile'), local=require('node:module').createRequire(filename), mod={exports:{}};
  new Function('require','module','__dirname','console',fs.readFileSync(filename,'utf8'))(
    name=>name==='electron'?{app}:name==='fs'?memory.fs:local(name),mod,path.dirname(filename),{warn(){}});
  const profile=new mod.exports.ProfileStore();profile.load();return profile;
}

for(const [label,scenario,written,restored] of [
  ['tabs failure refuses before quit','failure',[false,false],[restartOld]],
  ['one transient failure retries before quit','retry',[false,true,true,true,true,true,true],[restartOne,restartTwo]],
  ['unrelated later failure is not a tabs refusal','late-file',[true,true,true,true,true,true],[restartOne,restartTwo]],
  ['plain Quit stays best effort','plain',[false,false,false,false,false],[restartOld]],
  ['disabled Restore skips the restart gate','off',[false,false,false,false,false],[]],
  ['registered unreadable tabs stay untouched','loaded-damage',[],null],
  ['new unreadable tabs stay untouched','new-damage',[],null],
  ['parseable malformed nested tabs stay untouched','nested-damage',[],null],
  ['transient tabs read lock retries once','read-retry',[true,true,true,true,true,true],[restartOne,restartTwo]],
  ['unresolved tabs read lock stays protected','read-lock',[],null],
  ['compatible legacy file remains eligible','legacy',[true,true,true,true,true,true],[restartOne,restartTwo]],
  ['external repair stays untouched until fresh load','external-repair',[],null],
  ['healthy restart stores both windows','healthy',[true,true,true,true,true,true],[restartOne,restartTwo]],
  ['only the admitted state survives a later fault','new-state',[true,false,false,false,false,false],[restartOne,restartTwo]],
]) test('Graphics restart: '+label,async()=>{
  const allowQuit=!['failure','loaded-damage','new-damage','nested-damage','read-lock','external-repair'].includes(scenario);
  const app=new EventEmitter();app.getPath=k=>k==='userData'?restartRoot:'/fictional-downloads';
  const memory=restartMemoryStore(scenario!=='off');
  if(scenario==='loaded-damage')memory.corrupt('tabs.json');
  const profile=restartProfile(app,memory), f=fixture({profileStore:profile});
  if(['new-damage','external-repair'].includes(scenario))memory.corrupt('tabs.json');
  if(scenario==='nested-damage')memory.supersede('tabs.json',{windows:[{...restartRow(restartOld,'work'),tabs:{missing:true}}]});
  if(scenario==='legacy')memory.supersede('tabs.json',{windows:[{tabs:[{url:restartOld}]},{tabs:[],workspaces:[{id:'main'},{id:'work'}]}]});
  if(scenario==='read-retry')memory.lockReads(1);
  if(scenario==='read-lock')memory.lockReads(2);
  const originalTabs=memory.raw('tabs.json'), dialogs=[];
  const a=f.windows.get(f.context.newWindow(null,'personal',restartRow(restartOne,'personal',true)));
  const b=f.windows.get(f.context.newWindow(null,'work',restartRow(restartTwo,'work')));
  const preview=f.windows.get(f.context.newWindow(null,'personal',restartRow(restartPreview),{preview:true}));
  for(const st of [a,b,preview]) {loaded(st);assert.equal(st.pendingRestore,null);}
  const privateRoot={url:restartPrivate,open:true}; // The private window is not registered in the normal window map.
  const trace=[], registration=new Map();
  const menu={mainFrame:{}};a.optionsMenu={view:{webContents:menu}};
  const event=()=>({defaultPrevented:false,preventDefault(){this.defaultPrevented=true;}});
  app.quit=()=>{
    trace.push('quit');
    if(scenario==='new-state')a.tabs.get(a.active).url=restartAfter;
    const e=event();app.emit('before-quit',e);assert.equal(e.defaultPrevented,false);
    a.win.close();b.win.close();preview.win.close();privateRoot.open=false;
    const ending=event();app.emit('will-quit',ending);assert.equal(ending.defaultPrevented,false);
  };
  app.relaunch=opts=>{trace.push('relaunch');assert.deepEqual(opts,{args:['--user-data-dir='+restartRoot]});};
  Object.assign(f.context,{
    app, browser:{windowCount:()=>f.windows.size,persistAll:f.persist},primaryInstance:true,profileLoaded:true,
    process:{platform:process.platform,argv:[],env:{}},setImmediate,bootGraphicsMode:'hardware',
    adaptivePower:restartAdaptivePower,createGraphicsRestart,restartOptions,updater:{status:()=>({busy:false})},
    ipcMain:{on:(k,fn)=>registration.set(k,fn)},closeOptionsMenu(st){st.optionsMenu=null;},
    showBrowserDialog:async(_,spec)=>{dialogs.push(spec);return {response:0};},
  });
  vm.runInContext(restartSource(restartMain,'function flushOnQuit()', "app.on('window-all-closed'")+
    restartSource(restartMain,"app.on('before-quit', flushOnQuit);",'// Single instance')+
    restartSource(source,'  const restartGraphics =','  // Dexerion is vertical-tabs')+
    restartSource(source,"  ipcMain.on('dex:options-menu-choice'","  ipcMain.handle('dex:command-palette-visible'"),f.context);
  memory.start((file,attempts)=>{
    if(scenario==='late-file')return file==='closed-tabs.json';
    if(file!=='tabs.json')return false;
    if(['failure','plain','off'].includes(scenario))return true;
    if(scenario==='retry')return !attempts.some(a=>a.name==='tabs.json');
    return scenario==='new-state'&&trace.includes('quit');
  });
  if(scenario==='plain')app.quit();
  else {
    registration.get('dex:options-menu-choice')({sender:menu,senderFrame:menu.mainFrame},'graphics-software');
    await new Promise(resolve=>setImmediate(resolve));
  }
  assert.deepEqual(trace,allowQuit?(scenario==='plain'?['quit']:['quit','relaunch']):[]);
  assert.equal(f.windows.size,allowQuit?0:3);
  assert.equal(privateRoot.open,!allowQuit);
  assert.equal(JSON.parse(memory.raw('settings.json')).gpuMode,scenario==='plain'?'hardware':'software');
  if(!allowQuit){
    assert.equal(memory.raw('tabs.json'),originalTabs);
    assert.match(dialogs.at(-1).detail,/preference is saved.*couldn’t save your open tabs.*still open/);
  }
  const writes=memory.attempts.filter(a=>a.name==='tabs.json');
  assert.deepEqual(writes.map(a=>a.ok),written);
  assert.equal(writes.filter(x=>x.strict).length,scenario==='failure'||scenario==='retry'?2:['late-file','healthy','new-state','read-retry','legacy'].includes(scenario)?1:0);
  if(scenario==='new-state'){
    assert.deepEqual(writes[0].rows,[restartOne,restartTwo]);
    for(const attempt of writes.slice(1))assert.deepEqual(attempt.rows,[restartAfter,restartTwo]);
  }
  assert.ok(!memory.raw('tabs.json').includes(restartPrivate));
  assert.ok(!memory.raw('tabs.json').includes(restartPreview));
  if(['loaded-damage','new-damage','nested-damage','read-lock','external-repair'].includes(scenario)){
    // Simulate ordinary queued browser persistence after a refused Restart.
    f.persist();
    assert.equal(memory.raw('tabs.json'),originalTabs);
    assert.equal(profile.saveSettingsPatch({showBookmarksBar:true}),true);
    assert.equal(JSON.parse(memory.raw('settings.json')).showBookmarksBar,true);
  }
  if(scenario==='external-repair'){
    memory.supersede('tabs.json',{windows:[restartRow('https://repaired.fixture/session','work')]});
    const repaired=memory.raw('tabs.json');
    f.persist();
    assert.equal(memory.raw('tabs.json'),repaired);
    const fresh=restartProfile(app,memory), reopened=fixture({profileStore:fresh});
    reopened.restore();
    assert.deepEqual([...reopened.windows.values()].flatMap(st=>st.pendingRestore?.tabs.map(t=>t.url)||[]),['https://repaired.fixture/session']);
  }
  if(restored){
    const fresh=restartProfile(app,memory), reopened=fixture({profileStore:fresh});reopened.restore();
    const urls=[...reopened.windows.values()].flatMap(st=>st.pendingRestore?.tabs.map(t=>t.url)||[]);
    assert.deepEqual(urls,restored);
    if(urls.length===2)assert.equal(JSON.parse(memory.raw('tabs.json')).windows[0].tabs[0].pinned,true);
  }
});

for (const settled of [true,false]) test('Unpin opens one regular tab after ' + (settled ? 'settled save' : 'normal close'), () => {
  const app={getPath:key=>key==='userData'?restartRoot:'/fictional-downloads'};
  const memory=restartMemoryStore(true), profile=restartProfile(app,memory);
  const f=fixture({profileStore:profile});
  const original='https://pinned.fixture/start', visited='https://pinned.fixture/current';
  const peer='https://other.fixture/current';
  const row=restartRow(visited,'personal',true);
  row.tabs.push({url:peer,title:'Regular peer',workspaceId:'main'});
  const state=f.open(row);
  loaded(state);
  const id=state.active, tab=state.tabs.get(id);
  tab.sidebarBookmarkUrl=original;
  const account={bookmarks:{roots:{bar:[],other:[{id:'bookmark',url:original}]},tabFolders:[]}};
  Object.assign(f.context,{parity:{webUrl:raw=>new URL(raw).protocol==='https:'},
    accData:()=>account,publishBookmarks(){}});
  vm.runInContext(restartSource(source,'  let persistTimer = null;', '  // Hang fix: resize')+
    restartSource(source,'  function setTabPinned(', "  ipcMain.handle('dex:tab-pin'")+
    restartSource(source,'  function saveBookmarkChanges(', '  function bookmarkAllTabs('),f.context);
  f.persist();
  assert.equal(JSON.parse(memory.raw('tabs.json')).windows[0].tabs[0].pinned,true);
  assert.equal(f.context.setTabPinned(state,id,false),true);
  assert.equal(state.tabs.get(id),tab);
  assert.equal(state.active,id);
  assert.equal(state.order.filter(value=>value===id).length,1);
  assert.equal(state.tabs.size,2);
  if (settled) f.runTimers();
  else state.win.close(); // Deliberately leave the debounce pending; this is not a crash.
  const {windows}=JSON.parse(memory.raw('tabs.json'));
  assert.equal(windows.length,1);
  const savedRow=windows[0];
  assert.equal(savedRow.accountId,'personal');
  assert.equal(savedRow.activeWorkspace,'main');
  assert.deepEqual(savedRow.tabs.map(t=>t.url),[visited,peer]);
  assert.equal(Object.hasOwn(savedRow.tabs[0],'pinned'),false);
  assert.equal(Object.hasOwn(savedRow.tabs[0],'sidebarBookmarkUrl'),false);
  assert.equal(savedRow.tabs[savedRow.activeIndex].url,visited);
  const {roots}=JSON.parse(memory.raw('Accounts/personal/bookmarks.json'));
  assert.deepEqual(roots.other,[{id:'bookmark',url:original,hideFromPinnedSection:true}]);
  const fresh=fixture({profileStore:restartProfile(app,memory)});
  fresh.restore();
  assert.equal(fresh.windows.size,1);
  const reopened=[...fresh.windows.values()][0];
  loaded(reopened);
  // Tab IDs are runtime-only; after reload compare account, workspace and the one URL.
  assert.equal(reopened.accountId,'personal');
  assert.deepEqual(tabUrls(reopened),[visited,peer]);
  const active=reopened.tabs.get(reopened.active);
  assert.equal(active.url,visited);
  assert.equal(active.workspaceId,'main');
  assert.equal(active.pinned,false);
});

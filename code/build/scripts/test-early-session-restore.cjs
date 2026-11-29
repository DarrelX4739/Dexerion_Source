'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const pinnedTabs = require('../../code/src/main/pinned-tabs');
const workspaceTabs = require('../../code/src/main/workspaces');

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
    close() { this.emit('close'); this.emit('closed'); }
  }
  const windows = new Map();
  const S = {settings:{},tabs:{windows:[]}};
  const persisted = [];
  let tabNo = 0;
  const context = vm.createContext({
    BrowserWindow:Window, windows, winSeq:0, S, BRAND:{name:'Dexerion'}, path, process, __dirname,
    APP_ICON:null, pinnedTabs, workspaceTabs, nativeTheme:{shouldUseHighContrastColors:true}, sesFor(){}, getAccountMeta:()=>({}), pushState(){}, flushAccounts(){},
    GROUP_COLORS:['blue'], sweepGroups(){}, clearTimeout(){}, setTimeout(){return 1;},
    snipState:new Map(),reportOverlayState:new Map(),siteOverlayState:new Map(),siteActiveHostByWin:new Map(),
    agentInstance:null,searchInstance:null,clearNet(){},clearSkillAsks(){},
    profile:{save(){persisted.push(JSON.parse(JSON.stringify(S.tabs.windows)));}},
    newTab(winId,url,_background,opts){const st=windows.get(winId);const id=++tabNo;st.order.push(id);st.tabs.set(id,{url,title:'Loaded',pinned:opts.pinned,workspaceId:opts.workspaceId});return id;},
    activateTab(winId,id){windows.get(winId).active=id;},
  });
  vm.runInContext(between('  function newWindow(', '  function windowCount()')+
    between('  function ensureWorkspaceTab(', '  function workspaceShell(')+
    between('  const CLOSE_GRACE_MS', '  // Hang fix: persistAll()'), context);
  return {open:saved=>windows.get(context.newWindow(null,'personal',saved)),persisted, persist:context.persistAll};
}
const saved = {tabs:[{url:'https://one.example/',title:'One',groupId:'g1'},{url:'https://two.example/',title:'Two',groupId:null}],
  groups:[{id:'g1',name:'Work',color:'blue'}],activeIndex:1};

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
  assert.deepEqual(f.persisted.at(-1)[0].tabs, [{url:'https://two.example/',title:'Loaded',groupId:null,workspaceId:'main'}]);
  assert.equal(f.persisted.at(-1)[0].activeIndex,0);
});

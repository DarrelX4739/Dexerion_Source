'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {rank, ignoresKey} = require('../../code/src/renderer/command-search');

const rows = Object.freeze([
  { key:'a', title:'Documentation', domain:'docs.example', meta:'Engineering · https://docs.example/guide' },
  { key:'b', title:'Docs', domain:'memo.example', meta:'Other window · https://memo.example/docs' },
  { key:'c', title:'Docs', domain:'wiki.example', meta:'Research · https://wiki.example/start' },
  { key:'d', title:'Manage extensions', aliases:'add on' },
]);
test('exact title outranks prefix while tied duplicates stay separate and stable', () => {
  assert.deepEqual(rank(rows, 'ＤＯＣＳ').map(x => x.key), ['b','c','a']);
  assert.deepEqual(rank(rows, '').map(x => x.key), ['a','b','c','d']);
});
test('queries span workspace and host fields without constructing a command', () => {
  assert.deepEqual(rank(rows, '  research   wiki ').map(x => x.key), ['c']);
  assert.deepEqual(rank(rows, 'add on').map(x => x.key), ['d']);
  assert.deepEqual(rank(rows, 'javascript:alert(1)'), []);
  assert.equal(rank(rows, 'docs', 1).length, 1);
});
test('IME events can never dispatch Enter or arrow navigation before composition finishes', () => {
  assert.equal(ignoresKey({key:'Enter', isComposing:true}, false), true);
  assert.equal(ignoresKey({key:'Enter', keyCode:229}, false), true);
  assert.equal(ignoresKey({key:'ArrowDown'}, true), true);
  assert.equal(ignoresKey({key:'Enter'}, false), false);
});

function paletteFixture() {
  const source = fs.readFileSync(require.resolve('../../code/src/main/browser'), 'utf8');
  const start = source.indexOf('  function focusPalettePage(');
  const end = source.indexOf("  ipcMain.handle('dex:find-page'", start);
  const visibility = source.indexOf("  ipcMain.handle('dex:command-palette-visible'", end);
  const next = source.indexOf('  // ---------- default browser', visibility);
  assert.ok(start >= 0 && end > start && visibility > end && next > visibility);
  const receivers = new Map(), effects = [];
  const original = { isDestroyed:()=>false, focus:()=>effects.push('original') };
  const destination = { isDestroyed:()=>false, focus:()=>effects.push('destination') };
  const a = { webContents:original, getVisible:()=>true };
  const b = { webContents:destination, getVisible:()=>true };
  const epoch = new Map([[original, 4]]);
  let windowFocused = true, shellFocused = true;
  const st = {
    id:'fixture-window', accountId:'owned-account', active:'a', activeWorkspace:'main',
    commandPaletteOpen:false, tabs:new Map([['a',{view:a}],['b',{view:b}]]),
    win:{ webContents:{isFocused:()=>shellFocused}, isFocused:()=>windowFocused,
      isVisible:()=>true, isMinimized:()=>false, contentView:{children:[a]} },
  };
  const sender = {};
  const authorize = e => { assert.equal(e, sender); return st; };
  const windows = new Map([[st.id, st]]);
  vm.runInNewContext(source.slice(start, end) + source.slice(visibility, next), {
    ipcMain:{handle:(name, callback)=>receivers.set(name, callback)}, windows, snipState:new Map(),
    tabReadDocumentEpoch:epoch, parityShell:authorize, optionsMenuShell:authorize,
    closeOptionsMenu(){}, layout(){ effects.push('layout'); st.win.contentView.children = st.commandPaletteOpen ? [] : [st.tabs.get(st.active).view]; },
    focusWorkspaceTab(target, id) {
      if (!target.tabs.has(id)) return false;
      target.active = id;
      target.win.contentView.children = [target.tabs.get(id).view];
      return true;
    }, focusWindow(){ effects.push('window'); return true; },
  });
  return {
    st, a, b, original, epoch, effects, windows,
    blur:()=>{windowFocused=false;}, relinquish:()=>{shellFocused=false;},
    pending:()=>{st.commandPalettePending={invocation:7,wc:original,tabId:'a',workspace:'main',epoch:4};},
    visibility:(...args)=>receivers.get('dex:command-palette-visible')(sender, ...args),
    choose:(winId,id)=>receivers.get('dex:focus-search-tab')(sender, winId, id),
  };
}

test('Tab Search cancellation restores only the captured page after reattachment, once', () => {
  const f=paletteFixture();
  f.pending();
  assert.equal(f.visibility(true,7),true);
  assert.deepEqual(f.st.win.contentView.children,[]);
  assert.equal(f.visibility(false,true),true);
  assert.deepEqual(f.effects,['layout','layout','original']);
  f.visibility(false,true);
  assert.deepEqual(f.effects,['layout','layout','original']);
});

test('Tab Search never returns stale, replaced, absent or background page focus', () => {
  for (const [name, change, invocation] of [
    ['shell opener',()=>{},undefined],
    ['stale shortcut',()=>{},8],
    ['replacement document',f=>f.epoch.set(f.original,5),7],
    ['different workspace',f=>{f.st.activeWorkspace='elsewhere';},7],
    ['different tab',f=>{f.st.active='b';},7],
    ['different view',f=>{f.st.tabs.set('a',{view:f.b});},7],
    ['next window',f=>f.blur(),7],
    ['new owner',f=>f.relinquish(),7],
    ['unpresented view',f=>{f.a.getVisible=()=>false;},7],
  ]) {
    const f=paletteFixture(); f.pending(); f.visibility(true,invocation); change(f); f.visibility(false,true);
    assert.deepEqual(f.effects,['layout','layout'],name);
    assert.equal(f.st.commandPaletteInvoker,null,name);
  }
});

test('a selected result claims the destination, never the cancel return path', () => {
  const f=paletteFixture(); f.pending(); f.visibility(true,7); f.visibility(false);
  assert.equal(f.choose(f.st.id,'b'),true);
  assert.equal(f.st.active,'b');
  assert.deepEqual(f.effects,['layout','layout','window','destination']);
  assert.throws(()=>f.choose(f.st.id,'retired-result'),/no longer open/);
  f.windows.set('foreign',{...f.st,id:'foreign',accountId:'another-account'});
  assert.throws(()=>f.choose('foreign','a'),/no longer open/);
  assert.deepEqual(f.effects,['layout','layout','window','destination']);
});

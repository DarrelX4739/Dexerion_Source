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

function drawerFixture(shell, ranking, source) {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(`<!doctype html><button id="rail-tab-search">Tab search</button><button id="opener">Menu</button>
    <dialog id="workspace-dialog"></dialog><dialog id="command-dialog"><label id="command-label"></label>
    <input id="command-query"><div id="command-results"></div></dialog><div id="browser-command-status"></div>`,
  {url:'https://fixture.invalid/',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,d=w.document,dialog=d.querySelector('#command-dialog'),input=d.querySelector('#command-query');
  const calls=[],pending=[];let parses=0;
  const NativeURL=w.URL;
  w.URL=class extends NativeURL {constructor(value,...rest){parses++;super(value,...rest);}};
  w.HTMLElement.prototype.scrollIntoView=function(){};
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new w.Event('close'));};
  w.source=source;
  w.dexerion={invoke(name,...args){
    calls.push([name,...args]);
    if(name==='dex:search-open-tabs')return new Promise(resolve=>pending.push(resolve));
    return Promise.resolve(true);
  }};
  w.eval(ranking);
  const start=shell.indexOf("const commandDialog = $('#command-dialog');");
  const cut=shell.indexOf('function cycleTab(',start), end=cut<0?shell.length:cut;
  if(start<0||end<start)throw Error('Missing drawer entry points');
  w.eval(`let S=window.source;const $=s=>document.querySelector(s);
  const workspaceDialog=$('#workspace-dialog'), closeMenu=()=>{};
  const commandPaletteMenuMarkup='<button class="mitem" data-m="new-tab"><span class="tx">New tab</span><kbd>Ctrl+T</kbd></button>';
  `+shell.slice(start,end)+`\nwindow.menuFixture = menuAction;
  window.setSourceFixture = value=>{S=value;};`);
  const key=(key,props={})=>input.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...props}));
  const set=(value)=>{input.value=value;input.dispatchEvent(new w.Event('input',{bubbles:true}));};
  const labels=()=>Array.from(d.querySelectorAll('#command-results button'),b=>({
    key:b.id,title:b.querySelector('span').textContent,meta:b.querySelector('small').textContent,active:b.getAttribute('aria-selected'),
  }));
  return {w,d,input,dialog,calls,pending,key,set,labels,parses:()=>parses,
    openTabSearch(){d.querySelector('#rail-tab-search').click();},
    openPalette(invocation){w.menuFixture('command-palette',invocation);},
    close(){dialog.close();},
    setState(value){w.setSourceFixture(value);},
    release(){dom.window.close();},
  };
}

test('both drawers prepare only their current tab snapshot and preserve keyboard ownership', async t=>{
  const shell=fs.readFileSync(require.resolve('../../code/src/renderer/shell.js'),'utf8');
  const ranking=fs.readFileSync(require.resolve('../../code/src/renderer/command-search.js'),'utf8');
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const seed={winId:'here',active:'seed',tabs:[{id:'seed',title:'Seed',url:'https://seed.fixture.invalid/'}]};
  const rows=[
    {winId:'other',id:'a',title:'Docs',url:'https://www.docs.fixture.invalid/alpha',workspaceName:'Research'},
    {winId:'here',id:'b',title:'Docs',url:'https://wiki.fixture.invalid/beta',workspaceName:'Work'},
    {winId:'here',id:'c',title:'Shallow',url:'data:text/plain,fixture'},
  ];
  const repeated=[];
  for(const tabsOnly of [true,false]){
    const f=drawerFixture(shell,ranking,seed);
    t.after(()=>f.release());
    const opener=f.d.querySelector('#opener');
    opener.focus();
    if(tabsOnly)f.openTabSearch();else f.openPalette(77);
    assert.equal(f.d.activeElement,f.input);
    f.input.dispatchEvent(new f.w.Event('compositionstart'));
    f.set('ＤＯＣＳ'); f.key('Enter',{isComposing:true});
    f.pending.shift()(rows); await tick();
    assert.equal(f.dialog.open,true);
    assert.ok(f.labels().some(row=>row.title==='Seed'));
    f.input.dispatchEvent(new f.w.Event('compositionend'));
    assert.deepEqual(f.labels().map(row=>row.title),['Docs','Docs']);
    assert.equal(f.labels()[0].meta,'Other window · Research · https://www.docs.fixture.invalid/alpha');

    const before=f.parses();
    f.set('  other window   research  ');
    assert.equal(f.labels().length,1);
    f.set('data:text/plain');
    assert.deepEqual(f.labels().map(row=>row.title),['Shallow']);
    f.set('ＤＯＣＳ');
    repeated.push(f.parses()-before);

    f.setState({...seed,winId:'other'});
    f.set('docs');
    assert.equal(f.labels()[0].meta,'Research · https://www.docs.fixture.invalid/alpha');
    f.setState(seed);
    f.set('docs');

    if(tabsOnly){
      f.key('ArrowDown');
      assert.equal(f.input.getAttribute('aria-activedescendant'),'command-option-1');
      f.key('Enter'); await tick();
      assert.deepEqual(f.calls.slice(-2),[['dex:command-palette-visible',false],['dex:focus-search-tab','here','b']]);
    }else{
      f.set('new tab');
      f.key('Enter'); await tick();
      assert.deepEqual(f.calls.slice(-2),[['dex:command-palette-visible',false],['dex:new-tab','dexerion://newtab',false]]);
      assert.ok(f.calls.some(call=>call[0]==='dex:command-palette-visible'&&call[1]===true&&call[2]===77));
    }

    opener.focus();
    f.openPalette();
    const superseded=f.pending.shift();
    f.key('Escape');
    assert.equal(f.d.activeElement,opener);
    f.openPalette();
    const owned=f.pending.shift();
    superseded([{id:'old',winId:'old',title:'Retired snapshot',url:'https://old.fixture.invalid/'}]);
    await tick();
    assert.ok(!f.labels().some(row=>row.title==='Retired snapshot'));
    owned(rows); await tick();
    f.set('docs');
    assert.deepEqual(f.labels().map(row=>row.title),['Docs','Docs']);
  }
  assert.deepEqual(repeated,[0,0],'unchanged drawer snapshots must not reparse URLs on input');
});

test('prepared command ranking preserves cap, scores and stable tied rows',()=>{
  const {compile}=require('../../code/src/renderer/command-search');
  const snapshots=Array.from({length:100},(_,id)=>({key:id,title:id%2?'ＤＯＣＳ':'Docs',domain:'memo.invalid',meta:'Research',aliases:'inspect'}));
  const search=compile(snapshots);
  for(const input of ['','ＤＯＣＳ','memo','Research docs','inspect','no matches']){
    assert.deepEqual(search(input),rank(snapshots,input));
    assert.deepEqual(search(input,1),rank(snapshots,input,1));
  }
  assert.equal(search('docs').length,80);
});

'use strict';
// Run with node --test. Only the dialog focus lifecycle and IPC are simulated.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const read = file => fs.readFileSync(path.join(__dirname, '../../code', file), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const folder = {id:'dest', root:'bar', name:'Destination'};
const item = {id:'a', url:'https://example.test/a'};
const moved = {...item, tabFolderId:folder.id};
const state = (bar=[], other=[item], tabFolders=[folder]) => ({bookmarks:{roots:{bar,other},tabFolders}});
const created = () => state([], [item], [folder, {id:'new',name:'New'}]);

async function save(t, mode='create', chosen, {early=false,initial=state(),prior=null}={}) {
  const {window} = new JSDOM(read('src/renderer/pages/bookmarks.html'), {runScripts:'outside-only'});
  t.after(() => window.close());
  const {document:d} = window;
  const q = selector => d.querySelector(selector);
  const dialog = q('dialog'), submit = q('#folder-submit'), cancel = q('#folder-cancel');
  let opener, notify, acknowledge, removeAck, hold = false;
  dialog.showModal = () => { opener = d.activeElement; dialog.open = true; };
  dialog.close = () => {
    if (!opener.isConnected && early !== 'field') d.activeElement.blur();
    dialog.open = false;
    if (opener.isConnected) opener.focus();
    dialog.dispatchEvent(new window.Event('close'));
  };
  d.hasFocus = () => true; // JSDOM conflates body focus with window blur.
  const reads = [], writes = [];
  window.dexerion = {
    on(channel, fn) { if (channel === 'dex:bookmarks-changed') notify = fn; },
    invoke(channel, ...args) {
      if (channel !== 'dex:get-state') {
        writes.push([channel,...args]);
        if (channel === 'dex:bookmark-entry-remove') return new Promise(resolve => { removeAck = resolve; });
        if (early) {
          notify();
          return new Promise(resolve => { acknowledge = resolve; });
        }
        return Promise.resolve(mode === 'bookmark' ? true : {id:mode === 'create' ? 'new' : folder.id});
      }
      if (!hold) return Promise.resolve(initial);
      return new Promise((resolve,reject) => reads.push({resolve,reject}));
    },
  };
  for (const asset of ['page-theme.js','bookmark-tree.js']) window.eval(read('assets/'+asset));
  window.eval(q('script:not([src])').textContent);
  await flush();
  hold = true;
  let button = q({create:'#bookmark-folder-new',update:'details button',bookmark:'[data-bookmark-action="organize"]'}[mode]);
  if (prior && prior !== 'detach') {
    const remove = q('[data-bookmark-action="remove"]');
    remove.focus();
    remove.click();
    assert.equal(writes.length,1);
    assert.equal(writes[0][0],'dex:bookmark-entry-remove');
  }
  button.focus();
  button.click();
  if (removeAck) {
    // Remove publishes to the origin before resolving. Render that read and
    // the post-ack read with Edit still open, then submit the separate edit.
    initial = state([],[]);
    notify();
    reads.shift().resolve(initial);
    await flush();
    assert.ok(!button.isConnected && dialog.open && d.activeElement === q('#folder-name'));
    removeAck(true);
    await flush();
    reads.shift().resolve(initial);
    await flush();
    assert.ok(dialog.open && d.activeElement === q('#folder-name') && !submit.disabled);
    assert.equal(writes.length,1);
    writes.shift();
    if (prior === 'blur') window.dispatchEvent(new window.Event('blur'));
  }
  if (prior === 'reopen') {
    cancel.click();
    button = q('details button');
    button.focus();
    button.click();
  }
  if (prior === 'detach' || prior === 'reopen') button.remove();
  q('#folder-name').value = 'New';
  if (chosen) q('#folder-destination').value = chosen;
  if (early === 'submit') {
    submit.focus();
    Object.defineProperty(submit,'disabled',{
      get() { return this.hasAttribute('disabled'); },
      set(value) { if (value) this.blur(); this.toggleAttribute('disabled',value); },
    });
  }
  submit.click();
  submit.click();
  await flush();
  if (early) {
    const active = d.activeElement;
    assert.ok(dialog.open && submit.disabled && cancel.disabled);
    assert.ok(early === 'submit' ? active === d.body : dialog.contains(active));
    assert.equal(reads.length,1);
    reads.shift().resolve(mode === 'bookmark' ? state([moved],[]) : initial);
    await flush();
    assert.ok(!button.isConnected && dialog.open && d.activeElement === active);
    if (typeof early === 'function') early(window);
    acknowledge(mode === 'bookmark' ? true : {id:folder.id});
    await flush();
  }
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], mode === 'bookmark' ? 'dex:bookmark-move' : 'dex:bookmark-folder-edit');
  if (chosen) assert.equal(writes[0][2], chosen);
  assert.equal(reads.length, 1);
  assert.ok(!dialog.open && submit.disabled && cancel.disabled);
  if (early === 'field') assert.ok(dialog.contains(d.activeElement));
  else assert.ok(d.activeElement === (early ? d.body : button));
  assert.equal(q('#bookmarks-organizer-status').textContent,
    {create:'Folder created.',update:'Folder saved.',bookmark:'Bookmark moved.'}[mode]);
  async function finish(result=created()) {
    reads[0].resolve(result);
    await flush();
    assert.equal(writes.length, 1);
    assert.ok(!submit.disabled && !cancel.disabled);
    assert.ok(q('#folder-editor-error').hidden);
  }
  return {window,d,q,reads,writes,notify,button,finish};
}

test('New folder preserves onward focus on Export HTML', async t => {
  const {d,q,finish} = await save(t);
  q('#bookmark-export').focus();
  await finish();
  assert.equal(d.activeElement.id, 'bookmark-export');
});

for (const [mode,id] of [['create','new'],['update','dest']]) {
  test(mode+' focuses the refreshed summary', async t => {
    const {d,q,button,finish} = await save(t,mode);
    await finish();
    if (mode === 'update') assert.ok(!button.isConnected);
    assert.ok(d.activeElement === q('[data-folder="'+id+'"] summary'));
  });
}

test('move matches URL, folder and root even with repeated IDs', async t => {
  const {d,q,finish} = await save(t,'bookmark','dest');
  await finish(state([item,{...moved,url:'https://example.test/b'},moved]));
  assert.ok(d.activeElement === q('details [data-bookmark]:last-child .bookmark-link'));
});

test('move to a system root restores the open control', async t => {
  const {d,q,finish} = await save(t,'bookmark','bar');
  await finish(state([item],[]));
  assert.ok(d.activeElement === q('#bar .bookmark-link'));
});

for (const [name,act] of [
  ['removed control', f => f.q('details button').focus()],
  ['detached opener', f => f.button.remove()],
  ['replacement host', f => f.q('#bar').replaceWith(f.q('#bar').cloneNode())],
  ['blur and return', f => { f.q('#bookmark-export').focus(); f.button.focus(); }],
  ['window blur', f => f.window.dispatchEvent(new f.window.Event('blur'))],
  ['closed window', f => { f.window.closed = true; }],
  ['new editor', f => f.button.click()],
  ['new editor closed', f => { f.button.click(); f.q('dialog').close(); }],
]) {
  test('no transfer after '+name, async t => {
    const f = await save(t);
    act(f);
    const active = f.d.activeElement;
    await f.finish();
    assert.ok(f.d.activeElement === (active.isConnected ? active : f.d.body));
  });
}

test('onward row action keeps its own refresh behavior', async t => {
  const {d,q,finish} = await save(t);
  const selector = '[data-bookmark-action="remove"]';
  q(selector).focus();
  await finish();
  assert.ok(d.activeElement === q(selector));
});

for (const [name,result] of [
  ['missing',state([item],[])],
  ['ambiguous',state([moved,moved],[])],
  ['wrong root',state([],[moved])],
  ['missing folder',state([moved],[],[])],
  ['folded',state([moved],[])],
]) {
  test('no move focus for '+name+' destination', async t => {
    const {d,q,finish} = await save(t,'bookmark','dest');
    if (name === 'folded') q('details').open = false;
    await finish(result);
    assert.ok(d.activeElement === d.body);
  });
}

test('a superseding read wins even if it also includes the folder', async t => {
  const {notify,reads,d,button,finish} = await save(t);
  notify();
  reads[1].resolve(created());
  await flush();
  await finish();
  assert.ok(d.activeElement === button);
});

test('failed edit refresh leaves Retry usable without another write', async t => {
  const {d,q,button,reads,writes,finish} = await save(t,'update');
  reads[0].reject(Error('read failed'));
  await finish();
  assert.ok(d.activeElement === button);
  const retry = q('#bookmark-recovery button');
  retry.focus();
  retry.click();
  assert.equal(d.activeElement.id,'bookmark-recovery');
  reads[1].resolve(state());
  await flush();
  assert.equal(d.activeElement.id,'bookmark-bar-heading');
  assert.equal(writes.length,1);
});

for (const [name,result] of [
  ['missing',state()],
  ['ambiguous',state([],[],[{id:'new'},{id:'new'}])],
  ['wrong parent',state([],[],[folder,{id:'new',parentId:'dest'}])],
]) {
  test('no folder focus for '+name+' target', async t => {
    const {d,button,finish} = await save(t);
    await finish(result);
    assert.ok(d.activeElement === button);
  });
}

test('replacing the destination container invalidates focus', async t => {
  const {d,q,button,finish} = await save(t);
  const host = q('#tab-folders');
  host.replaceWith(host.cloneNode());
  await finish();
  assert.ok(d.activeElement === button);
});

test('edit leaves Export HTML focused when its own opener is removed', async t => {
  const {d,q,button,finish} = await save(t,'update');
  q('#bookmark-export').focus();
  await finish();
  assert.ok(!button.isConnected);
  assert.equal(d.activeElement.id,'bookmark-export');
});

for (const [mode,early] of [['update',true],['bookmark',true],['update','field'],['update','submit']]) {
  test(mode+' follows a notification before acknowledgment, focus case '+early, async t => {
    const moving = mode === 'bookmark';
    const f = await save(t,mode,moving ? 'dest' : undefined,{early});
    await f.finish(moving ? state([moved],[]) : state());
    assert.ok(f.d.activeElement === f.q(moving ? 'details .bookmark-link' : 'summary'));
  });
}

for (const [name,act] of [
  ['Export HTML', f => f.q('#bookmark-export').focus()],
  ['removed control', f => f.q('details button').focus()],
  ['new editor', f => f.q('#bookmark-folder-new').click()],
  ['failed read', f => f.reads[0].reject(Error('read failed'))],
  ['newer read', f => { f.notify(); f.reads[1].resolve(state()); }],
  ['window blur before acknowledgment', () => {}],
]) {
  test('early notification yields to '+name, async t => {
    const early = name.startsWith('window') ? w => w.dispatchEvent(new w.Event('blur')) : true;
    const f = await save(t,'update',undefined,{early});
    act(f);
    const active = f.d.activeElement;
    await f.finish(state());
    assert.ok(f.d.activeElement === (active.isConnected ? active : f.d.body));
  });
}

const top = {id:'top',root:'bar'};
const child = {id:'dest',parentId:'top'};
for (const [name,records,valid] of [
  ['valid nested path',[child,top],true],
  ['missing parent',[{...folder,parentId:'gone'}]],
  ['missing grandparent',[child,{...top,parentId:'gone'}]],
  ['duplicate ancestor',[child,top,top]],
  ['duplicate destination',[child,child,top]],
  ['cycle',[{...child,root:'bar'},{...top,parentId:'dest'}]],
  ['changed path',[folder]],
  ['conflicting root',[{...child,root:'other'},top]],
]) {
  test('move destination with '+name, async t => {
    const f = await save(t,'bookmark','dest',{initial:state([], [item], [child,top])});
    await f.finish(state([moved],[],records));
    assert.ok(f.d.activeElement === (valid ? f.q('details .bookmark-link') : f.d.body));
  });
}

for (const [prior,early,onward] of [
  ['remove',true,false], ['remove','field',false], ['remove',true,true],
  ['blur',true,false], ['detach',true,false], ['reopen',true,false],
]) {
  test('before Edit submit: '+prior+', close case '+early+', Export '+onward, async t => {
    const f = await save(t,'update',undefined,{early,prior});
    if (onward) f.q('#bookmark-export').focus();
    await f.finish(state([],[]));
    const expected = onward ? f.q('#bookmark-export') : prior === 'remove' ? f.q('summary') : f.d.body;
    assert.ok(f.d.activeElement === expected);
  });
}


async function folderEdits(t, {lag = false} = {}) {
  const {editBookmarkFolder} = require('../../code/src/main/browser-parity');
  let bookmarks = {
    roots: {bar:[],other:[]},
    tabFolders: [
      {id:'source',name:'Initial name',parentId:null,kind:'custom'},
      {id:'first',name:'First destination',parentId:null,kind:'custom'},
      {id:'second',name:'Second destination',parentId:null,kind:'custom'},
    ],
  };
  const observers = [], changes = [];
  let fail = false;
  const make = () => {
    const {window} = new JSDOM(read('src/renderer/pages/bookmarks.html'), {runScripts:'outside-only'});
    t.after(() => window.close());
    const {document:d} = window;
    const q = selector => d.querySelector(selector), dialog = q('dialog');
    d.hasFocus = () => true;
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new window.Event('close')); };
    window.dexerion = {
      on(channel, notify) { if (channel === 'dex:bookmarks-changed') observers.push(notify); },
      async invoke(channel, change) {
        if (channel === 'dex:get-state') return {bookmarks:structuredClone(bookmarks)};
        assert.equal(channel, 'dex:bookmark-folder-edit');
        const result = editBookmarkFolder(bookmarks, change);
        if (fail) throw Error('Could not save your bookmarks.');
        bookmarks = result.bookmarks;
        changes.push(change);
        if (!lag) for (const notify of observers) notify();
        return result.folder;
      },
    };
    for (const asset of ['page-theme.js','bookmark-tree.js']) window.eval(read('assets/'+asset));
    window.eval(q('script:not([src])').textContent);
    const name = q('#folder-name'), destination = q('#folder-destination');
    return {
      dialog, name, destination, error:q('#folder-editor-error'),
      open() { q('[data-folder=source] .folder-actions button').click(); },
      async save({rename,move} = {}) {
        if (rename !== undefined) name.value = rename;
        if (move !== undefined) destination.value = move;
        q('#folder-editor-form').dispatchEvent(new window.Event('submit', {cancelable:true}));
        await flush();
      },
    };
  };
  const a = make(), b = make();
  await flush();
  a.open();
  b.open();
  return {a,b,changes,live:() => bookmarks.tabFolders.find(f => f.id === 'source'), failWrites:value => { fail = value; }};
}

for (const [label, before, after, lag] of [
  ['a move preserves a rename, even before a peer receipt', {rename:'Peer rename'}, {move:'first'}, true],
  ['a rename preserves a move', {move:'first'}, {rename:'Peer rename'}, false],
]) {
  test(label, async t => {
    const {a,b,live,changes} = await folderEdits(t, {lag});
    await b.save(before);
    await a.save(after);
    assert.deepEqual([live().name,live().parentId], ['Peer rename','first']);
    assert.equal(changes.length, 2);
    assert.equal(a.dialog.open, false);
  });
}

for (const [label, first, second] of [
  ['rename', {rename:'Peer rename'}, {rename:'My rename', move:'first'}],
  ['move', {move:'second'}, {rename:'My rename', move:'first'}],
]) {
  test('a conflicting '+label+' keeps the editor and saves neither field', async t => {
    const {a,b,live,changes} = await folderEdits(t, {lag:true});
    await b.save(first);
    const previous = live();
    await a.save(second);
    assert.equal(live(), previous);
    assert.equal(changes.length, 1);
    assert.equal(a.dialog.open, true);
    assert.equal(a.name.value, 'My rename');
    assert.equal(a.destination.value, 'first');
    assert.equal(a.name.ownerDocument.activeElement, a.name);
    assert.equal(a.error.hidden, false);
    assert.match(a.error.textContent, /changed while you were editing/);
  });
}

test('same value converges; ordinary write failure keeps the original edit available for retry', async t => {
  const {a,b,live,changes,failWrites} = await folderEdits(t, {lag:true});
  await b.save({rename:'Same rename'});
  failWrites(true);
  await a.save({rename:'Same rename',move:'first'});
  assert.equal(changes.length, 1);
  assert.equal(live().parentId, null);
  assert.equal(a.dialog.open, true);
  assert.match(a.error.textContent, /Could not save/);
  failWrites(false);
  await a.save();
  assert.deepEqual([live().name,live().parentId], ['Same rename','first']);
});

test('both same-tick save orders compose edits from the same original snapshot', async t => {
  for (const order of [0,1]) {
    const {a,b,live,changes} = await folderEdits(t, {lag:true});
    const actions = [() => a.save({rename:'Concurrent rename'}), () => b.save({move:'second'})];
    await Promise.all([actions[order](),actions[1-order]()]);
    assert.deepEqual([live().name,live().parentId], ['Concurrent rename','second']);
    assert.equal(changes.length, 2);
  }
});

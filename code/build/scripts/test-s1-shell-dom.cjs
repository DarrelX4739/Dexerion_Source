'use strict';

// Executes every shipped shell script in its HTML order. Electron remains the
// authority for native input, bounds, painting, and security; this offline gate
// catches broken markup/handlers and verifies DOM focus + outgoing IPC intent.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.join(__dirname, '../../code/src/renderer');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('native Address accelerator transfers real keyboard ownership before selecting the field', () => {
  const main = path.join(__dirname, '../../code/src/main');
  const menuSource = fs.readFileSync(path.join(main, 'menu.js'), 'utf8');
  const browserSource = fs.readFileSync(path.join(main, 'browser.js'), 'utf8');
  const begin = browserSource.indexOf('  function focusAddressBar(');
  const end = begin < 0 ? -1 : browserSource.indexOf('  // Default-browser /', begin);
  const nativeShellUrl = 'file:///owned-fixture/renderer/shell.html';
  const windows = new Map(), reportOverlayState = new Map(), siteOverlayState = new Map(), snipState = new Map();
  const nativeSteps = [];
  let owner, focused, menu, afterFocus, afterMenuClose;
  const BrowserWindow = { getFocusedWindow: () => owner, getAllWindows: () => [] };
  const pageWithoutQuery = url => String(url || '').split(/[?#]/, 1)[0];
  function windowFixture(id) {
    const shell = {
      mainFrame: { url: nativeShellUrl + '?fixture=yes' },
      isDestroyed: () => false,
      focus() { focused = shell; nativeSteps.push([id, 'transfer']); afterFocus?.(); },
      send(channel, action) { nativeSteps.push([id, channel, action, focused === shell]); },
    };
    const win = {
      webContents: shell, isDestroyed: () => false, isVisible: () => true,
      isMinimized: () => false, isFocused: () => owner === win,
    };
    const st = { id, win };
    windows.set(id, st);
    return st;
  }
  const first = windowFixture(71), second = windowFixture(82);
  const browser = { screenshotModal: win => [...windows.values()].some(st => st.win === win && snipState.has(st.id)) };
  if (begin >= 0 && end > begin) {
    browser.focusAddressBar = vm.runInNewContext(browserSource.slice(begin, end) + '\nfocusAddressBar', {
      BrowserWindow, windows, nativeShellUrl, pageWithoutQuery, reportOverlayState, siteOverlayState, snipState,
      closeOptionsMenu(st) {
        if (st.optionsMenu) { st.optionsMenu = null; nativeSteps.push([st.id, 'close-menu']); afterMenuClose?.(); }
      },
      syncArtifactPreviewCoverage(st) { st.artifactFocusPending = null; nativeSteps.push([st.id, 'publish-coverage']); },
    });
  }
  const module = { exports: {} };
  vm.runInNewContext(menuSource, {
    module, process: { platform: 'linux' },
    require(name) {
      assert.equal(name, 'electron');
      return { app: { on() {} }, BrowserWindow,
        Menu: { buildFromTemplate(items) { return items; }, setApplicationMenu(items) { menu = items; } } };
    },
  });
  module.exports.buildAppMenu({ browser });
  const shortcut = menu.flatMap(group => group.submenu).find(item => item.label === 'Focus address bar');
  assert.equal(shortcut.accelerator, 'CmdOrCtrl+L');
  const press = (st, child) => {
    owner = st.win; focused = child; nativeSteps.length = 0;
    shortcut.click(shortcut, st.win, {});
  };
  for (const source of ['page', 'report', 'website']) {
    const view = { webContents: {} };
    reportOverlayState.clear(); siteOverlayState.clear();
    if (source === 'report') reportOverlayState.set(first.id, { view });
    if (source === 'website') siteOverlayState.set(first.id, { view });
    press(first, view.webContents);
    assert.equal(focused, first.win.webContents, source + ': a caret alone is not native keyboard ownership');
    assert.deepEqual(nativeSteps, [[71, 'transfer'], [71, 'dex:menu', 'focus-url', true]], source);
  }
  press(second, {});
  assert.deepEqual(nativeSteps, [[82, 'transfer'], [82, 'dex:menu', 'focus-url', true]]);
  // A pending resize handoff must not reclaim the keyboard from this explicit
  // action. The coverage still gets published before moving to Address.
  first.artifactFocusPending = {};
  first.optionsMenu = {};
  press(first, {});
  assert.equal(first.artifactFocusPending, null);
  assert.equal(first.optionsMenu, null);
  assert.deepEqual(nativeSteps, [[71, 'close-menu'], [71, 'publish-coverage'],
    [71, 'transfer'], [71, 'dex:menu', 'focus-url', true]]);
  reportOverlayState.clear(); siteOverlayState.clear();
  for (const flag of ['preview', 'htmlFullscreen', 'commandPaletteOpen']) {
    first[flag] = true;
    press(first, {});
    assert.deepEqual(nativeSteps, [], flag);
    first[flag] = false;
  }
  snipState.set(first.id, {});
  press(first, {});
  assert.deepEqual(nativeSteps, []);
  snipState.clear();
  siteOverlayState.set(first.id, { fullscreen: true });
  press(first, {});
  assert.deepEqual(nativeSteps, []);
  siteOverlayState.clear();
  first.win.isMinimized = () => true;
  press(first, {});
  assert.deepEqual(nativeSteps, []);
  first.win.isMinimized = () => false;
  first.win.webContents.mainFrame = { url: 'https://not-the-registered-shell.invalid' };
  press(first, {});
  assert.deepEqual(nativeSteps, []);
  first.win.webContents.mainFrame = { url: nativeShellUrl };
  const unregistered = { win: { ...first.win } };
  press(unregistered, {});
  assert.deepEqual(nativeSteps, [], 'another surface must not fall back to a registered browser');
  first.optionsMenu = {};
  afterMenuClose = () => { first.win.webContents.mainFrame.url = 'https://not-the-registered-shell.invalid'; };
  press(first, {});
  assert.deepEqual(nativeSteps, [[71, 'close-menu']], 'same-frame navigation must not move keyboard ownership');
  afterMenuClose = null;
  first.win.webContents.mainFrame.url = nativeShellUrl;
  afterFocus = () => { owner = second.win; };
  press(first, {});
  assert.deepEqual(nativeSteps, [[71, 'transfer']], 'a focus change must not send to the departed window');
});

function task(id) {
  return { id, title:'Task '+id, notes:'', priority:'medium', done:false, dueMs:2e12, hasTime:false };
}
async function shell(t, railMode = 'expanded', gate = null, {listGate, tasks} = {}) {
  const errors = [], calls = [], listeners = new Map();
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'shell.html'), 'utf8'), {
    url:'https://shell.example/shell.html', runScripts:'outside-only', pretendToBeVisual:true,
    virtualConsole:new VirtualConsole().on('jsdomError', e => errors.push(e.cause?.message || e.message))
      .on('warn', message => errors.push(message)),
  });
  t.after(() => dom.window.close());
  const w = dom.window, doc = w.document;
  const $ = selector => doc.querySelector(selector);
  const state = {winId:1, active:'one', activeWorkspace:'main', workspaces:[{id:'main',name:'Main'},{id:'work',name:'Work'}],
    tabs:[{id:'one',url:'https://alpha.example/',title:'Alpha'},{id:'two',url:'https://beta.example/',title:'Beta'}],
    groups:[],split:null,bookmarks:{roots:{bar:[{title:'Alpha',url:'https://alpha.example/'},
      {title:'Filed page',url:'https://filed.example/',tabFolderId:'folder'}],other:[]},
      tabFolders:[{id:'folder',root:'bar',parentId:null,name:'Research'}]},bookmarksBar:true,
    account:{id:'default',name:'Personal'},accounts:[],ui:{theme:'dark',fontSize:'medium'},extensions:[],downloads:[],
    pomodoro:{running:false,phase:'idle',workMin:25,breakMin:5,remainMs:1500000,volume:40,sound:'off',blocklist:[]},
    tasks:tasks || [task('A'),task('B'),task('C'),task('D')],
  };
  const on = (key, fn) => {
    const list = listeners.get(key) || []; list.push(fn); listeners.set(key,list);
    return () => list.splice(list.indexOf(fn),1);
  };
  const emit = (key, ...values) => { for (const fn of listeners.get(key) || []) fn(...structuredClone(values)); };
  // Focused caller-owned snapshot for observing this array's find predicates.
  const emitOwnedState = snapshot => { for (const fn of listeners.get('dex:state') || []) fn(snapshot); };
  w.dexerion = {on,onRendererEvent:on,send:(...a) => calls.push(a),invoke:async (key,...args) => {
    calls.push([key,...args]);
    if (key === 'dex:get-state') {
      const snapshot = structuredClone(state);
      if (gate) await gate;
      return snapshot;
    }
    if (key === 'dex:tasks-list') {
      const list = structuredClone(state.tasks);
      if (listGate) await listGate;
      return list;
    }
    if (key === 'dex:quick-notes' && args[0]==='read') return '';
    if (key === 'dex:ai-status') return {hasKey:false};
    if (key === 'dex:tab-pin') return true;
    return null;
  }};
  w.localStorage.setItem('dexerion.tabSidebar.v1', JSON.stringify({railMode}));
  // Only browser APIs absent from jsdom. No remote requests, layout oracle, timer or focus mocks.
  w.matchMedia = () => ({matches:false,addEventListener(){},removeEventListener(){}});
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLDialogElement.prototype.showModal = function() { this.open = true; };
  w.HTMLDialogElement.prototype.close = function() { this.open = false; this.dispatchEvent(new w.Event('close')); };
  const overlay = Object.assign(new w.EventTarget(), {visible:true, getTitlebarAreaRect:() => ({x:0,height:40})});
  Object.defineProperty(w.navigator,'windowControlsOverlay',{value:overlay});
  for (const script of doc.querySelectorAll('script[src]')) {
    const filename = path.resolve(root, script.getAttribute('src'));
    vm.runInContext(fs.readFileSync(filename, 'utf8'), dom.getInternalVMContext(), {filename});
  }
  await tick();
  assert.deepEqual(errors, []);
  t.after(() => assert.deepEqual(errors, []));
  return {w, doc, $, state, calls, emit, emitOwnedState, overlay};
}

test('a second legitimate Address shortcut may regain the field within the menu dedupe interval', async t => {
  const {w, doc, $, calls, emit} = await shell(t);
  const address = $('#omnibox'), chat = $('#ai-input');
  let now = 1000;
  w.Date.now = () => now;
  const selected = () => {
    assert.equal(doc.activeElement, address);
    assert.ok(address.value.length > 0);
    assert.equal(address.selectionStart, 0);
    assert.equal(address.selectionEnd, address.value.length);
  };
  emit('dex:menu', 'focus-url');
  selected();

  // A user can leave Address and make a new request well before duplicate
  // non-idempotent menu deliveries stop being suppressed.
  emit('dex:ai-open');
  await tick();
  chat.value = 'Preserved draft';
  assert.equal(doc.activeElement, chat);
  now = 1040;
  emit('dex:menu', 'focus-url');
  selected();
  assert.equal(chat.value, 'Preserved draft');

  // Ctrl+L also reselects when the caret is already in the address.
  address.setSelectionRange(3, 3);
  now = 1080;
  address.dispatchEvent(new w.KeyboardEvent('keydown',{key:'l',ctrlKey:true,bubbles:true,cancelable:true}));
  selected();

  // The dedupe remains in force for actual side effects.
  now = 1120;
  emit('dex:menu', 'new-tab');
  now = 1160;
  emit('dex:menu', 'new-tab');
  assert.deepEqual(calls.filter(([id]) => id === 'dex:new-tab'), [['dex:new-tab','dexerion://newtab',false]]);
});

test('Dexi header closes through its own control and gives keyboard focus back to the launcher', async t => {
  const {doc,$,calls,emit} = await shell(t);
  const panel = $('#ai-sidebar');
  const close = $('#ai-sidebar-close');
  const toolbar = $('#ai-btn');
  const input = $('#ai-input');
  assert.equal(close.type, 'button');
  assert.equal(close.getAttribute('aria-label'), 'Close Dexi sidebar');
  assert.equal(doc.querySelector('.ai-taskbar').lastElementChild, close);
  assert.equal(panel.hidden, true);

  emit('dex:ai-open');
  await tick();
  assert.equal(panel.hidden, false);
  input.value = 'An unsent draft';
  $('#ai-more').click();
  assert.equal($('#ai-more-menu').hidden, false);
  close.focus();
  assert.equal(doc.activeElement, close);
  close.click();
  assert.equal(panel.hidden, true);
  assert.equal($('#ai-more-menu').hidden, true);
  assert.equal(doc.activeElement, toolbar);
  assert.deepEqual(calls.filter(([key]) => key === 'dex:ai-sidebar'), [['dex:ai-sidebar', false]]);

  emit('dex:ai-open');
  await tick();
  assert.equal(panel.hidden, false);
  assert.equal(doc.activeElement, input);
  assert.equal(input.value, 'An unsent draft');
});

test('the integrated shell boots, keeps sidebar task keyboard focus and dispatches native timer actions', async t => {
  const {w,doc,$,state,calls,emit} = await shell(t);
  assert.equal(doc.title,'Alpha — Dexerion');
  assert.equal(doc.documentElement.dataset.textSize, 'medium');
  assert.equal(doc.querySelectorAll('.tab').length, 2);
  assert.deepEqual({...w.DexSidebarToolSettings.read()}, {tasks:'inline',timer:'inline'});
  assert.equal($('#rail-tasks').hidden,true);
  assert.equal($('#rail-timer').hidden,true);
  $('[data-tool-id="tasks"]').click();
  await tick();
  const first = $('#tk-peek .tk-box');
  first.focus();
  assert.equal(doc.activeElement,first);
  state.tabs[0].title = 'Changed by the page';
  emit('dex:state',state);
  assert.equal(doc.activeElement,first);
  assert.equal($('#tk-peek .tk-box'),first);
  first.click();
  assert.deepEqual(calls.at(-1), ['dex:tasks-toggle','A',true]);
  state.tasks[0].title = 'Task A renamed';
  emit('dex:tasks-updated',state.tasks);
  assert.equal(doc.activeElement.getAttribute('aria-label'),'Mark done: Task A renamed');
  state.tasks.shift();
  emit('dex:tasks-updated',state.tasks);
  assert.equal(doc.activeElement.getAttribute('aria-label'),'Mark done: Task B');
  $('#tk-add-toggle').click();
  assert.equal(doc.activeElement,$('#tk-title'));
  $('#tk-title').value = 'My draft';
  emit('dex:state',state);
  assert.equal(doc.activeElement,$('#tk-title'));
  assert.equal($('#tk-title').value,'My draft');
  $('[data-tool-id="timer"]').click();
  await tick();
  assert.equal($('#rt-toggle').getAttribute('aria-label'),'Start focus timer');
  $('#rt-toggle').click();
  assert.deepEqual(calls.at(-1), ['dex:pomo-toggle']);
  emit('dex:pomodoro',{...state.pomodoro,running:true,phase:'work',remainMs:89000});
  assert.equal($('#rt-time').textContent,'01:29');
  assert.equal($('#rt-toggle').getAttribute('aria-label'),'Pause focus timer');
});

test('bookmarks, workspace, split focus, window captions and compact tool dismissal retain their routes', async t => {
  const {w,doc,$,state,calls,emit,overlay} = await shell(t, 'compact');
  // Preserve the S-Release hierarchy: tabs first; Beta-only controls remain
  // keyboard-reachable in logical order, without duplicate tool instances.
  assert.ok($('#tabs').compareDocumentPosition($('#rail-head')) & w.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal($('#workspace-btn').closest('[role="group"]').getAttribute('aria-label'),'Sidebar controls');
  assert.equal($('#rail-head').lastElementChild,$('#workspace-btn'));
  assert.equal($('#rail-head').nextElementSibling,$('#tab-bulk'));
  assert.equal($('#omnibox').closest('.location-field'), $('#lock').parentElement);
  const link = $('#bookmarkbar a'), folder = $('#bookmarkbar .bookmarkbar-folder');
  assert.equal(link.getAttribute('role'),'link');
  assert.equal(link.tabIndex,0);
  assert.deepEqual(Array.from($('#bookmarkbar').children, el => el.textContent), ['Alpha','Research']);
  link.focus();
  link.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  assert.deepEqual(calls.at(-1), ['dex:navigate','one','https://alpha.example/']);
  folder.click();
  assert.deepEqual(calls.at(-1), ['dex:new-tab','dexerion://bookmarks#folder=folder',false]);
  $('#workspace-btn').click();
  assert.equal($('#workspace-dialog').open,true);
  assert.equal(doc.activeElement.textContent,'Main');
  $('#workspace-close').click();
  assert.equal(doc.activeElement,$('#workspace-btn'));
  state.split = ['one','two'];state.active = 'two';
  emit('dex:state',state);
  assert.equal($('#split-exit').getAttribute('aria-label'),'Exit split view (right pane focused)');
  $('#split-exit').click();
  assert.deepEqual(calls.at(-1), ['dex:split-exit']);
  assert.equal(doc.documentElement.hasAttribute('data-window-overlay'),true);
  overlay.getTitlebarAreaRect = () => ({x:130,height:40});
  overlay.dispatchEvent(new w.Event('geometrychange'));
  assert.equal(doc.documentElement.hasAttribute('data-window-caption-left'),true);
  emit('dex:window-fullscreen',true);
  assert.equal(doc.documentElement.hasAttribute('data-window-overlay'),false);
  assert.equal($('#rail-settings-btn').getAttribute('aria-label'),'Tab sidebar settings');
  assert.equal($('[data-tool-id="tasks"]'),null);
  const open = $('#tm-open');
  open.click();
  assert.equal($('#sidebar-tool-popup').hidden,false);
  assert.equal(doc.activeElement,$('#sidebar-tool-close'));
  doc.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal($('#sidebar-tool-popup').hidden,true);
  assert.equal(doc.activeElement,$('#tm-open'));
});

const taskIds = doc => Array.from(doc.querySelectorAll('#tk-list .tk-row'), row => row.dataset.taskId);

for (const pending of ['dex:tasks-list', 'dex:get-state', 'dragend']) {
  test('direct task update survives ' + pending, async t => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const {w,doc,emit} = await shell(t, 'expanded', pending === 'dex:get-state' ? gate : null,
      {tasks:[task('A')],listGate:pending === 'dex:tasks-list' ? gate : null});
    doc.querySelector('[data-tool-id="tasks"]').click();
    emit('dex:tasks-updated', [task('A'),task('peer')]);
    const ids = taskIds(doc);
    assert.deepEqual(ids, ['A','peer']);
    release();
    await tick();
    if (pending === 'dragend') doc.dispatchEvent(new w.Event('dragend'));
    assert.deepEqual(taskIds(doc), ids);
  });
}

for (const scenario of ['peer','removed','early','interrupted','offline','detached','sync']) {
  test('task Add with ' + scenario + ' snapshot', async t => {
    const {w,doc,$,emit,state} = await shell(t, 'expanded', null, {tasks:[task('A')]});
    const saved = [task('A'),task('saved')], both = [...saved,task('peer')];
    const original = w.dexerion.invoke;
    let reply, reconcile, reads = 0;
    w.dexerion.invoke = (ch,...args) => {
      if (ch === 'dex:tasks-add') return scenario === 'sync' ? saved : new Promise(r => { reply = r; });
      if (ch === 'dex:tasks-list') {
        reads++;
        if (scenario === 'offline') return Promise.reject(new Error('offline'));
        return new Promise(r => { reconcile = r; });
      }
      return original(ch,...args);
    };
    $('[data-tool-id="tasks"]').click();
    $('#tk-add-toggle').click();
    const title = $('#tk-title');
    title.value = 'Task saved';
    $('#tk-date').value = '2031-02-02';
    $('#tk-form').dispatchEvent(new w.Event('submit',{cancelable:true}));
    title.value = 'Next draft';
    const early = [task('A'),task('peer')];
    if (scenario !== 'sync') {
      emit('dex:tasks-updated', scenario === 'peer' || scenario === 'removed' ? both : early);
      if (scenario === 'removed') emit('dex:state', {...state,tasks:early});
      reply(saved);
    }
    await tick();
    assert.equal($('#tk-add').disabled,false);
    assert.equal(title.value,'Next draft');
    assert.equal(doc.activeElement,title);
    assert.equal($('#tk-err').hidden,true);
    if (scenario === 'sync') return assert.deepEqual(taskIds(doc),['A','saved']);
    if (scenario === 'peer') {
      assert.deepEqual(taskIds(doc),['A','saved','peer']);
      assert.equal(reads,0);
      emit('dex:tasks-updated',saved);
      return assert.deepEqual(taskIds(doc),['A','saved']);
    }
    assert.deepEqual(taskIds(doc),['A','peer']);
    assert.equal(reads,1);
    if (scenario === 'interrupted') emit('dex:tasks-updated',[task('A')]);
    if (scenario === 'detached') $('#tk-form').remove();
    reconcile?.(scenario === 'removed' ? early : both);
    await tick();
    assert.equal(reads,1);
    assert.deepEqual(taskIds(doc), scenario === 'early'
      ? ['A','saved','peer'] : scenario === 'interrupted' ? ['A'] : ['A','peer']);
  });
}

test('sidebar task submission is single-flight; errors and intervening edits preserve the draft for retry', async t => {
  const {w,$} = await shell(t);
  const requests = [];
  const original = w.dexerion.invoke;
  w.dexerion.invoke = (channel, ...args) => channel === 'dex:tasks-add'
    ? new Promise((resolve,reject) => requests.push({input:args[0],resolve,reject}))
    : original(channel,...args);
  $('[data-tool-id="tasks"]').click();
  $('#tk-add-toggle').click();
  $('#tk-title').value = 'First draft';
  $('#tk-date').value = '2031-02-02';
  const submit = () => $('#tk-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  submit();submit();
  assert.equal(requests.length,1);
  assert.equal($('#tk-add').disabled,true);
  $('#tk-title').value = 'Second draft';
  requests.shift().resolve([task('First')]);
  await tick();
  assert.equal($('#tk-title').value,'Second draft');
  assert.equal($('#tk-add').disabled,false);
  submit();
  assert.equal(requests[0].input.title,'Second draft');
  requests.shift().reject(new Error('Could not save the task change.'));
  await tick();
  assert.equal($('#tk-err').hidden,false);
  assert.equal($('#tk-err').textContent,'Could not save the task change.');
  assert.equal($('#tk-title').value,'Second draft');
  assert.equal($('#tk-date').value,'2031-02-02');
  submit();
  requests.shift().resolve([task('First'),task('Second')]);
  await tick();
  assert.equal($('#tk-err').hidden,true);
  assert.equal($('#tk-title').value,'');
  assert.equal($('#tk-date').value,'');
});

function observeActiveRailLookups(snapshot) {
  let comparisons = 0;
  Object.defineProperty(snapshot.tabs, 'find', { value(predicate, receiver) {
    return Array.prototype.find.call(this, (tab, index, all) => {
      comparisons++;
      return predicate.call(receiver, tab, index, all);
    });
  } });
  return () => comparisons;
}

for (const mode of ['expanded', 'compact']) {
  test(`one active-record search per app snapshot (${mode})`, async t => {
    const {doc, $, state, emitOwnedState} = await shell(t, mode);
    state.tabs = Array.from({length:32}, (_, i) => ({
      id:'tab-' + i, url:'https://example.test/' + i, title:'Tab ' + i, pinned:i === 31,
    }));
    state.active = 'tab-31';
    const compare = active => {
      const snapshot = structuredClone(state);
      if (active === undefined) delete snapshot.active;
      else snapshot.active = active;
      const reads = observeActiveRailLookups(snapshot);
      emitOwnedState(snapshot);
      assert.equal($('#compact-pins').hidden, mode !== 'compact');
      return reads();
    };
    const counts = [compare(state.active), compare('no-matching-tab'), compare(undefined)];
    assert.equal(doc.title, 'Dexerion');
    assert.equal($('#omnibox').value, '');
    // Dexi's separate subscriber still owns one scan; the shell render owns only one.
    assert.deepEqual(counts, [64,64,64], 'pin/shortcut and toolbar share one lookup even for no match');
  });

  test(`shared active record keeps live chrome and independent pin actions (${mode})`, async t => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    t.after(release);
    const {w, doc, $, state, calls, emit, emitOwnedState} = await shell(t, mode, gate);
    const address = $('#omnibox'), toggle = $('#compact-pin-toggle'), tray = $('#compact-pin-items');
    const back = $('[data-nav=back]'), forward = $('[data-nav=forward]'), reload = $('[data-nav=reload]');
    const star = url => [...doc.querySelectorAll('.starred-shortcut')].find(node => node.dataset.bookmarkUrl === url);
    const [other, active] = state.tabs;
    const alias = 'https://alias.example/';
    active.sidebarBookmarkUrl = alias;
    active.pinned = true;
    active.canBack = true;
    active.loading = true;
    state.active = active.id;
    state.starredShortcuts = {rows:[{url:active.url,title:'Pinned original'}, {url:alias,title:'Pinned alias'},
      {url:'https://saved.example/',title:'Saved'}], more:false};
    const published = structuredClone(state);
    const reads = observeActiveRailLookups(published);
    emitOwnedState(published);
    assert.equal(doc.title, 'Beta — Dexerion');
    assert.equal(address.value, active.url);
    assert.equal(back.disabled, false);
    assert.equal(forward.disabled, true);
    assert.equal(reload.getAttribute('aria-label'), 'Stop loading');
    assert.equal(star(active.url), undefined);
    assert.equal(star(alias), undefined);
    assert(star('https://saved.example/'));
    if (mode === 'compact') {
      assert.equal(toggle.getAttribute('aria-current'), 'page');
      const beforeLayout = reads();
      $('#tabstrip').dispatchEvent(new w.CustomEvent('dexerion:rail-layout',{detail:{expanded:false}}));
      assert.equal(reads() - beforeLayout, 2, 'independent layout resolves against the latest owned snapshot');
      toggle.focus();
      toggle.click();
      assert.equal(tray.hidden, false);
      assert.equal(toggle.getAttribute('aria-expanded'), 'true');
      assert.deepEqual([...tray.querySelectorAll('.compact-pin-button')].map(node => node.getAttribute('aria-label')),
        ['Open pinned tab: Beta', 'Open starred bookmark: Saved']);
      tray.querySelector('[data-key="two"] .compact-pin-button').click();
      assert.deepEqual(calls.at(-1), ['dex:activate-tab', active.id]);
      assert.equal(tray.hidden, true);
      assert.equal(doc.activeElement, toggle);
    }

    const beforeBookmark = reads();
    emit('dex:menu', 'bookmark');
    assert.deepEqual(structuredClone(calls.at(-1)), ['dex:bookmark-add',{
      title:active.title,url:active.url, favicon:undefined,folder:'bar',
    }]);
    assert(reads() > beforeBookmark, 'the user command still resolves the current tab on demand');

    address.focus();
    address.value = 'Unsubmitted 日本 draft';
    address.dispatchEvent(new w.CompositionEvent('compositionstart',{bubbles:true}));
    address.dispatchEvent(new w.InputEvent('input',{bubbles:true,isComposing:true}));
    address.setSelectionRange(2,6);
    active.title = 'Beta now';
    active.loading = false;
    active.canForward = true;
    const from = calls.length;
    emit('dex:state', state);
    assert.equal(doc.title, 'Beta now — Dexerion');
    assert.equal(address.value, 'Unsubmitted 日本 draft');
    assert.equal(doc.activeElement, address);
    assert.deepEqual([address.selectionStart,address.selectionEnd], [2,6]);
    assert.equal(forward.disabled, false);
    assert.equal(reload.getAttribute('aria-label'), 'Reload page');
    address.dispatchEvent(new w.CompositionEvent('compositionend',{bubbles:true}));

    state.active = other.id;
    other.title = 'Alpha latest';
    emit('dex:state', state);
    assert.equal(doc.title, 'Alpha latest — Dexerion');
    assert.equal(address.value, other.url);
    assert.equal(back.disabled, true);
    assert.equal(forward.disabled, true);
    assert(star(alias), 'an inactive pin must no longer hide its shortcut from the expanded shelf');
    if (mode === 'compact') assert.equal(toggle.getAttribute('aria-current'), null);
    release();
    await tick();
    assert.equal(doc.title, 'Alpha latest — Dexerion');
    assert.equal(address.value, other.url);
    assert(star(alias), 'delayed initial snapshot must not restore the old rail');
    assert(!calls.slice(from).some(([topic]) => /^(dex:activate|dex:new-tab|dex:tab-pin)/.test(topic)));
  });
}

test('pinned rows and bookmarks share the rail without duplicate URLs or unsolicited tab creation', async t => {
  const {w,doc,$,state,calls,emit}=await shell(t);
  state.starredShortcuts={rows:[
    {url:'https://alpha.example/',title:'Alpha'},
    {url:'https://beta.example/',title:'Beta'},
    {url:'https://saved.example/',title:'Only saved'},
  ],more:false};
  state.tabs[0].pinned=true;
  calls.length=0;
  emit('dex:state',state);
  assert.equal($('#rail-pins').hidden,false);
  assert.equal(doc.querySelectorAll('#rail-active-pin > .tab.pinned').length,1);
  assert.equal(doc.querySelectorAll('.starred-shortcut').length,2);
  assert.equal($('.starred-shortcut[data-bookmark-url="https://alpha.example/"]'),null);
  assert.equal(calls.some(([op])=>op==='dex:new-tab'||op==='dex:activate-tab'),false);
  const saved=$('.starred-shortcut[data-bookmark-url="https://saved.example/"]');
  saved.focus();
  state.tabs[0].title='Updated favorite';
  emit('dex:state',state);
  assert.equal(doc.activeElement,saved,'a title update does not redraw or unfocus bookmarks');
  saved.click();
  assert.deepEqual(calls.at(-1),['dex:activate-sidebar-bookmark','https://saved.example/']);
  $('.starred-shortcut[data-bookmark-url="https://beta.example/"]').click();
  assert.deepEqual(calls.at(-1),['dex:activate-sidebar-bookmark','https://beta.example/']);
  state.tabs[1].pinned=true;
  state.active='two';
  emit('dex:state',state);
  assert.equal($('#rail-active-pin > .tab.pinned').dataset.tabId,'two');
  assert.equal(doc.querySelectorAll('#rail-active-pin > .tab.pinned').length,1);
  assert($('.starred-shortcut[data-bookmark-url="https://alpha.example/"]'));
  assert.equal($('.tab[data-tab-id="one"]'),null);
  for (const mode of ['compact','expanded']) {
    w.DexSidebarRailSettings.apply({railMode:mode});
    assert.equal(doc.querySelectorAll('#rail-active-pin > .tab.pinned').length,1);
    const unpin=$('#rail-active-pin .tab-unpin-btn');
    assert.equal(unpin.getAttribute('aria-label'),'Unpin tab');
    assert.equal($('#rail-active-pin .x'),null);
    unpin.focus();
    unpin.click();
    assert.deepEqual(calls.at(-1),['dex:tab-pin','two',false]);
  }
  state.tabs[1].pinned=false;
  emit('dex:state',state);
  assert.equal($('#rail-active-pin').hidden,true);
  assert.equal(doc.querySelectorAll('#rail-pins .tab.pinned').length,0);
  assert.equal($('#tabs > .tab[data-tab-id="two"] .tab-select'),doc.activeElement);
  assert.equal($('#tabs > .tab[data-tab-id="two"] .tab-select').getAttribute('aria-current'),'page');
  assert($('.starred-shortcut[data-bookmark-url="https://beta.example/"]'));
  assert.equal($('#rail-pins').hidden,false,'saved shortcuts remain available without a live pin');
  state.starredShortcuts={rows:[],more:false};
  emit('dex:state',state);
  assert.equal($('#rail-pins').hidden,true,'an unused section has no empty grid');

});

test('expanded shortcut redraw protects the second press but allows fresh rail actions', async t => {
  const {w,doc,$,state,calls,emit} = await shell(t);
  const [other,pin] = state.tabs;
  pin.pinned = true;
  state.starredShortcuts = {rows:[other,pin],more:false};
  const send = () => emit('dex:state',state);
  const star = tab => $('.starred-shortcut[data-bookmark-url="'+tab.url+'"]');
  const mouse = (node,type,detail,x) => node.dispatchEvent(new w.MouseEvent(type,{
    bubbles:true,cancelable:true,detail,clientX:x,clientY:30,
  }));
  const click = (node,detail,x) => {
    mouse(node,'mousedown',detail,x);
    mouse(node,'click',detail,x);
  };
  const actions = () => calls.filter(([op]) => /^dex:(activate-|tab-pin|new-tab|duplicate-tab)/.test(op));
  for (const [target,expected] of [
    [()=>star(other),['dex:activate-sidebar-bookmark',other.url]],
    [()=>$('.tab-unpin-btn'),['dex:tab-pin',pin.id,false]],
    [()=>$('#newtab-btn'),['dex:new-tab','dexerion://newtab',false]],
  ]) {
    state.active = other.id;
    send();
    calls.length = 0;
    const first = star(pin);
    first.focus();
    click(first,1,57);
    state.active = pin.id;
    send();
    assert.equal(first.isConnected,false);
    const next = target();
    const selected = $('#rail-active-pin .tab-select');
    assert.equal(doc.activeElement,selected);
    assert.equal(mouse(next,'mousedown',2,57),false);
    mouse(next,'click',2,57);
    mouse(next,'dblclick',2,57);
    assert.equal(doc.activeElement,selected);
    assert.deepEqual(actions(),[['dex:activate-sidebar-bookmark',pin.url]]);
    click(next,1,57);
    assert.deepEqual(actions().slice(1),[expected]);
  }
  calls.length = 0;
  click(star(other),1,112);
  click($('#newtab-btn'),2,30);
  assert.deepEqual(actions(),[['dex:activate-sidebar-bookmark',other.url],['dex:new-tab','dexerion://newtab',false]]);
});

for (const scenario of ['pending','rejected','rebuilt','ctrlKey','metaKey','shiftKey','altKey']) {
  test('expanded shortcuts preserve input on '+scenario, async t => {
    const {w,$,state,emit} = await shell(t);
    const [other,pin] = state.tabs;
    pin.pinned = true;
    state.starredShortcuts = {rows:[other,pin],more:false};
    const send = () => emit('dex:state',state);
    const star = () => $('.starred-shortcut[data-bookmark-url="'+pin.url+'"]');
    let finish, attempts = 0;
    const invoke = w.dexerion.invoke;
    w.dexerion.invoke = (op,...args) => {
      if (op !== 'dex:activate-sidebar-bookmark') return invoke(op,...args);
      if (++attempts > 1) return Promise.resolve(pin.id);
      return new Promise((resolve,reject) => {
        finish = () => scenario === 'rejected' ? reject(new Error('offline')) : resolve(pin.id);
      });
    };
    const press = (node,detail,mods={}) => {
      for (const type of ['mousedown','click']) node.dispatchEvent(new w.MouseEvent(type,{
        bubbles:true,cancelable:true,clientX:57,clientY:30,detail,...mods,
      }));
    };
    send();
    const first = star();
    press(first,1);
    if (scenario !== 'pending') { finish(); await tick(); }
    if (scenario.endsWith('Key')) {
      state.active = pin.id;
      send();
      const next = $('#rail-active-pin .tab-select');
      const received = [];
      for (const type of ['mousedown','click']) next.addEventListener(type,()=>received.push(type));
      press(next,2,{[scenario]:true});
      assert.deepEqual(received,['mousedown','click']);
    } else {
      if (scenario === 'rebuilt') {
        state.starredShortcuts.rows = [pin,other];
        send();
        assert.notEqual(star(),first);
      }
      press(star(),2);
      assert.equal(attempts,2);
      if (scenario === 'pending') { finish(); await tick(); }
    }
  });
}

test('compact pins disclose on demand without waking, keep focus and unpin the same dormant tab', async t => {
  const {w,doc,$,state,calls,emit}=await shell(t,'compact');
  const root=$('#compact-pins'), toggle=$('#compact-pin-toggle'), tray=$('#compact-pin-items');
  const send=()=>emit('dex:state',state);
  const press=(target,key)=>target.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
  const list=()=>[...tray.querySelectorAll('.compact-pin-button')].map(button=>button.getAttribute('aria-label'));
  assert.equal(root.hidden,true);
  assert.equal(tray.childElementCount,0);
  state.tabs.unshift({id:'dormant',url:'https://example.test/deep',sidebarBookmarkUrl:'https://example.test/start',
    title:'Notes',pinned:true,sleeping:true,favicon:'https://example.test/favicon.ico'});
  send();
  assert.equal(root.hidden,false);
  assert.equal(tray.hidden,true);
  assert.equal(tray.childElementCount,0);
  toggle.focus(); press(toggle,'ArrowDown');
  assert.deepEqual(list(),['Wake pinned tab: Notes']);
  assert.equal(doc.activeElement.getAttribute('aria-label'),'Wake pinned tab: Notes');
  press(doc.activeElement,'Escape');
  assert.equal(doc.activeElement,toggle);
  assert.equal(tray.childElementCount,0);

  state.tabs.unshift({id:'also',url:'https://example.test/deep',title:'Other retained tab',pinned:true},
    {id:'internal',url:'dexerion://settings',title:'Settings',pinned:true,lazy:true});
  state.starredShortcuts={rows:[
    {url:'https://example.test/start',title:'Pin alias'}, {url:'https://example.test/deep',title:'Pin destination'},
    {url:'https://saved.test/',title:'Only saved',favicon:'https://saved.test/favicon.ico'},
  ],more:false};
  send();
  calls.length=0;
  toggle.click();
  const focus=tray.querySelector('[data-key="dormant"] .compact-pin-button');
  focus.focus();
  assert.equal(tray.querySelector('img'),null);
  assert.deepEqual(list(),['Open pinned tab: Other retained tab','Wake pinned tab: Settings','Wake pinned tab: Notes',
    'Open starred bookmark: Only saved']);
  assert.equal(calls.some(([topic])=>/^(dex:activate|dex:new-tab|dex:tab-pin)/.test(topic)),false);
  state.tabs.find(t=>t.id==='dormant').title='New notes';send();
  assert.equal(doc.activeElement.getAttribute('aria-label'),'Wake pinned tab: New notes');
  doc.activeElement.click();
  assert.deepEqual(calls.at(-1),['dex:activate-tab','dormant']);
  assert.equal(tray.hidden,true);
  assert.equal(doc.activeElement,toggle);
  state.active='dormant';state.tabs.find(t=>t.id==='dormant').sleeping=false;send();
  assert.equal(toggle.getAttribute('aria-current'),'page');
  assert.equal(root.hasAttribute('data-current-pin'),true);
  assert.equal(doc.activeElement,toggle);
  toggle.click();
  $('#newtab-btn').focus();
  assert.equal(tray.hidden,true);
  assert.equal(doc.activeElement,$('#newtab-btn'));
  toggle.focus(); toggle.click();
  emit('dex:omnibox-release',state.active);
  assert.equal(tray.hidden,true);

  toggle.focus(); toggle.click();
  const remove=tray.querySelector('[data-key="internal"] .compact-pin-remove');
  remove.focus(); remove.click();
  assert.deepEqual(calls.at(-1),['dex:tab-pin','internal',false]);
  assert.equal(tray.hidden,true);
  state.tabs.find(t=>t.id==='internal').pinned=false;send();
  assert.equal(doc.activeElement,$('#tabs > .tab[data-tab-id="internal"] .tab-select'));
  assert.equal(state.active,'dormant');
  assert.deepEqual(calls.filter(([key])=>key==='dex:activate-tab'),[['dex:activate-tab','dormant']]);
  toggle.focus(); toggle.click();
  const click=(node,type,detail,x=21,y=68)=>node.dispatchEvent(new w.MouseEvent(type,{
    detail, clientX:x,clientY:y,bubbles:true,cancelable:true,
  }));
  const pick=tray.querySelector('[data-key="dormant"] .compact-pin-button');
  click(pick,'click',1);
  const newTab=$('#newtab-btn');
  click(newTab,'mousedown',2);
  click(newTab,'click',2);
  click(newTab,'dblclick',2);
  click(newTab,'mousedown',3);
  click(newTab,'click',3);
  assert.equal(calls.filter(([topic])=>topic==='dex:new-tab').length,0);
  click(newTab,'mousedown',1,21,93);
  click(newTab,'click',1,21,93);
  assert.deepEqual(calls.at(-1).slice(0,2),['dex:new-tab','dexerion://newtab']);
  toggle.focus(); w.DexSidebarRailSettings.apply({railMode:'expanded'});
  assert.equal(doc.activeElement,$('#rail-active-pin [aria-current="page"]'));
  assert.equal(root.hidden,true);
  w.DexSidebarRailSettings.apply({railMode:'compact'});
  assert.equal(doc.activeElement,toggle);
});


test('held activation in Compact Pins opens once and cannot wake a dormant tab moved by Unpin', async t => {
  const {w,doc,$,state,calls,emit}=await shell(t,'compact');
  const toggle=$('#compact-pin-toggle'), tray=$('#compact-pin-items');
  const pin={id:'idle',url:'https://pin.test/owned',title:'Unopened',pinned:true,lazy:true};
  state.tabs.unshift(pin); emit('dex:state',state);
  const key=(target,name,repeat=false)=>target.dispatchEvent(new w.KeyboardEvent('keydown',
    {key:name,repeat,bubbles:true,cancelable:true}));
  const activate=(target,repeat)=>{ if(key(target,'Enter',repeat)) target.click(); };
  toggle.focus(); activate(toggle,false);
  for(let n=0;n<3;n++) activate(toggle,true);
  assert.equal(tray.hidden,false);
  assert.equal(toggle.getAttribute('aria-expanded'),'true');
  const remove=tray.querySelector('.compact-pin-remove');
  remove.focus(); activate(remove,false);
  pin.pinned=false; emit('dex:state',state);
  const moved=$('#tabs > .tab[data-tab-id="idle"] .tab-select');
  assert.equal(doc.activeElement,moved);
  for(let n=0;n<3;n++) activate(moved,true);
  assert.deepEqual(calls.filter(([name])=>name==='dex:tab-pin'),[['dex:tab-pin','idle',false]]);
  assert.equal(calls.some(([name])=>name==='dex:activate-tab'),false);
  assert.equal(state.active,'one');
  assert.equal(pin.lazy,true);
  moved.dispatchEvent(new w.KeyboardEvent('keyup',{key:'Enter',bubbles:true}));
  activate(moved,false);
  assert.deepEqual(calls.filter(([name])=>name==='dex:activate-tab'),[['dex:activate-tab','idle']]);
});

test('held Enter does not choose a Dexi overflow action automatically', async t => {
  const {w,doc,$,emit}=await shell(t);
  emit('dex:ai-open'); await tick();
  const toggle=$('#ai-more'), menu=$('#ai-more-menu'), draft=$('#ai-input');
  const items=[...menu.querySelectorAll('.ai-overflow-item')];
  draft.value='Keep this unsent';
  const press=(key,repeat=false)=>{
    const target=doc.activeElement;
    if(target.dispatchEvent(new w.KeyboardEvent('keydown',{key,repeat,bubbles:true,cancelable:true})))
      if(key==='Enter')target.click();
  };
  toggle.focus(); press('Enter');
  assert.equal(doc.activeElement,items[0]);
  for(let n=0;n<3;n++) press('Enter',true);
  assert.equal(menu.hidden,false);
  assert.equal(doc.activeElement,items[0]);
  press('ArrowDown',true);
  assert.equal(doc.activeElement,items[1],'normal repeat arrow traversal still works');
  press('Escape');
  assert.equal(doc.activeElement,toggle);
  assert.equal(menu.hidden,true);
  press('Enter'); press('Enter');
  assert.equal(menu.hidden,true,'the next deliberate press chooses the focused action');
  assert.equal(draft.value,'Keep this unsent');
});

test('window chrome takes a committed theme without waiting for a full tab redraw', async t => {
  const {doc, $, emit} = await shell(t);
  const controls = [$('#tabstrip'), $('#toolbar'), $('#omnibox')];
  emit('dex:ui-theme', {theme:'light',accent:'#1f6f6b'});
  assert.equal(doc.documentElement.dataset.theme, 'light');
  assert.equal(doc.documentElement.style.getPropertyValue('--accent'), '#1f6f6b');
  for (const node of controls) assert.equal(node.closest('[data-theme]').dataset.theme, 'light');
  emit('dex:ui-theme', {theme:'invalid',accent:'invalid'});
  assert.equal(doc.documentElement.dataset.theme, 'light');
  assert.equal(doc.documentElement.style.getPropertyValue('--accent'), '#1f6f6b');
});

test('compact focus timer starts directly and its clock opens the same running timer and task form', async t=>{
  const {w,doc,$,state,calls,emit}=await shell(t,'compact');
  assert.equal($('#rail-timer').hidden,false);
  assert.equal($('#rail-tasks').hidden,false);
  assert.equal($('[data-tool-id="timer"]'),null);
  const full = $('#rt-toggle'), mini = $('#rm-start'), clock = $('#rm-open');
  mini.focus();
  assert.equal($('#tabstrip').classList.contains('rail-collapsed'),true);
  mini.click();
  assert.deepEqual(calls.at(-1),['dex:pomo-toggle']);
  const running={...state.pomodoro,running:true,phase:'work',remainMs:180*60000};
  emit('dex:pomodoro',running);
  assert.equal(doc.activeElement,clock);
  assert.equal($('#rm-time').getAttribute('role'),'timer');
  assert.equal($('#rm-time').getAttribute('aria-label'),'180 minutes, 0 seconds remaining');
  assert.equal($('#rm-minutes').textContent,'180');
  assert.equal($('#rm-seconds').textContent,'00');
  assert.equal($('#rt-time').textContent,'180:00');
  assert.equal(full.dataset.running,'true');
  const repeats = new w.MutationObserver(()=>{});
  repeats.observe($('#rm-time'),{attributes:true,childList:true,subtree:true});
  emit('dex:pomodoro',{...running,remainMs:running.remainMs-499});
  assert.equal(repeats.takeRecords().length,0,'same displayed tick leaves spoken and visible reading untouched');
  repeats.disconnect();
  clock.click();
  assert.equal($('#sidebar-tool-popup-title').textContent,'Focus timer');
  assert.equal($('#sidebar-tool-popup-body #rt-toggle'),full);
  state.pomodoro=running;
  full.click();assert.deepEqual(calls.at(-1),['dex:pomo-toggle']);
  emit('dex:pomodoro',{...running,running:false,remainMs:59000});
  assert.equal(full.getAttribute('aria-label'),'Resume focus timer');
  assert.equal($('#rm-seconds').textContent,'59');
  const esc=()=>doc.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  esc();assert.equal(doc.activeElement,clock);
  $('#tm-open').click();
  assert.equal($('#sidebar-tool-popup-title').textContent,'Tasks');
  $('#tk-add-toggle').click();
  assert.equal(doc.activeElement,$('#tk-title'));
  $('#tk-title').value='Keep this draft';
  esc();assert.equal(doc.activeElement,$('#tm-open'));
  $('#tm-open').click();
  assert.equal($('#tk-title').value,'Keep this draft');
  esc();
  w.DexSidebarRailSettings.apply({railMode:'expanded'});
  assert.equal($('#sidebar-tool-inline').hidden,true);
  $('[data-tool-id="timer"]').click();
  assert.equal($('#sidebar-tool-inline #rt-toggle'),full);
  $('[data-tool-id="tasks"]').click();
  assert.equal($('#sidebar-tool-inline #tk-title').value,'Keep this draft');
});

test('auto rail expands over compact controls but does not replace a pressed target', async t=>{
  const {w,$}=await shell(t,'auto');
  w.DexSidebarRailSettings.apply({railHoverDelay:0,railCloseDelay:0});
  const start=$('#rm-start'), rail=$('#tabstrip');
  const mouse = (el,type) => el.dispatchEvent(new w.PointerEvent(type,{bubbles:true,pointerType:'mouse',pointerId:8,button:0}));
  mouse(start,'pointerdown');
  mouse(start,'pointerover');
  assert.equal(rail.classList.contains('rail-collapsed'),true);
  mouse(start,'pointerup');
  await new Promise(r=>w.setTimeout(r,5));
  assert.equal(rail.classList.contains('rail-open'),true);
  mouse(rail,'pointerleave');
  assert.equal(rail.classList.contains('rail-collapsed'),true);
  mouse($('#compact-pin-toggle'),'pointerover');
  assert.equal(rail.classList.contains('rail-open'),true,'pin-area hover expands the auto rail');
  w.DexSidebarRailSettings.apply({railMode:'compact'});
  mouse(rail,'pointerover');
  assert.equal(rail.classList.contains('rail-collapsed'),true,'explicit Compact ignores hover');
});

test('a late boot snapshot does not repaint dark after a Light save', async t => {
  let resume;
  const gate = new Promise(resolve => {resume = resolve;});
  const {doc, $, emit} = await shell(t, 'compact', gate);
  emit('dex:ui-theme', {theme:'light',accent:'#123446',fontSize:'large'});
  resume();
  await tick();
  assert.equal(doc.documentElement.dataset.theme, 'light');
  assert.equal(doc.documentElement.style.getPropertyValue('--accent'), '#123446');
  assert.equal(doc.documentElement.dataset.textSize, 'large');
  assert.ok($('.tab.active'), 'the rest of the first tab snapshot still renders');
});

test('Settings can read effective placements separately without changing saved placement format',async t=>{
  const {w}=await shell(t,'compact');
  const tools=w.DexSidebarToolSettings;
  assert.deepEqual({...tools.read()},{timer:'inline',tasks:'inline'});
  assert.equal(tools.readEffective().timer,'inline');
  assert.equal(tools.readEffective().notes,'off');
  assert.deepEqual(Object.keys(tools.readEffective()),['timer','tasks','notes','stopwatch','nowPlaying']);
  tools.apply({timer:'off',tasks:'popup'});
  assert.deepEqual({...tools.read()},{tasks:'popup'});
  assert.equal(tools.readEffective().timer,'off');
  assert.equal(tools.readEffective().tasks,'popup');
});

test('tab group disclosure keeps keyboard focus through redraws and removal', async t => {
  const {w,doc,$,state,emit} = await shell(t);
  state.groups = [{id:'group-focus',name:'Research',color:'blue'}];
  state.tabs[1].groupId = 'group-focus';
  emit('dex:state',state);
  const press = key => doc.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
  const startingChip = $('.gchip');
  startingChip.focus();
  assert.equal($('.gchip').getAttribute('aria-expanded'),'true');
  press('Enter');
  assert.notEqual($('.gchip'),startingChip,'collapse rebuilds the disclosure');
  assert.equal($('.gchip').getAttribute('aria-expanded'),'false');
  assert.equal(doc.activeElement,$('.gchip'));
  press(' ');
  assert.equal($('.gchip').getAttribute('aria-expanded'),'true');
  assert.equal(doc.activeElement,$('.gchip'));
  state.tabs[0].title = 'Background title change';
  emit('dex:state',state);
  assert.equal(doc.activeElement,$('.gchip'));
  state.groups = [];
  delete state.tabs[1].groupId;
  emit('dex:state',state);
  assert.equal(doc.activeElement,$('.tab.active .tab-select'),'missing groups return focus to a useful rail control');
});

test('assistant resizing completes if pointer capture is unavailable and cleans up on blur', async t => {
  const {w,$,calls} = await shell(t);
  const grip = $('#ai-resize'), conversation = $('#ai-messages');
  const drag = (target,type,{pointerId=7,clientX=512,buttons=1,button=0}={}) => {
    target.dispatchEvent(new w.PointerEvent(type,{pointerId,pointerType:'mouse',clientX,buttons,button,bubbles:true}));
  };
  grip.setPointerCapture = () => { throw new Error('window cannot capture'); };
  grip.releasePointerCapture = () => {};
  drag(grip,'pointerdown');
  assert(grip.classList.contains('dragging'));
  drag(conversation,'pointermove',{pointerId:99,clientX:300});
  assert.equal(grip.getAttribute('aria-valuenow'),null);
  drag(conversation,'pointermove',{clientX:564});
  assert.equal(grip.getAttribute('aria-valuenow'),'460');
  drag(conversation,'pointerup',{buttons:0,clientX:564});
  assert(!grip.classList.contains('dragging'));
  assert.deepEqual([calls.at(-1)[0],calls.at(-1)[1].width],['dex:ai-ui-set',460]);
  const writes = calls.filter(([name])=>name==='dex:ai-ui-set').length;
  drag(conversation,'pointermove',{clientX:300});
  drag(conversation,'pointerup',{buttons:0});
  assert.equal(calls.filter(([name])=>name==='dex:ai-ui-set').length,writes);
  drag(grip,'pointerdown');
  drag(conversation,'pointermove',{clientX:600});
  w.dispatchEvent(new w.Event('blur'));
  assert(!grip.classList.contains('dragging'));
  assert.deepEqual([calls.at(-1)[0],calls.at(-1)[1].width],['dex:ai-ui-set',424]);
  drag(grip,'pointerdown');
  drag(conversation,'pointermove',{buttons:0});
  assert(!grip.classList.contains('dragging'));
});

test('all Inline launchers stay compact until used, with one cancelable one-second close', async t => {
  const {w,doc,$} = await shell(t);
  w.DexSidebarToolSettings.apply(Object.fromEntries(w.DexSidebarTools.catalog.map(({ id }) => [id,'inline'])));
  const inline = $('#sidebar-tool-inline');
  const launchers = [...doc.querySelectorAll('#sidebar-tool-icons button')];
  assert.equal(launchers.length, w.DexSidebarTools.catalog.length);
  assert(launchers.every(b => b.dataset.placement === 'inline' && b.getAttribute('aria-expanded') === 'false'));
  assert(inline.hidden);
  const event = (el,type) => el.dispatchEvent(new w.PointerEvent(type, { pointerType:'mouse' }));
  const notes = $('[data-tool-id="notes"]');
  const wait = ms => new Promise(resolve => w.setTimeout(resolve,ms));
  event(notes,'pointerenter');
  assert.equal(notes.getAttribute('aria-expanded'),'true');
  event(notes,'pointerleave');
  await wait(300);
  assert(!inline.hidden,'a brief pointer transit does not close the tool');
  event(inline,'pointerenter');
  await wait(1050);
  assert(!inline.hidden,'the pointer can stay inside the panel');
  event(inline,'pointerleave');
  await wait(1050);
  assert(inline.hidden);
  assert.equal(notes.getAttribute('aria-expanded'),'false');
  notes.click();
  const field = inline.querySelector('textarea');
  field.focus();
  field.value = 'Keep this draft';
  await wait(1050);
  assert(!inline.hidden,'an active text edit is not interrupted');
  doc.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert(inline.hidden);
  assert.equal(doc.activeElement, notes);
  notes.click();
  assert.equal(inline.querySelector('textarea'),field);
  assert.equal(field.value,'Keep this draft');
  for (const removed of ['calculator','units','clock','random','text']) assert.equal($('[data-tool-id="'+removed+'"]'),null);
  $('[data-tool-id="stopwatch"]').click();
  assert.deepEqual([...inline.children].map(el => el.dataset.sidebarTool), ['stopwatch']);
  assert($('#sidebar-tool-popup').hidden);
});

test('Dexi consent waits for a separate keyboard gesture and accepts deliberate actions', async t => {
  const {w,doc,$,calls,emit} = await shell(t);
  emit('dex:ai-open');
  await tick();
  const ask = $('#ai-ask'), yes = $('#ai-ask-yes'), no = $('#ai-ask-no'), always = $('#ai-ask-always');
  const decisions = () => calls.filter(([key])=>key==='dex:ai-skill-decide').map(([,body])=>structuredClone(body));
  const prompt = id => emit('dex:ai-skill',{type:'skill-ask',reqId:null,id,tier:1,skill:'manage_tasks',what:'Add two fixture notes?'});
  const key = (target,name,type='keydown',opts={}) => {
    const e = new w.KeyboardEvent(type,{key:name,bubbles:true,cancelable:true,...opts});
    target.dispatchEvent(e);
    return e;
  };
  prompt('first');
  assert.equal(doc.activeElement,yes);
  // In Chromium Enter's default on a focused button is its click. The
  // renderer must cancel this event; jsdom does not generate that click.
  assert.equal(key(yes,'Enter','keydown',{repeat:true}).defaultPrevented,true);
  assert.equal(key(yes,' ','keydown',{repeat:true}).defaultPrevented,true);
  assert.equal(key(yes,' ','keyup').defaultPrevented,true);
  assert.equal(ask.hidden,false);
  assert.deepEqual(decisions(),[]);
  key(yes,'Enter','keyup');
  key(yes,'Enter');
  assert.deepEqual(decisions(),[{id:'first',allow:true,scope:'once'}]);

  prompt('replace-a');
  key(yes,' ');
  prompt('replace-b'); // same DOM button now refers to a different decision
  key(yes,' ','keyup');
  assert.deepEqual(decisions(),[{id:'first',allow:true,scope:'once'}]);
  key(yes,' ');
  key(yes,' ','keydown',{repeat:true});
  key(yes,' ','keyup');
  assert.deepEqual(decisions().at(-1),{id:'replace-b',allow:true,scope:'once'});
  assert.equal(decisions().length,2);

  prompt('escape-control');
  key(yes,'Escape','keydown',{repeat:true});
  assert.equal(ask.hidden,false);
  assert.equal(decisions().length,2);
  no.focus();
  key(no,'Enter');
  assert.deepEqual(decisions().at(-1),{id:'escape-control',allow:false,scope:'deny'});

  prompt('explicit-click');
  always.click(); // Native button semantics still support mouse and accessibility clicks.
  assert.deepEqual(decisions().at(-1),{id:'explicit-click',allow:true,scope:'always'});
});

test('duplicate tab titles show only hostnames but retain stable accessible names and focus', async t => {
  const {doc,$,state,calls,emit} = await shell(t);
  state.active = 't2';
  state.tabs = [
    {id:'t2',title:'Same label',url:'https://name:password@alpha.example/a?secret=1#fragment'},
    {id:'t10',title:'Same label',url:'https://alpha.example/b'},
    {id:'t11',title:'Same label',url:'https://beta.example/'},
    {id:'t12',title:'Unique',url:'https://alpha.example/c'},
    {id:'t13',title:'Same label',url:'file:///private/folder'},
    {id:'t14',title:'Same label',url:'https://pin.example/',pinned:true},
    {id:'t15',title:208,url:'https://legacy.example/'},
  ];
  const button = (id) => $('.tab[data-tab-id="'+id+'"] .tab-select');
  const label = (id) => button(id).getAttribute('aria-label');
  const hint = (id) => button(id).querySelector('.tab-context');
  emit('dex:state',state);
  assert.equal(label('t2'),'Same label (alpha.example, tab 1)');
  assert.equal(label('t10'),'Same label (alpha.example, tab 2)');
  assert.equal(label('t11'),'Same label (beta.example, tab 3)');
  assert.equal(label('t12'),'Unique');
  assert.equal(label('t13'),'Same label (tab 4)');
  assert.equal(label('t15'),'208');
  assert.equal(hint('t2').textContent,'alpha.example');
  assert.equal(hint('t10').textContent,'alpha.example');
  assert.equal(hint('t11').textContent,'beta.example');
  assert.equal(hint('t13'), null, 'no empty hint or number for a hostless URL');
  assert.equal(doc.querySelector('.tab-context-number'), null);
  assert.equal(hint('t2').getAttribute('aria-hidden'),'true');
  assert.equal(hint('t12'), null);
  assert.equal(button('t14'), null, 'inactive pins stay out of the regular rail');
  assert.equal($('.tab[data-tab-id="t2"] .x').getAttribute('aria-label'),'Close Same label (alpha.example, tab 1)');
  button('t10').focus();
  const before = calls.length;
  [state.tabs[0],state.tabs[1]] = [state.tabs[1],state.tabs[0]];
  emit('dex:state',state);
  assert.equal(doc.activeElement,button('t10'));
  assert.equal(label('t10'),'Same label (alpha.example, tab 2)');
  assert.equal(button('t2').getAttribute('aria-current'),'page');
  assert.ok(!calls.slice(before).some(([channel])=>['dex:new-tab','dex:activate-tab','dex:tab-pin'].includes(channel)));
});

test('the sidebar search opens the existing tab dialog and returns focus without switching', async t => {
  const {doc,$,calls} = await shell(t);
  const launcher = $('#rail-tab-search'), dialog = $('#command-dialog'), search = $('#command-query');
  assert.equal(launcher.getAttribute('aria-controls'),dialog.id);
  for (let i=0;i<2;i++) {
    launcher.focus();
    launcher.click();
    await tick();
    assert.equal(dialog.open,true);
    assert.equal($('#command-label').textContent,'Search open tabs');
    assert.equal(doc.activeElement,search);
    dialog.close();
    assert.equal(doc.activeElement,launcher);
  }
  assert.equal(calls.filter(([key]) => key === 'dex:search-open-tabs').length,2);
  assert.ok(!calls.some(([key]) => key === 'dex:focus-search-tab'));
});

test('a new palette shortcut can reopen immediately after cancellation without duplicating an open dialog', async t => {
  const {w,doc,$,calls,emit} = await shell(t);
  const dialog = $('#command-dialog'), query = $('#command-query');
  w.Date.now = () => 1000;
  for (const [action, title] of [['tab-search','Search open tabs'],['command-palette','Command palette']]) {
    const count = () => calls.filter(([key]) => key === 'dex:search-open-tabs').length;
    const before = count();
    emit('dex:menu',action,7);
    emit('dex:menu',action,7);
    assert.equal(dialog.open,true);
    assert.equal($('#command-label').textContent,title);
    assert.equal(doc.activeElement,query);
    assert.equal(count(),before+1);
    dialog.close();
    emit('dex:menu',action,8);
    assert.equal(dialog.open,true);
    assert.equal(doc.activeElement,query);
    assert.equal(count(),before+2);
    assert.deepEqual(calls.filter(([key, visible]) => key === 'dex:command-palette-visible' && visible).at(-1),
      ['dex:command-palette-visible',true,8]);
    dialog.close();
    await tick();
  }
});

test('one fresh Escape closes a populated Tab Search without overriding IME', async t => {
  const {w,doc,$,calls,emit} = await shell(t);
  const dialog = $('#command-dialog'), query = $('#command-query');
  emit('dex:menu','tab-search',17);
  query.value = 'A typed query';
  const repeat = new w.KeyboardEvent('keydown',{key:'Escape',repeat:true,bubbles:true,cancelable:true});
  query.dispatchEvent(repeat);
  assert.equal(repeat.defaultPrevented,true);
  assert.equal(dialog.open,true);
  const composing = new w.KeyboardEvent('keydown',{key:'Escape',isComposing:true,bubbles:true,cancelable:true});
  query.dispatchEvent(composing);
  assert.equal(composing.defaultPrevented,false);
  assert.equal(dialog.open,true);
  assert.equal(query.value,'A typed query');
  const fresh = new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});
  query.dispatchEvent(fresh);
  assert.equal(fresh.defaultPrevented,true);
  assert.equal(dialog.open,false);
  assert.equal(query.getAttribute('aria-expanded'),'false');
  assert.deepEqual(calls.filter(([key]) => key === 'dex:command-palette-visible').at(-1),['dex:command-palette-visible',false,true]);
});

test('existing tab clicks only select, even when the rail redraws under a double click', async t => {
  const {w,$,state,calls,emit} = await shell(t);
  const byId = id => $(`.tab[data-tab-id="${id}"] .tab-select`);
  const press = (node,detail) => node.dispatchEvent(new w.MouseEvent('mousedown',{bubbles:true,cancelable:true,detail}));
  const click = (node,detail) => node.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,detail}));
  const double = node => node.dispatchEvent(new w.MouseEvent('dblclick',{bubbles:true,cancelable:true,detail:2}));
  const pointerClick = (node,detail) => { press(node,detail); click(node,detail); };
  const changes = () => calls.filter(([op]) => ['dex:activate-tab','dex:duplicate-tab','dex:new-tab'].includes(op));
  const blank = $('#tabs'), plus = $('#newtab-btn');

  calls.length = 0;
  pointerClick(byId('one'),1); pointerClick(byId('one'),2); double(byId('one'));
  assert.deepEqual(changes(), [['dex:activate-tab','one']]);

  // Both the ordinary rows and the pinned header can be rebuilt on activation.
  // The next click in that physical gesture may now hit empty rail or New Tab.
  for (const displaced of [blank,plus,() => byId('one')]) {
    calls.length = 0;
    state.active = 'one'; emit('dex:state',{...state,tabs:state.tabs.map(tab => ({...tab}))});
    const first = byId('two');
    pointerClick(first,1);
    state.active = 'two'; emit('dex:state',{...state,tabs:state.tabs.map(tab => ({...tab}))});
    assert.notEqual(first,byId('two'));
    const next = typeof displaced === 'function' ? displaced() : displaced;
    pointerClick(next,2); double(next);
    assert.deepEqual(changes(), [['dex:activate-tab','two']]);
  }

  // A row removed between press and release cannot turn that same press into
  // an explicit New Tab click. A new press or a keyboard click still can.
  calls.length = 0;
  press(byId('two'),1); click(plus,1);
  assert.deepEqual(changes(), []);
  pointerClick(plus,1);
  assert.deepEqual(changes(), [['dex:new-tab','dexerion://newtab',false]]);
  plus.click();
  assert.equal(changes().length,2);

  // Keep the existing empty-rail shortcut when both clicks actually hit it.
  calls.length = 0;
  pointerClick(blank,1); pointerClick(blank,2); double(blank);
  assert.deepEqual(changes(), [['dex:new-tab','dexerion://newtab',false]]);
});

test('setup theme draft paints chrome without replacing the saved palette or leaking to another tab', async t => {
  const {w,doc,emit}=await shell(t);
  const palette={theme:'dark',accent:'#1f6f6b',fontSize:'small',uiZoom:5};
  const saved=()=>doc.documentElement.dataset.theme;
  assert(doc.querySelector('#tabstrip'));
  assert(doc.querySelector('#omnibox'));
  emit('dex:ui-theme',palette);
  assert.equal(saved(),'dark');
  w.DexShellAppearance.applySnapshot({...palette,onboardingTheme:'light'});
  assert.equal(saved(),'light');
  emit('dex:ui-theme',{...palette,accent:'#ffd75e'});
  assert.equal(saved(),'light','a committed update must not interrupt the active preview');
  assert.equal(doc.documentElement.style.getPropertyValue('--accent'),'#ffd75e');
  w.DexShellAppearance.applySnapshot(palette);
  assert.equal(saved(),'dark','switching or closing the setup tab restores the saved theme');
  assert.equal(w.DexShellAppearance.lastChange.theme,'dark');
  assert.equal(doc.documentElement.dataset.uiZoom,'5');
  const light={...palette,theme:'light'};
  emit('dex:ui-theme',light);
  w.DexShellAppearance.applySnapshot({...light,onboardingTheme:'dark'});
  assert.equal(saved(),'dark');
  w.DexShellAppearance.applySnapshot(light);
  assert.equal(saved(),'light');
});

test('loading packets do not rewrite stable chrome text or disturb a composing address', async t => {
  const { w, doc, $, state, emit } = await shell(t);
  state.split = ['one', 'two'];
  state.tabs[0].title = 'Alpha   Research';
  emit('dex:state', state);
  const labels = ['#workspace-name', '#split-side', 'title', '#account-av'].map($);
  const texts = labels.map(node => node.textContent);
  assert.match(texts[2], /Alpha   Research/);
  const observers = labels.map(node => {
    const observer = new w.MutationObserver(() => {});
    observer.observe(node, { childList: true });
    t.after(() => observer.disconnect());
    return observer;
  });
  const address = $('#omnibox');
  address.focus();
  address.dispatchEvent(new w.CompositionEvent('compositionstart', { bubbles: true }));
  address.value = 'draft query';
  address.dispatchEvent(new w.InputEvent('input', { bubbles: true, isComposing: true }));
  address.setSelectionRange(2, 6);
  for (let i = 0; i < 100; i++) {
    state.tabs[0].loading = i % 2 === 0;
    emit('dex:state', state);
    assert.equal(doc.activeElement, address);
    assert.equal(address.value, 'draft query');
    assert.deepEqual([address.selectionStart, address.selectionEnd], [2, 6]);
    assert.equal($('[data-nav=reload]').getAttribute('aria-label'), state.tabs[0].loading ? 'Stop loading' : 'Reload page');
  }
  assert.deepEqual(labels.map(node => node.textContent), texts);
  assert.deepEqual(observers.map(observer => observer.takeRecords().length), [0, 0, 0, 0]);
});

test('unchanged chrome inputs recover stale live labels and still update after a split switch', async t => {
  const { w, $, state, emit } = await shell(t);
  state.split = ['one', 'two'];
  state.tabs[0].title = 'Alpha   Research';
  emit('dex:state', state);
  const labels = ['#workspace-name', '#split-side', 'title', '#account-av'].map($);
  const texts = labels.map(node => node.textContent);
  labels.forEach((node, i) => { node.textContent = i === 2 ? texts[i].replace('   ', ' ') : 'stale'; });
  assert.equal(w.document.title, 'Alpha Research — Dexerion');
  emit('dex:state', state);
  assert.deepEqual(labels.map(node => node.textContent), texts);
  const observers = labels.map(node => {
    const observer = new w.MutationObserver(() => {});
    observer.observe(node, { childList: true });
    t.after(() => observer.disconnect());
    return observer;
  });
  state.active = 'two';
  emit('dex:state', state);
  assert.deepEqual(labels.map(node => node.textContent), ['Main', 'Right pane', 'Beta — Dexerion', 'P']);
  assert.deepEqual(observers.map(observer => observer.takeRecords().length), [0, 1, 1, 0]);
});

for (const action of ['Ungroup','Close group']) for (const mode of ['same owner','newer draft','dismissed']) {
  test('tab group completion: '+action+' / '+mode,{timeout:2000},async t=>{
    const {w,doc,$,state,emit}=await shell(t);
    const groupA='a-group',groupB='b-group';
    state.groups=[{id:groupA,name:'Travel',color:'blue'},{id:groupB,name:'Personal',color:'green'}];
    state.tabs[0].groupId=groupA;state.tabs[1].groupId=groupA;
    state.tabs.push({id:'three',url:'https://third.invalid/',title:'Third',groupId:groupB},{id:'four',url:'https://fourth.invalid/',title:'Fourth',groupId:groupB});
    emit('dex:state',state);
    const first=Promise.withResolvers(), calls=[], original=w.dexerion.invoke;
    w.dexerion.invoke=async (key,...args)=>{
      if(!['dex:group-close','dex:tab-ungroup','dex:group-set'].includes(key))return original(key,...args);
      calls.push([key,args[0]]);
      if(key==='dex:group-set')return true;
      if(key==='dex:group-close'){
        assert.equal(args[0],groupA);
        await first.promise;
        state.tabs=state.tabs.filter(t=>t.groupId!==groupA);
        state.active=state.tabs[0].id;
      }else{
        if(args[0]==='one')await first.promise;
        delete state.tabs.find(t=>t.id===args[0]).groupId;
      }
      if(!state.tabs.some(t=>t.groupId===groupA))state.groups=state.groups.filter(g=>g.id!==groupA);
      emit('dex:state',state); // Exact main handoff order: push authoritative membership before returning true.
      return true;
    };
    const edit=id=>$('.gchip[data-group-id="'+id+'"]').dispatchEvent(new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));
    edit(groupA);
    [...doc.querySelectorAll('#gedit button')].find(b=>b.textContent===action).click();
    await tick();
    const expected=action==='Ungroup'?[['dex:tab-ungroup','one'],['dex:tab-ungroup','two']]:[['dex:group-close',groupA]];
    assert.deepEqual(calls,expected.slice(0,1));
    let current,input;
    if(mode==='newer draft'){
      edit(groupB);
      current=$('#gedit');
      input=current.querySelector('input');
      assert.equal(input.value,'Personal');
      await new Promise(resolve=>w.requestAnimationFrame(resolve));
      assert.equal(doc.activeElement,input);
      input.value='Personal draft';
      input.dispatchEvent(new w.Event('input',{bubbles:true}));
    }else if(mode==='dismissed'){
      const oldInput=$('#gedit input');
      oldInput.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      assert.equal($('#gedit'),null);
      $('#omnibox').focus();
    }
    first.resolve(true);
    await tick();
    assert.deepEqual(calls,expected);
    assert.deepEqual(state.tabs.map(t=>t.groupId||null),action==='Ungroup'?[null,null,groupB,groupB]:[groupB,groupB]);
    assert.equal($('.gchip[data-group-id="'+groupB+'"] .gnm').textContent,'Personal','draft was not submitted');
    if(mode!=='newer draft'){
      assert.equal($('#gedit'),null);
      if(mode==='dismissed')assert.equal(doc.activeElement,$('#omnibox'));
      return;
    }
    assert.equal(Boolean($('#gedit') && $('#gedit')===current),true,'waiting '+action+' on Travel must not remove Personal editor');
    assert.equal(input.value,'Personal draft');
    assert.equal(doc.activeElement,input);
  });
}

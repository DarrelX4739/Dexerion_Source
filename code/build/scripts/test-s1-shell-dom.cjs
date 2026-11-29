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
function task(id) {
  return { id, title:'Task '+id, notes:'', priority:'medium', done:false, dueMs:2e12, hasTime:false };
}
async function shell(t, railMode = 'expanded') {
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
    tasks:[task('A'),task('B'),task('C'),task('D')],
  };
  const on = (key, fn) => {
    const list = listeners.get(key) || []; list.push(fn); listeners.set(key,list);
    return () => list.splice(list.indexOf(fn),1);
  };
  const emit = (key, value) => { for (const fn of listeners.get(key) || []) fn(structuredClone(value)); };
  w.dexerion = {on,onRendererEvent:on,send:(...a) => calls.push(a),invoke:async (key,...args) => {
    calls.push([key,...args]);
    if (key === 'dex:get-state') return structuredClone(state);
    if (key === 'dex:tasks-list') return structuredClone(state.tasks);
    if (key === 'dex:ai-status') return {hasKey:false};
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
  return {w, doc, $, state, calls, emit, overlay};
}

test('the integrated shell boots, keeps sidebar task keyboard focus and dispatches native timer actions', async t => {
  const {w,doc,$,state,calls,emit} = await shell(t);
  assert.equal(doc.title,'Alpha — Dexerion');
  assert.equal(doc.documentElement.dataset.textSize, 'medium');
  assert.equal(doc.querySelectorAll('.tab').length, 2);
  assert.deepEqual({...w.DexSidebarToolSettings.read()}, {tasks:'inline',timer:'inline'});
  assert.equal($('#rail-tasks').hidden,false);
  assert.equal($('#rail-timer').hidden,false);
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
  assert.equal($('#rt-toggle').getAttribute('aria-label'),'Start focus timer');
  $('#rt-toggle').click();
  assert.deepEqual(calls.at(-1), ['dex:pomo-toggle']);
  emit('dex:pomodoro',{...state.pomodoro,running:true,phase:'work',remainMs:89000});
  assert.equal($('#rt-time').textContent,'01:29');
  assert.equal($('#rt-toggle').getAttribute('aria-label'),'Pause focus timer');
});

test('bookmarks, workspace, split focus, window captions and compact tool dismissal retain their routes', async t => {
  const {w,doc,$,state,calls,emit,overlay} = await shell(t, 'compact');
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
  const open = $('[data-tool-id="timer"]');
  open.click();
  assert.equal($('#sidebar-tool-popup').hidden,false);
  assert.equal(doc.activeElement,$('#sidebar-tool-close'));
  doc.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal($('#sidebar-tool-popup').hidden,true);
  assert.equal(doc.activeElement,$('[data-tool-id="timer"]'));
});

test('sidebar task submission is single-flight; errors and intervening edits preserve the draft for retry', async t => {
  const {w,$} = await shell(t);
  const requests = [];
  const original = w.dexerion.invoke;
  w.dexerion.invoke = (channel, ...args) => channel === 'dex:tasks-add'
    ? new Promise((resolve,reject) => requests.push({input:args[0],resolve,reject}))
    : original(channel,...args);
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

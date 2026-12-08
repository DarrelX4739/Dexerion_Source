'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../../code/assets/ai-artifacts.js'), 'utf8');

function fixture(t, artifact = {}, opts = {}) {
  const dom = new JSDOM('<div id="ai-messages"><article></article></div><button id="outside">Outside</button>',
    { runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document } = window;
  window.eval(source);
  const thread = document.querySelector('#ai-messages');
  thread.scrollTop = 120;
  const actions = [];
  window.DexArtifacts.render(thread.querySelector('article'), {
    kind: 'report', title: 'A report', blocks: [{ type: 'paragraph', text: 'A finding' }], ...artifact,
  }, {
    onOpenTab: (artifact) => actions.push(['Open in a tab', artifact.title]),
    onDesign: (artifact) => actions.push(['Design', artifact.title]),
    onRegenerate: (artifact) => actions.push(['Regenerate', artifact.title]),
    ...opts,
  });
  const opener = thread.querySelector('button[aria-label="More actions"]');
  const menu = thread.querySelector('[role="menu"]');
  const entries = [...menu.querySelectorAll('[role="menuitem"]')];
  const design = entries.find(b => b.textContent === 'Design');
  const scroll = (pixels) => {
    thread.scrollTop += pixels;
    thread.dispatchEvent(new window.Event('scroll'));
  };
  return { window, document, thread, opener, menu, entries, design, actions, scroll };
}

test('a reopened editable report offers Undo on its first menu open', async (t) => {
  const prior = { kind: 'report', title: 'A report', blocks: [{ type: 'paragraph', text: 'Original text' }] };
  const f = fixture(t, {
    blocks: [{ type: 'paragraph', text: 'Edited text' }],
    history: [{ at: 42, artifact: prior }],
  }, { chatId: 'saved-report', index: 1 });
  const calls = [];
  f.window.dexerion = { invoke: async (route, payload) => {
    calls.push([route, payload.chatId, payload.index]);
    return { ok: true, artifact: prior };
  } };
  const undo = f.entries.find(b => b.textContent === 'Undo edit');
  f.opener.click();
  assert.equal(undo.hidden, false);
  undo.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [['dex:ai-artifact-restore', 'saved-report', 1]]);
  assert.match(f.thread.textContent, /Original text/);
  assert.equal(undo.hidden, true, 'the snapshot has been consumed');
});

function key(f, name) {
  const e = new f.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
  f.document.activeElement.dispatchEvent(e);
  return e;
}

test('opening and arrow navigation focus the visible menu without scrolling its thread', async (t) => {
  const f = fixture(t);
  const nativeFocus = f.window.HTMLElement.prototype.focus;
  f.window.HTMLElement.prototype.focus = function (opts) {
    nativeFocus.call(this, opts);
    // jsdom has no layout scrolling. Model a browser which needs to scroll a
    // nested scroller to focus a fixed descendant when not told otherwise.
    if (this.getAttribute('role') === 'menuitem' && !opts?.preventScroll) {
      queueMicrotask(() => f.scroll(12));
    }
  };
  f.opener.click();
  await Promise.resolve();
  assert.equal(f.menu.hidden, false, 'opening cannot dismiss itself');
  assert.equal(f.opener.getAttribute('aria-expanded'), 'true');
  assert.equal(f.document.activeElement, f.entries[0]);
  assert.equal(f.thread.scrollTop, 120);

  assert.equal(key(f, 'ArrowDown').defaultPrevented, true);
  await Promise.resolve();
  assert.equal(f.document.activeElement, f.design);
  assert.equal(f.menu.hidden, false, 'arrow focus cannot dismiss the menu');
  assert.equal(f.thread.scrollTop, 120);
  key(f, 'ArrowUp');
  key(f, 'ArrowUp');
  assert.equal(f.document.activeElement, f.entries.at(-1), 'up wraps to the last item');
  key(f, 'ArrowDown');
  assert.equal(f.document.activeElement, f.entries[0], 'down wraps to the first item');

  // Actual menu-item DOM event, not a direct invocation of the callback.
  f.design.click();
  assert.deepEqual(f.actions, [['Design', 'A report']]);
  assert.equal(f.menu.hidden, true);
  assert.equal(f.opener.getAttribute('aria-expanded'), 'false');
});

test('scroll threshold, outside click, Escape focus restoration, and Tab dismissal are unchanged', (t) => {
  const f = fixture(t);
  f.opener.click();
  f.scroll(3);
  assert.equal(f.menu.hidden, false);
  f.scroll(1);
  assert.equal(f.menu.hidden, true);
  assert.deepEqual(f.actions, []);

  f.opener.click();
  f.document.getElementById('outside').click();
  assert.equal(f.menu.hidden, true);

  f.opener.click();
  key(f, 'Escape');
  assert.equal(f.menu.hidden, true);
  assert.equal(f.document.activeElement, f.opener);

  f.opener.click();
  assert.equal(key(f, 'Tab').defaultPrevented, false);
  assert.equal(f.menu.hidden, true);
  assert.equal(f.opener.getAttribute('aria-expanded'), 'false');
});


test('the standalone report download suggests a meaningful, portable Unicode filename', async () => {
  const html = fs.readFileSync(path.join(__dirname, '../../code/src/renderer/pages/artifact.html'), 'utf8');
  const { safeDownloadName } = require('../../code/src/main/download-routing');
  const cases = [
    ['A Report 2.0','A-Report-2.0.html'],
    ['研究報告','研究報告.html'],
    ['Café 日誌','Café-日誌.html'],
    ['... // :???','dexerion-report.html'],
    ['aux.txt','_aux.txt.html'],
    ['LPT²','_LPT².html'],
    ['../A:B\\C','-A-B-C.html'],
    ['研'.repeat(100),'研'.repeat(80)+'.html'],
    ['x'.repeat(79)+'𠀀and','x'.repeat(79)+'.html'],
  ];
  for (const [title, expected] of cases) {
    const dom = new JSDOM(html,{runScripts:'outside-only',url:'https://fixture.test/artifact.html?chat=sample&i=0'});
    const {window}=dom, {document}=window;
    try {
      window.DexArtifacts={renderBody(){}};
      window.dexerion={invoke:async topic=>topic==='dex:ai-chat-open'
        ? {messages:[{artifact:{kind:'report',title}}]}
        : {ok:true,html:'<!doctype html><p>Report body</p>'}};
      window.URL.createObjectURL=()=> 'blob:https://fixture.test/sample';
      window.URL.revokeObjectURL=()=> {};
      let suggested;
      window.HTMLAnchorElement.prototype.click=function() { suggested=this.download; };
      await window.eval(document.querySelector('script:not([src])').textContent);
      await document.getElementById('btnDownload').onclick();
      assert.equal(suggested,expected,title);
      assert.equal(safeDownloadName(suggested),expected,'the native path guard accepts the same safe name');
    } finally { window.close(); }
  }
});

test('a numbered or in-frame Website choice reveals only the selected button in its moved page strip', async t => {
  const html = fs.readFileSync(path.join(__dirname, '../../code/src/renderer/pages/artifact.html'), 'utf8');
  const menuCode = fs.readFileSync(path.join(__dirname,'../../code/assets/preview-menu.js'),'utf8');
  const dom = new JSDOM(html,{runScripts:'outside-only',url:'https://fixture.test/artifact.html?chat=review&i=0'});
  t.after(()=>dom.window.close());
  const {window:w} = dom, d=w.document;
  const pages=['index.html','one.html','two.html','three.html','four.html','five.html'];
  const artifact={kind:'site',title:'Owned fixture',files:pages.map(path=>({path,content:'<!doctype html><h1>Fixture</h1>'}))};
  const frameReg={ok:true,id:'owned-site',entry:'index.html',pages,pageInfo:pages.map(path=>({path,title:path}))};
  const box=d.getElementById('bar');
  let width=110, disconnected=0, observes=0;
  const observed=new Map();
  w.ResizeObserver=class {
    constructor(callback) { this.callback=callback; }
    observe(el) { observed.set(el,this.callback); observes++; }
    disconnect() { observed.clear(); disconnected++; }
  };
  // jsdom has no pixel layout. Supply only the strip's clipped geometry;
  // navigation, focus, DOM movement, and the scrolling logic are real.
  const proto=w.HTMLElement.prototype, nativeRect=proto.getBoundingClientRect;
  Object.defineProperty(proto,'clientWidth',{configurable:true,get() {
    return this.matches('.dxa-pages') && !box.hasAttribute('data-menu-collapsed') ? width : 0;
  }});
  proto.getBoundingClientRect=function() {
    if (this.matches('.dxa-pages')) return {left:10,right:10+width};
    const row=this.closest('.dxa-pages');
    if (row) {
      const left=10+[...row.children].indexOf(this)*80-row.scrollLeft;
      return {left,right:left+76};
    }
    return nativeRect.call(this);
  };
  w.dexerion={async invoke(ch) {
    if(ch==='dex:ai-chat-open')return {messages:[{artifact}]};
    if(ch==='dex:ai-site-serve')return frameReg;
    throw Error('Unexpected fixture request: '+ch);
  }};
  w.eval(menuCode);
  w.eval(source);
  await w.eval(d.querySelector('script:not([src])').textContent);
  await Promise.resolve();
  const row=box.querySelector('#sitePages'), buttons=[...row.children];
  const frame=d.querySelector('.dxa-frame'), site=d.querySelector('.dxa-site');
  assert.equal(buttons.length,6);
  d.documentElement.scrollTop=37;
  buttons[0].focus();
  buttons[0].dispatchEvent(new w.KeyboardEvent('keydown',{key:'6',bubbles:true,cancelable:true}));
  assert.equal(row.scrollLeft,366);
  assert.deepEqual([...row.querySelectorAll('[aria-current="page"]')],[buttons[5]]);
  assert.equal(d.activeElement,buttons[0]);
  assert.match(frame.src,/\/five\.html\?/);
  assert.equal(d.documentElement.scrollTop,37);
  const sourceBefore=frame.src;
  const resize=(next)=>{
    width=next;
    observed.get(row)?.();
  };
  buttons[5].focus();
  // Widen enough to fit all pages; the real scroll position is clamped to 0.
  row.scrollLeft=0;
  resize(600);
  assert.equal(row.scrollLeft,0);
  resize(110);
  assert.equal(row.scrollLeft,366,'shrinking reveals the same selected button');
  assert.equal(observed.size,1,'only the actual standalone strip is watched');
  assert.equal(d.activeElement,buttons[5], 'never move focused page selection');
  assert.equal(row.querySelector('[aria-current="page"]'),buttons[5]);
  assert.equal(frame.src,sourceBefore);
  assert.equal(d.querySelector('.dxa-frame'),frame);
  assert.equal(d.documentElement.scrollTop,37);
  row.scrollLeft=340; resize(110);
  assert.equal(row.scrollLeft,340,'unchanged width does not undo a manual scroll');
  row.scrollLeft=366;
  d.getElementById('hidePreviewMenu').click();
  site.__dxaSetPage('index.html'); // observed frame navigation should not reload it
  assert.equal(row.scrollLeft,366);
  d.getElementById('showPreviewMenu').click();
  assert.equal(row.scrollLeft,0);
  assert.equal(row.querySelector('[aria-current="page"]'),buttons[0]);
  assert.equal(d.activeElement,d.getElementById('hidePreviewMenu'));
  assert.equal(frame.src,sourceBefore);
  assert.equal(d.querySelector('.dxa-frame'),frame);
  assert.equal(d.documentElement.scrollTop,37);
  w.dispatchEvent(new w.PageTransitionEvent('pagehide',{persisted:true}));
  assert.equal(disconnected,1);
  assert.equal(observed.size,0);
  w.dispatchEvent(new w.PageTransitionEvent('pageshow',{persisted:true}));
  assert.equal(observed.size,1);
  assert.equal(observes,2,'back-forward restore resumes the one observer');
});

const { observeCommittedPreview } = require('../e2e/committed-preview-frame');

function committedPreviewFixture() {
  const viewerUrl = 'dexerion://artifact?chat=owned-test&i=0';
  const requestedUrl = 'dexsite://3c53dda3/chapter-5.html?v=2';
  const oldUrl = 'dexsite://3c53dda3/index.html?v=1';
  const request = { viewerUrl, requestedUrl, selector: 'h1', readLimit: 30 };
  const answer = { url: requestedUrl, text: 'Survey credits' };
  let oldReads = 0;
  const old = { url: oldUrl, frameToken: 'old', processId: 21, isDestroyed: () => false,
    executeJavaScript: () => { oldReads++; return new Promise(() => {}); } };
  const current = { url: requestedUrl, frameToken: 'new', processId: 22, isDestroyed: () => false,
    executeJavaScript: async () => answer };
  let src = requestedUrl;
  const viewer = { getURL: () => viewerUrl, isDestroyed: () => false,
    mainFrame: { frames: [old] }, executeJavaScript: async () => src };
  return {
    viewer, current, old, oldUrl, request, answer, get oldReads() { return oldReads; },
    changeSrc: value => { src = value; },
    read: () => observeCommittedPreview({ webContents: { getAllWebContents: () => [viewer] } }, request),
  };
}

test('standalone preview probes wait for the visible requested generation, not an old scheme match', async () => {
  const f = committedPreviewFixture();
  assert.deepEqual(await f.read(), { state: 'frame-not-unique', committedUrls: [f.oldUrl] });
  const samePageOldVersion = { ...f.old, url: f.request.requestedUrl.replace('v=2','v=1') };
  const retiredSameUrl = { ...f.old, url: f.request.requestedUrl, detached: true };
  f.viewer.mainFrame.frames = [f.old, samePageOldVersion, retiredSameUrl, f.current];
  assert.deepEqual(await f.read(), { state: 'read', document: f.answer });
  assert.equal(f.oldReads, 0, 'never executed in wrong, retired or off-generation documents');
  f.viewer.mainFrame.frames.push({ ...f.current, frameToken: 'ambiguous' });
  assert.equal((await f.read()).state, 'frame-not-unique');
});

test('standalone preview probes discard responses if the iframe source or frame identity changes', async () => {
  const f = committedPreviewFixture();
  f.viewer.mainFrame.frames = [f.current];
  f.current.executeJavaScript = async () => ({ url: f.oldUrl, text: f.answer.text });
  assert.equal((await f.read()).state, 'stale-document');
  f.current.executeJavaScript = async () => {
    f.viewer.mainFrame.frames = [{ ...f.current, frameToken: 'replacement' }];
    return f.answer;
  };
  assert.equal((await f.read()).state, 'stale-frame');
  f.viewer.mainFrame.frames = [f.current];
  f.current.executeJavaScript = async () => {
    f.viewer.mainFrame.frames = [{ ...f.current, processId: 23 }];
    return f.answer;
  };
  assert.equal((await f.read()).state, 'stale-frame', 'tokens are only unique within one renderer');
  f.viewer.mainFrame.frames = [f.current];
  f.current.executeJavaScript = async () => { f.changeSrc(f.oldUrl); return f.answer; };
  assert.deepEqual(await f.read(), { state: 'view-changed', src: f.oldUrl });
  assert.deepEqual(await f.read(), { state: 'unexpected-visible-src', src: f.oldUrl });
});

test('only a timed-out or disposed standalone frame is retryable; other errors propagate', async () => {
  const f = committedPreviewFixture();
  f.viewer.mainFrame.frames = [f.current];
  f.current.executeJavaScript = () => new Promise(() => {});
  assert.deepEqual(await f.read(), { state: 'child-no-reply', requestedUrl: f.request.requestedUrl });
  f.current.executeJavaScript = async () => { throw new Error('Render frame was disposed before WebFrameMain could be accessed'); };
  assert.equal((await f.read()).state, 'child-disposed');
  const failure = new Error('Navigation script has a bad selector');
  f.current.executeJavaScript = async () => { throw failure; };
  await assert.rejects(f.read(), error => error === failure);
  f.current.executeJavaScript = async () => f.answer;
  assert.deepEqual(await f.read(), { state: 'read', document: f.answer });
});

test('preview disclosure accepts a fresh Enter but not a held Enter across inverse controls', t=>{
  const dom=new JSDOM('<section id="bar"><button id="hidePreviewMenu">Hide</button></section><button id="showPreviewMenu" hidden>Show</button>',{runScripts:'outside-only',pretendToBeVisual:true});
  t.after(()=>dom.window.close());
  const {window}=dom,doc=window.document;
  const {bar,hide,show}=Object.fromEntries(Object.entries({bar:'bar',hide:'hidePreviewMenu',show:'showPreviewMenu'}).map(([k,id])=>[k,doc.getElementById(id)]));
  window.eval(fs.readFileSync(path.join(__dirname,'../../code/assets/preview-menu.js'),'utf8'));
  const dispatch=(control,key,repeat)=>{
    const event=new window.KeyboardEvent('keydown',{key,repeat,cancelable:true,bubbles:true});
    if(control.dispatchEvent(event)&&key==='Enter')control.click(); // Model the browser’s native button default.
    return event.defaultPrevented;
  };
  hide.focus();
  assert.equal(dispatch(hide,'Enter',false),false);
  assert.equal(bar.hasAttribute('data-menu-collapsed'),true);
  assert.equal(doc.activeElement,show);
  assert.equal(dispatch(show,'Enter',true),true);
  assert.equal(bar.hasAttribute('data-menu-collapsed'),true);
  assert.equal(dispatch(show,'Enter',false),false);
  assert.equal(doc.activeElement,hide);
  assert.equal(bar.hasAttribute('data-menu-collapsed'),false);
  assert.equal(dispatch(hide,'Enter',true),true);
  assert.equal(dispatch(hide,' ',true),false);
  hide.click();
  assert.equal(bar.hasAttribute('data-menu-collapsed'),true);
});

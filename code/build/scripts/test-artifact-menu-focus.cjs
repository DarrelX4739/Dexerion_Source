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
      window.eval(source);
      window.dexerion={invoke:async topic=>topic==='dex:ai-chat-open'
        ? {id:'sample',messages:[{artifact:{kind:'report',title}}]}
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
    if(ch==='dex:ai-chat-open')return {id:'review',messages:[{artifact}]};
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

test('both actual Website reporters keep native modal Escape inside the generated document', async (t) => {
  const { DEX_PREVIEW_REPORTER } = require('../../code/src/main/ai-site-host');
  const { safeSiteHtml } = require('../../code/assets/ai-artifacts');
  for (const [transport, html] of [
    ['served', DEX_PREVIEW_REPORTER],
    ['srcdoc', safeSiteHtml('<!doctype html><html><head></head><body><p>Owned fixture</p></body></html>')],
  ]) await t.test(transport, async (t) => {
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://fixture.test/preview' });
    t.after(() => dom.window.close());
    const w = dom.window, doc = w.document;
    doc.body.replaceChildren();
    doc.body.insertAdjacentHTML('beforeend', '<button id="outside">Open</button><dialog open><input value="Unsent draft"></dialog>');
    const outside = doc.getElementById('outside'), dialog = doc.querySelector('dialog'), field = dialog.querySelector('input');
    const nativeQuery = doc.querySelector.bind(doc), forwarded = [], flush = [];
    // jsdom does not implement the native modal top layer. Model exactly its
    // state at dispatch, not the UA's actual trusted key or cancel behavior.
    let modal = true;
    doc.querySelector = sel => sel === 'dialog:modal' ? (modal ? dialog : null) : nativeQuery(sel);
    w.postMessage = data => { if (data.kind === 'escape') forwarded.push(data.kind); };
    w.setTimeout = callback => { flush.push(callback); return flush.length; };
    const script = [...doc.scripts].find(node => node.textContent.includes('dexEscape'));
    assert.ok(script);
    const originalListener = w.addEventListener.bind(w);
    let onTrustedInput;
    w.addEventListener = (name,listener,options) => {
      if(name==='input')onTrustedInput=listener;
      return originalListener(name,listener,options);
    };
    w.eval(script.textContent);
    const press = (target, params = {}) => {
      const ev = new w.KeyboardEvent('keydown', { key:'Escape', bubbles:true, cancelable:true, ...params });
      target.dispatchEvent(ev);
      while (flush.length) flush.shift()();
      return ev;
    };
    assert.equal(press(field, { repeat:true }).defaultPrevented, true, 'native modal defaults cannot repeat');
    assert.equal(press(field, { repeat:true, isComposing:true }).defaultPrevented, false, 'leave IME alone');
    assert.deepEqual(forwarded, []);
    // A generated page can dismiss its native modal during the same key event
    // without setting preventDefault on that original event.
    doc.addEventListener('keydown', () => { modal = false; dialog.removeAttribute('open'); }, { once:true });
    assert.equal(press(field).defaultPrevented, false, 'first press is left to Chromium/the page');
    assert.deepEqual(forwarded, [], 'a modal present at capture takes the press even when gone by bubble');
    assert.equal(field.value, 'Unsent draft');
    assert.equal(press(outside, { repeat:true }).defaultPrevented, true);
    assert.deepEqual(forwarded, [], 'held repeats cannot leave the document or trigger a second native close');

    const eat = ev => ev.preventDefault();
    outside.addEventListener('keydown', eat, { once:true });
    press(outside);
    outside.addEventListener('keydown', ev => ev.stopPropagation(), { once:true });
    press(outside);
    // A regular <dialog open> without showModal is modeless and must not
    // override Escape on its own. An idle iframe can still exit its preview.
    dialog.setAttribute('open', '');
    assert.equal(press(outside, { isComposing:true }).defaultPrevented, false);
    const host = doc.createElement('div');
    doc.body.append(host);
    const shadow = host.attachShadow({mode:'open'});
    shadow.innerHTML = '<dialog><button>Owned shadow modal</button></dialog>';
    const shadowDialog = shadow.querySelector('dialog');
    const original = shadowDialog.matches.bind(shadowDialog);
    shadowDialog.matches = sel => sel === 'dialog:modal' ? true : original(sel);
    assert.equal(press(shadowDialog.firstElementChild, { composed:true }).defaultPrevented, false);
    assert.deepEqual(forwarded, [], 'an open shadow path can establish native ownership');
    w.addEventListener('keydown', () => { modal = true; }, { once:true });
    press(outside);
    assert.deepEqual(forwarded, [], 'a modal opened late in this key event stays open');
    modal = false;
    press(outside);
    assert.deepEqual(forwarded, ['escape']);
    press(outside);
    assert.deepEqual(forwarded, ['escape', 'escape'], 'separate Escape presses are not debounced');
    forwarded.length=0;

    const pop=doc.createElement('div');
    pop.setAttribute('popover','auto');
    Object.defineProperty(pop,'popover',{value:'auto',writable:true});
    const popMatches=pop.matches.bind(pop);
    pop.matches=sel=>sel===':popover-open'||popMatches(sel);
    doc.body.append(pop);
    assert.equal(press(outside).defaultPrevented,false);
    assert.deepEqual(forwarded,[],'native auto popover owns its first key');
    pop.popover='manual';
    press(outside);
    assert.deepEqual(forwarded,['escape'],'manual popovers do not capture Escape');
    forwarded.length=0;pop.remove();

    // jsdom cannot deliver trusted retargeted input. Model the observable
    // outside a closed root without accessing its private content.
    const opaque=doc.createElement('div'); opaque.tabIndex=0; doc.body.append(opaque);opaque.focus();
    const matches=opaque.matches.bind(opaque);
    opaque.matches=sel=>sel===':focus-within'||matches(sel);
    onTrustedInput({target:opaque,composedPath:()=>[opaque],composed:true,isTrusted:true});
    assert.equal(press(opaque).defaultPrevented,false);
    assert.equal(press(opaque,{repeat:true}).defaultPrevented,true,'a second opaque native layer cannot consume a repeat');
    assert.deepEqual(forwarded,[],'retain the edited opaque host');
    outside.focus();opaque.focus();press(opaque);
    assert.deepEqual(forwarded,['escape'],'moving outside clears the conservative edit guard');

    forwarded.length=0;
    // Opaque native top-layer focus can match :focus without :focus-within.
    // A fresh key belongs to the layer even before any edit reaches its host.
    opaque.matches=sel=>sel===':focus-within'?false:matches(sel);
    assert.equal(press(opaque).defaultPrevented,false);
    assert.deepEqual(forwarded,[],'untouched opaque top layer owns its first Escape');
    opaque.matches=matches;

    // A native default may restore focus to a trigger elsewhere in the
    // document. This key was used by the page even when its layer is opaque.
    outside.focus();opaque.focus();
    opaque.addEventListener('keydown',()=>outside.focus(),{once:true});
    press(opaque);
    assert.deepEqual(forwarded,[],'focus restoration preserves the original document');
    press(outside);
    assert.deepEqual(forwarded,['escape'],'a new press on the exposed ordinary control exits');
    forwarded.length=0;
    const editable=doc.createElement('div');editable.tabIndex=0;doc.body.append(editable);editable.focus();
    Object.defineProperty(editable,'isContentEditable',{value:true});
    onTrustedInput({target:editable,composedPath:()=>[editable],composed:true,isTrusted:true});
    press(editable);
    assert.deepEqual(forwarded,['escape'],'a normal rich-text control keeps the existing deliberate shortcut');
    forwarded.length=0;
    const visibleHost=doc.createElement('div');doc.body.append(visibleHost);
    const visibleRoot=visibleHost.attachShadow({mode:'open'});
    const visibleField=doc.createElement('input');visibleRoot.append(visibleField);visibleField.focus();
    assert.equal(doc.activeElement,visibleHost);
    assert.equal(visibleRoot.activeElement,visibleField);
    onTrustedInput({target:visibleHost,composedPath:()=>[visibleField,visibleRoot,visibleHost],composed:true,isTrusted:true});
    press(visibleField,{composed:true});
    assert.deepEqual(forwarded,['escape'],'an ordinary control in a visible open root is not an opaque frame');
  });
});

test('a repeated Escape cannot dismiss the Report Find drawer or close the Report after it', async (t) => {
  const html = fs.readFileSync(path.join(__dirname, '../../code/src/renderer/pages/report.html'), 'utf8');
  const dom = new JSDOM(html,{runScripts:'outside-only',pretendToBeVisual:true,
    url:'https://fixture.test/report.html?overlay=1&chat=sample&i=0'});
  const w=dom.window,d=w.document;
  t.after(()=>w.close());
  const calls=[];
  w.dexerion={invoke:async name=>{
    if(name==='dex:ai-chat-open')return {id:'sample',messages:[{artifact:{kind:'report',title:'Escape fixture',
      blocks:[{type:'paragraph',text:'Keep the original report'}]}}]};
    calls.push(name);
    if(name==='dex:overlay-fullscreen-state')return false;
    if(name==='dex:report-overlay-close')return true;
    throw Error('Unexpected Report fixture IPC: '+name);
  }};
  for(const name of ['preview-menu.js','ai-markdown.js','ai-artifacts.js','report-editor.js']){
    w.eval(fs.readFileSync(path.join(__dirname,'../../code/assets',name),'utf8'));
  }
  await w.eval(d.querySelector('script:not([src])').textContent);
  assert.equal(d.querySelector('#wrap .dxa-report-title')?.textContent,'Escape fixture');
  const drawer=d.getElementById('panelSearch'), search=d.getElementById('searchInput');
  d.getElementById('btnSearch').click();
  assert.equal(d.activeElement,search);
  assert.equal(drawer.getAttribute('aria-hidden'),'false');
  const escape=async repeat=>{
    const e=new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true,repeat});
    d.activeElement.dispatchEvent(e);
    await new Promise(resolve=>setImmediate(resolve));
    return e;
  };
  assert.equal((await escape(true)).defaultPrevented,true);
  assert.equal(drawer.getAttribute('aria-hidden'),'false');
  assert.deepEqual(calls,[]);
  await escape(false);
  assert.equal(drawer.getAttribute('aria-hidden'),'true');
  assert.deepEqual(calls,[],'a first intentional press only closes Find');
  await escape(true);
  assert.deepEqual(calls,[],'additional repeat packets cannot close the Report');
  await escape(false);
  assert.deepEqual(calls,['dex:overlay-fullscreen-state','dex:report-overlay-close']);
});

function previewFixture(t, search, lookup) {
  const html = fs.readFileSync(path.join(__dirname, '../../code/src/renderer/pages/artifact.html'), 'utf8');
  const { window: w } = new JSDOM(html, { runScripts: 'outside-only' });
  t.after(() => w.close());
  const d = w.document, calls = [], rendered = [], location = { search };
  w.eval(fs.readFileSync(path.join(__dirname, '../../code/assets/preview-menu.js'), 'utf8'));
  w.eval(source);
  const render = w.DexArtifacts.renderBody;
  w.DexArtifacts.renderBody = (el, artifact, opts) => {
    rendered.push(artifact.title);
    return render(el, artifact, opts);
  };
  w.dexerion = { invoke: async (name, arg) => {
    calls.push([name, arg]);
    if (name === 'dex:ai-chats-list') return [{ id: 'A' }];
    if (name === 'dex:ai-chat-open') return arg === 'A' ? previewChat('A') : lookup(arg);
    return false;
  }};
  const run = () => w.Function('location', 'return ' + d.querySelector('script:not([src])').textContent.trim())(location);
  return { d, calls, rendered, location, run, button: id => d.getElementById(id) };
}

function previewChat(id) {
  return { id, messages: [0, 1].map(i => ({
    id: id + i, artifact: { kind: 'site', title: id + i, html: '<main>Fixture</main>' },
  })) };
}

test('an unavailable Website never borrows a different chat or message', async t => {
  const cases = [
    ['rejected', () => { throw Error('Chat not found.'); }],
    ['missing', () => null],
    ['wrong owner', () => previewChat('A')],
    ['no owner', () => ({ messages: previewChat('B').messages })],
    ['invalid messages', () => ({ id: 'B', messages: { 1: previewChat('B').messages[1] } })],
    ['missing artifact', () => ({ id: 'B', messages: [previewChat('B').messages[0], {}] })],
    ['empty site', () => ({ id: 'B', messages: [null, { artifact: { kind: 'site' } }] })],
    ['wrong overlay kind', () => ({ id: 'B', messages: [null, { artifact: { kind: 'report' } }] })],
    ['invalid artifact', () => ({ id: 'B', messages: [null, { artifact: { kind: 'unknown' } }] })],
  ];
  for (const query of ['chat=B', 'i=1', 'chat=&i=1', 'chat=B&chat=A&i=1', 'chat=B&i=0&i=1',
    ...['', '2', '-1', '1.0', '1e0', ' 0', '9007199254740992'].map(i => 'chat=B&i=' + i)]) {
    cases.push([query, previewChat, query]);
  }
  for (const [name, lookup, query = 'chat=B&i=1'] of cases) await t.test(name, async t => {
    const f = previewFixture(t, '?' + query + '&overlay=1', lookup);
    await f.run();
    assert.deepEqual(f.rendered, []);
    assert.match(f.d.querySelector('.dxa-page-empty').textContent, /No artifact found/);
    assert.equal(f.button('btnOpenTab').hidden, true);
    f.button('btnOpenTab').click();
    assert.ok(f.calls.every(([name, id]) => name === 'dex:ai-chat-open' && id === 'B'));
    f.button('btnCloseOverlay').click();
    assert.equal(f.calls.at(-1)[0], 'dex:site-overlay-close');
  });
});

test('Website preview keeps its resolved message, focus and unsaved input across menu toggles', async t => {
  for (const [query, title] of [['?chat=B&i=0', 'B0'], ['?chat=B&i=1&overlay=1', 'B1'], ['?overlay=1', 'A1']]) {
    const f = previewFixture(t, query, previewChat);
    await f.run();
    assert.deepEqual(f.rendered, [title]);
    const frame = f.d.querySelector('iframe');
    const input = frame.contentDocument.createElement('input');
    frame.contentDocument.body.append(input);
    input.value = 'local draft';
    f.button('hidePreviewMenu').click();
    assert.equal(f.d.activeElement, f.button('showPreviewMenu'));
    f.button('showPreviewMenu').click();
    assert.equal(f.d.activeElement, f.button('hidePreviewMenu'));
    assert.equal(f.d.querySelector('iframe').contentDocument.querySelector('input'), input);
    assert.equal(input.value, 'local draft');
    if (query.includes('overlay')) {
      f.button('btnOpenTab').click();
      assert.deepEqual(f.calls.at(-1), ['dex:new-tab', 'dexerion://artifact?chat=' + title[0] + '&i=' + title[1]]);
    } else assert.equal(f.button('btnOpenTab').hidden, true);
  }
});

test('a late Website lookup cannot replace the next preview draft', async t => {
  let finish;
  const f = previewFixture(t, '?chat=B&i=0', () => new Promise(resolve => { finish = resolve; }));
  const first = f.run();
  f.location.search = '?chat=A&i=1';
  await f.run();
  const frame = f.d.querySelector('iframe');
  const draft = frame.contentDocument.createElement('textarea');
  frame.contentDocument.body.append(draft);
  draft.value = 'newer input';
  finish(previewChat('B'));
  await first;
  assert.deepEqual(f.rendered, ['A1']);
  assert.equal(f.d.querySelector('iframe'), frame);
  assert.equal(frame.contentDocument.querySelector('textarea').value, 'newer input');
});

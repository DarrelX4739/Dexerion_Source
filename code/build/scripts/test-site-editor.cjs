'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const folder = path.join(__dirname,'../../code');
const {save,validateFiles} = require(path.join(folder,'src/main/site-editor'));
const {artifactRevisionPrompt} = require(path.join(folder,'src/main/ai-artifacts'));
const base = () => ({kind:'site',title:'A website',files:[{path:'index.html',content:'<!doctype html><title>One</title><main>Saved</main>'},{path:'styles.css',content:'body { color: teal; }'}]});
test('numeric-only preview hashes keep a stable DNS-shaped origin without renaming older hosts', () => {
  const { registerSiteArtifact, resolveSiteRequest } = require(path.join(folder, 'src/main/ai-site-host'));
  const registry = new Map();
  const filesFor = title => [
    { path: 'index.html', content: '<!doctype html><h1>' + title + '</h1><button id="probe">Apply</button><script src="index.js"></script>' },
    { path: 'index.js', content: 'document.getElementById("probe").onclick=()=>document.body.dataset.applied=1;' },
  ];
  const before = registerSiteArtifact(registry, { files: filesFor('First title') });
  assert.equal(before.id, '780419d8', 'a working existing origin retains its preview storage');
  const edited = registerSiteArtifact(registry, { files: filesFor('Newest title') });
  assert.equal(edited.id, 'site-06085700', 'Chromium must not parse an all-digit hash as IPv4');
  assert.equal(registerSiteArtifact(registry, { files: filesFor('Newest title') }).id, edited.id);
  const { hostname, pathname } = new URL(edited.url);
  const served = resolveSiteRequest(registry, hostname, pathname);
  assert.equal(served.status, 200);
  assert.match(served.body, /Newest title/);
});
test('source saves are atomic, versioned and preserve manual source including outer whitespace', () => {
  const current=base(), files=current.files.map(f=>({...f}));
  files[1].content='\n  body { color: red; }\n';
  const r=save(current,{baseVersion:1,files});
  assert.equal(r.ok,true); assert.equal(r.artifact.version,2); assert.deepEqual(r.artifact.files,files); assert.equal(r.artifact.history.length,1);
  assert.match(artifactRevisionPrompt(r.artifact,'Make it smaller'),/body \{ color: red; \}/);
  assert.equal(save(r.artifact,{baseVersion:1,files}).ok,false);
  const {applySourceEdit} = require(path.join(folder,'src/main/ai-artifact-edit'));
  assert.equal(applySourceEdit(r.artifact,{baseVersion:1,files}).ok,false,'a stale chat-card edit cannot replace a newer workspace save');
  const renderer = require(path.join(folder,'assets/ai-artifacts'));
  assert.equal(renderer.sanitize(r.artifact).version,2,'opening the saved conversation must retain its current source version');
  assert.equal(current.files[1].content,'body { color: teal; }');
});
test('editor rejects the whole draft rather than silently omitting unsafe, blank, duplicate, overly long or excess files',() => {
  const current=base(); for(const row of [{path:'bad.exe',content:'abc'}, {path:'../bad.js',content:'abc'},{path:'index.html',content:'again'},{path:'foo.css',content:' '},{path:'foo.css',content:'a'.repeat(120001)}]) {
    assert.equal(save(current,{baseVersion:1,files:[...current.files,row]}).ok,false);
  }
  assert.notEqual(validateFiles(Array.from({length:25},(_,i)=>({path:i+'.txt',content:'x'})),true),'');
  assert.equal(validateFiles([{path:'empty.js',content:''}],true),'');
  assert.equal(save(current,{baseVersion:1,files:[{path:'only.json',content:'{}'}]}).ok,false);
});
test('an explicit profile commit leaves the previous artifact and exact metadata on failure', () => {
  const { commitArtifact } = require(path.join(folder,'src/main/site-editor'));
  const initial=base(), next=save(initial,{baseVersion:1,files:initial.files}).artifact;
  const message={artifact:initial}, chat={updatedAt:123,messages:[message]};
  const rejected = commitArtifact(chat,message,next,()=>{
    assert.equal(message.artifact,next,'the disk writer serializes the proposed complete chat');
    return false;
  });
  assert.equal(rejected,false);
  assert.equal(message.artifact,initial);
  assert.equal(Object.hasOwn(message,'editedAt'),false);
  assert.equal(chat.updatedAt,123);
  message.editedAt=456;
  assert.equal(commitArtifact(chat,message,next,()=>{throw new Error('temporary failure');}),false);
  assert.equal(message.editedAt,456);
  assert.equal(commitArtifact(chat,message,next,()=>true),true);
  assert.equal(message.artifact,next);
  assert.equal(message.editedAt,chat.updatedAt);
});
test('Code only: give narrow side-by-side layouts the full viewport and restore docking when room returns', () => {
  const { presentation } = require(path.join(folder,'src/main/site-editor'));
  const dock = (x,width) => ({x,y:62,width,height:456});
  for (const width of [480,600]) {
    for (const rail of [46,208]) {
      const rect = dock(rail,Math.max(0,width-rail-480));
      const covered = presentation({width,dock:rect,aiOpen:true});
      assert.deepEqual(covered,{canSwitch:true,chatVisible:false,coversChat:true,bounds:dock(0,width)});
      const chat = presentation({width,dock:rect,aiOpen:true,chatSelected:true});
      assert.equal(chat.chatVisible,true); assert.equal(chat.coversChat,false);
    }
  }
  const wide = dock(208,592);
  assert.deepEqual(presentation({width:1280,dock:wide,aiOpen:true,chatSelected:true}), {canSwitch:false,chatVisible:false,coversChat:false,bounds:wide});
  const closed = presentation({width:480,dock:dock(208,272),aiOpen:false,chatSelected:true});
  assert.deepEqual(closed,{canSwitch:false,chatVisible:false,coversChat:false,bounds:dock(0,480)});
  const usable = dock(100,360);
  assert.equal(presentation({width:900,dock:usable,aiOpen:true}).bounds, usable);
});
test('narrow Report or Website retains the native work surface and temporarily excludes covered Chat from focus', t => {
  const browser = readFileSync(path.join(folder,'src/main/browser.js'),'utf8');
  const renderer = readFileSync(path.join(folder,'src/renderer/ai-sidebar.js'),'utf8');
  const slice = (source, start, end) => {
    const first = source.indexOf(start), last = source.indexOf(end,first);
    assert.ok(first >= 0 && last > first,start);
    return source.slice(first,last);
  };
  const choose = (start,end) => slice(browser,start,end);
  const report = new Map(), site = new Map();
  const {overlayViewBounds,reportOverlayBounds,syncArtifactPreviewCoverage,focusOpenedArtifactPreview,restoreCoveredChatFocus} =
    new Function('reportOverlayState','siteOverlayState','chromeH','railW','aiUiPrefs','accData',
      'AI_SIDEBAR_W','AI_SIDEBAR_MIN_W','AI_SIDEBAR_MAX_W','uiZoom','S', [
        choose('  function reportOverlayBounds(st)', '  function editorPresentation'),
        choose('  function editorPresentation', '  // Tell the overlay page that fullscreen changed.'),
        choose('  function aiSidebarWidth(st', '  // One rule for "may a run act here?"'),
        'return {overlayViewBounds,reportOverlayBounds,...(typeof syncArtifactPreviewCoverage==="function" ? {syncArtifactPreviewCoverage,focusOpenedArtifactPreview,restoreCoveredChatFocus} : {})};',
      ].join('\n'))(report,site,()=>52,st=>st.rail,()=>({width:480}),()=>({}),480,320,720,
        require('../../code/src/main/ui-zoom'),{settings:{uiZoom:5}});
  let width = 800, focused = 'Chat', foreground = true;
  const events = [];
  const dom = new JSDOM('<button id="outside">Outside</button><aside><input></aside><button id="back">Back</button>');
  t.after(()=>dom.window.close());
  const doc = dom.window.document, panel = doc.querySelector('aside'), input = panel.querySelector('input');
  const outside=doc.querySelector('#outside'), backToCode=doc.querySelector('#back'), listeners=new Map();
  input.value='unsent draft';
  const st={id:1,rail:48,aiOpen:true,win:{getContentBounds:()=>({width,height:540}),isVisible:()=>true,
    isFocused:()=>foreground,isMinimized:()=>false,webContents:{
      focus:()=>{focused='Chat';}, send:(name,msg)=>{events.push(msg);listeners.get(name)(msg);},
    }}};
  // Verify the exact native bounds math before setting up a coverage receiver.
  for(const [host,dockWidth] of [[1200,672],[800,336],[754,314],[651,264],[650,176],[550,176],[520,152]]) {
    width=host;
    assert.equal(reportOverlayBounds(st).width,dockWidth,'keep Code and ordinary shared docking');
    assert.deepEqual(overlayViewBounds(st,{fullscreen:false}),{x:48,y:52,width:dockWidth>=300?dockWidth:host-48,height:488});
  }
  assert.deepEqual(overlayViewBounds(st,{fullscreen:true}),{x:0,y:0,width:520,height:540});
  new Function('panel','input','backToCode','window',
    slice(renderer,'  let editorCoversChat', "  window.dexerion.on('dex:site-editor-open-failed'"))(
    panel,input,backToCode,{dexerion:{on:(name,listener)=>listeners.set(name,listener)}});
  for (const [kind,records] of [['Report',report],['Website',site]]) {
    const rec={view:{webContents:{isDestroyed:()=>false,isFocused:()=>focused===kind,focus:()=>{focused=kind;}}}};
    records.set(st.id,rec);
     focusOpenedArtifactPreview(st,rec);
    assert.equal(focused,kind);
    assert.ok(panel.inert && panel.hasAttribute('data-artifact-preview-covered'));
    assert.equal(input.value,'unsent draft');
    outside.focus();
    width=754;
    syncArtifactPreviewCoverage(st);
    assert.equal(doc.activeElement,outside,'widening must not steal shell focus');
    assert.equal(panel.inert,false);
    width=520;
    syncArtifactPreviewCoverage(st);
    assert.equal(focused,kind,'resize never refocuses');
    let restore=restoreCoveredChatFocus(st,rec);
    records.delete(st.id);
    syncArtifactPreviewCoverage(st,restore);
    assert.equal(panel.inert,false);
    assert.equal(doc.activeElement,input,'explicit owner Exit restores Chat');
    assert.equal(input.value,'unsent draft');
  }
  const live={view:{webContents:{isDestroyed:()=>false,isFocused:()=>false}}};
  report.set(st.id,live);
  syncArtifactPreviewCoverage(st);
  listeners.get('dex:site-editor-presentation')({chatVisible:false,coversChat:true});
  outside.focus();
  report.clear();
  syncArtifactPreviewCoverage(st);
  assert.ok(panel.inert,'an independent Code coverage still applies');
  listeners.get('dex:site-editor-presentation')({chatVisible:true,coversChat:false});
  assert.equal(panel.inert,false);
  assert.equal(backToCode.hidden,false);
  st.aiOpen=false;report.set(st.id,live);
  syncArtifactPreviewCoverage(st);
  assert.equal(events.at(-1).coversChat,false);
  assert.equal(overlayViewBounds(st,live).width,472);
});
test('a compact resize transfers from actual Chat focus once, not address or a replaced preview', async t => {
  const browser = readFileSync(path.join(folder,'src/main/browser.js'),'utf8');
  const at=(start,end)=>{
    const i=browser.indexOf(start), j=browser.indexOf(end,i);
    assert.ok(i>=0&&j>i,start);
    return browser.slice(i,j);
  };
  const winMap = new Map(), reports = new Map(), sites = new Map(), snips = new Map();
  const shellUrl='file:///owned-fixture/shell.html';
  const {syncArtifactPreviewCoverage,restoreCoveredChatFocus}=new Function(
    'windows','reportOverlayState','siteOverlayState','snipState','nativeShellUrl','chromeH','railW','aiSidebarWidth','execTimeout',[
      at('  function reportOverlayBounds(st)', '  function editorPresentation'),
      at('  const MIN_DOCKED_PREVIEW_W', '  // Tell the overlay page that fullscreen changed.'),
      'return {syncArtifactPreviewCoverage,restoreCoveredChatFocus};',
    ].join('\n'))(winMap,reports,sites,snips,shellUrl,()=>52,()=>48,()=>480,(p,ms)=>{
      assert.equal(ms,300);
      return p;
    });
  const dom=new JSDOM('<input id="address"><aside id="ai-sidebar"><textarea></textarea></aside>',{pretendToBeVisual:true});
  t.after(()=>dom.window.close());
  const doc=dom.window.document, panel=doc.getElementById('ai-sidebar'), input=panel.querySelector('textarea'), address=doc.getElementById('address');
  input.value='same unsent draft';
  let width=920, front=true, minimized=false, shown=true, focused='', children=[];
  const pending=[], paints=[], moves=[];
  const owner={id:1,accountId:'one',aiOpen:true,win:{
    isDestroyed:()=>false,isVisible:()=>shown,isMinimized:()=>minimized,isFocused:()=>front,
    contentView:{get children(){return children;}},
    getContentBounds:()=>({width,height:640}),
    webContents:{focus:()=>{focused='shell';},send:(_,payload)=>{
      paints.push(payload); panel.inert=payload.coversChat;
      if(payload.focusChat) input.focus();
    },mainFrame:{url:shellUrl,executeJavaScript:source=>new Promise((resolve,reject)=>pending.push({
      eval:()=>resolve(new Function('document','return '+source)(doc)), reject,
    }))}},
  }};
  winMap.set(owner.id,owner);
  const add=(kind,{fullscreen=false,editorOwner=null}={})=>{
    const records=kind==='Report'?reports:sites, page=kind==='Report'?'report':'artifact';
    const url='dexerion://'+page+'?chat=owned-fixture&overlay=1';
    const rec={url,fullscreen,editorOwner,view:{getVisible:()=>shown,getBounds:()=>({width:width-48,height:588}),
      webContents:{isDestroyed:()=>false,isFocused:()=>focused===kind,mainFrame:{url},
        focus:()=>{focused=kind;moves.push(kind);},
      },
    }};
    records.set(owner.id,rec);
    children=[rec.view];
    return rec;
  };
  const layout=w=>{width=w;syncArtifactPreviewCoverage(owner,false,false,true);};
  const finish=async action=>{
    assert.equal(pending.length,1);
    action(pending.shift());
    await new Promise(resolve=>setImmediate(resolve));
  };
  for(const kind of ['Report','Website']) {
    const rec=add(kind);
    input.focus();
    const paintCount=paints.length,movesBefore=moves.length;
    layout(520); layout(518); // a second small resize cannot try again
    assert.equal(paints.length,paintCount,'do not make the focused Chat inert before its focus proof');
    await finish(proof=>proof.eval());
    assert.equal(focused,kind);
    assert.equal(paints.length,paintCount+1);
    assert.equal(moves.length,movesBefore+1);
    assert.equal(panel.inert,true);
    assert.equal(input.value,'same unsent draft');
    layout(920);
    assert.equal(focused,kind,'widening never hands focus back to Chat');
    assert.equal(panel.inert,false);
    input.focus(); layout(520);
    await finish(proof=>proof.eval());
    const restore=restoreCoveredChatFocus(owner,rec);
    reports.clear(); sites.clear(); children=[];
    syncArtifactPreviewCoverage(owner,restore);
    assert.equal(doc.activeElement,input,'explicit Exit restores the existing composer');
    assert.equal(input.value,'same unsent draft');
    layout(920);
  }
  for(const negative of ['address','later address','widened','replaced','renavigated','lost window','minimized','rejected','Code','fullscreen','behind menu']) {
    const before=moves.length;
    const rec=add('Report');
    (negative==='address'?address:input).focus();
    if(negative==='Code') add('Website',{editorOwner:{}});
    if(negative==='fullscreen') rec.fullscreen=true;
    if(negative==='behind menu') children.push({webContents:{}});
    layout(520);
    if(['Code','fullscreen','behind menu'].includes(negative)) assert.equal(pending.length,0);
    else await finish(proof=>{
      if(negative==='later address') address.focus();
      if(negative==='widened') layout(920);
      if(negative==='replaced') add('Website');
      if(negative==='renavigated') rec.view.webContents.mainFrame={url:rec.url};
      if(negative==='lost window') front=false;
      if(negative==='minimized') minimized=true;
      if(negative==='rejected') proof.reject(new Error('shell not available'));
      else proof.eval();
    });
    assert.equal(moves.length,before,negative);
    if(negative==='address'||negative==='later address') assert.equal(doc.activeElement,address);
    front=true; minimized=false; reports.clear(); sites.clear(); children=[]; layout(920);
    assert.equal(panel.inert,false);
  }
  add('Report'); input.focus();
  width=520;
  syncArtifactPreviewCoverage(owner,false,true);
  assert.equal(pending.length,0,'shell replay publishes coverage but never steers focus');
});

const html=readFileSync(path.join(folder,'src/renderer/pages/site-editor.html'),'utf8'), script=readFileSync(path.join(folder,'assets/site-editor.js'),'utf8');
async function mount(t, state) {
  const dom=new JSDOM(html,{runScripts:'outside-only',pretendToBeVisual:true,url:'https://example.invalid/'});
  t.after(()=>dom.window.close()); const w=dom.window, d=w.document;
  w.dexerion={invoke:async (ch,p) => {
    if (ch==='dex:site-editor-load') return {artifact:state.art,draft:state.draft,canSwitch:state.canSwitch,sessionOnly:state.sessionOnly};
    if (ch==='dex:site-editor-show-chat') {state.switched = true; return true;}
    if (ch==='dex:site-editor-close') { state.closeCalls?.push(p); state.draft=p; return {ok:true}; }
    if (ch==='dex:site-editor-save') {
      state.saveCalls?.push(p);
      if (state.diskFailed) return {ok:false,error:'The changes could not be written to disk. Your draft is unchanged.'};
      const r=save(state.art,p); if(r.ok) {state.art=r.artifact;state.draft=null;} return {...r, sessionOnly:state.sessionOnly};
    }
    if (ch==='dex:ai-site-serve') {
      state.serves.push(p.artifact.files);
      const result=id=>({ok:true,id,entry:'index.html',pages:['index.html']});
      return state.serveReply ? state.serveReply(state.serves.length,result) : result('1234abcd');
    }
    throw new Error('Unexpected '+ch);
  }};
  w.eval(script); await new Promise(r=>setTimeout(r,25));
  return {w,d,sel:id=>d.getElementById(id),flush:()=>new Promise(r=>setTimeout(r,25))};
}
test('real editor DOM: Escape restores disclosure focus only from inside and never saves a draft',async(t)=>{
  const state={art:base(),draft:null,serves:[],closeCalls:[],saveCalls:[]};
  const {w,d,sel}=await mount(t,state);
  const actions=sel('actions'), summary=actions.querySelector('summary'), input=sel('newpath'), file=sel('file');
  const textarea=d.querySelector('textarea:not([hidden])');
  const dirty='<!doctype html><main>Unsaved keyboard draft</main>';
  textarea.value=dirty;
  textarea.dispatchEvent(new w.Event('input'));
  assert.equal(sel('state').textContent,'Unsaved changes');
  const saved=state.art;
  const focus=summary.focus.bind(summary), moves=[];
  summary.focus=options=>{ moves.push(options); focus(options); };
  const escape=(target,isComposing=false)=>{
    assert.equal(d.activeElement,target);
    const event=new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true,isComposing});
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };

  actions.open=true; input.focus();
  assert.equal(escape(input,true),false);
  assert.equal(actions.open,true);
  assert.equal(d.activeElement,input);
  assert.equal(escape(input),true);
  assert.equal(actions.open,false);
  assert.equal(d.activeElement,summary);
  assert.equal(moves.length,1);
  assert.equal(moves[0].preventScroll,true);

  actions.open=true;
  assert.equal(escape(summary),true);
  assert.equal(d.activeElement,summary);
  assert.equal(actions.open,false);
  actions.open=true; file.focus();
  assert.equal(escape(file),true);
  assert.equal(d.activeElement,file);
  assert.equal(actions.open,false);
  assert.equal(moves.length,1);
  assert.equal(escape(file,true),false,'composition cannot dismiss Code either');
  assert.equal(state.closeCalls.length,0);
  assert.equal(state.saveCalls.length,0);
  assert.equal(escape(file),true);
  assert.equal(state.closeCalls.length,1);
  const [{baseVersion,files,active}]=state.closeCalls;
  assert.equal(baseVersion,1);
  assert.equal(active,0);
  assert.equal(files.length,2);
  assert.equal(files[0].path,'index.html');
  assert.equal(files[0].content,dirty);
  assert.equal(files[1].path,saved.files[1].path);
  assert.equal(files[1].content,saved.files[1].content);
  assert.equal(state.saveCalls.length,0);
  assert.equal(state.art,saved);
});
test('real editor DOM: drafts survive file switching + close/reopen, save updates preview, conflicting save does not hide the draft',async(t)=>{
  const state={art:base(),draft:null,serves:[],canSwitch:true};
  let f=await mount(t,state);
  const pick=(f,i)=>{f.sel('file').value=String(i);f.sel('file').dispatchEvent(new f.w.Event('change'));};
  const input=(f,s)=>{const a=f.d.querySelector('textarea:not([hidden])');a.value=s;a.dispatchEvent(new f.w.Event('input'));};
  const html='<!doctype html><title>Edited</title><main>Safe literal &lt;b&gt;</main>';
  input(f,html);pick(f,1);input(f,'body { color: red; }');pick(f,0);
  assert.equal(f.d.querySelector('textarea:not([hidden])').value,html); assert.equal(f.sel('state').textContent,'Unsaved changes');
  assert.equal(f.sel('show-chat').hidden,false);
  f.sel('show-chat').click(); await f.flush();
  assert.equal(state.switched,true); assert.equal(f.d.querySelector('textarea:not([hidden])').value,html);
  await f.flush(); assert.ok(f.sel('highlight').querySelector('.tok-tag')); assert.ok(!f.sel('highlight').querySelector('main'));
  const textrun = f.sel('highlight').firstChild;
  const scroller = f.d.querySelector('textarea:not([hidden])');
  scroller.scrollLeft = 15; scroller.dispatchEvent(new f.w.Event('scroll')); await f.flush();
  assert.equal(f.sel('highlight').firstChild,textrun,'horizontal scrolling reuses the painted token tree');
  assert.match(textrun.style.transform,/-15px/);
  assert.equal(state.serves.length,1,'keystrokes do not continually register iframe hosts');
  f.sel('close').click();await f.flush(); f=await mount(t,state);
  assert.equal(f.d.querySelector('textarea:not([hidden])').value,html);
  assert.equal(f.d.querySelector('iframe').sandbox?.contains?.('allow-top-navigation') || false,false);
  f.d.dispatchEvent(new f.w.KeyboardEvent('keydown',{ctrlKey:true,key:'s',bubbles:true,cancelable:true}));await f.flush();
  assert.equal(state.art.version,2);assert.equal(state.serves.at(-1)[0].content,html);assert.equal(state.art.files[1].content,'body { color: red; }');
  input(f,'another draft');state.art={...state.art,version:3};f.sel('save').click();await f.flush();assert.match(f.sel('status').textContent,/changed elsewhere/);assert.equal(f.sel('state').textContent,'Unsaved changes');
});

test('editor keeps a draft after a write failure and labels successful session-only changes honestly',async(t)=>{
  const state={art:base(),draft:null,serves:[],diskFailed:true,sessionOnly:true};
  const f=await mount(t,state), a=f.d.querySelector('textarea:not([hidden])');
  a.value='<!doctype html><title>Retried</title><main>Draft remains</main>'; a.dispatchEvent(new f.w.Event('input'));
  f.sel('save').click(); await f.flush();
  assert.match(f.sel('status').textContent,/could not be written to disk/); assert.match(a.value,/Draft remains/);
  assert.equal(f.sel('state').textContent,'Unsaved changes'); assert.equal(state.serves.length,1);
  state.diskFailed=false; f.sel('save').click(); await f.flush();
  assert.equal(f.sel('status').textContent,'Saved for this session only.');
  assert.equal(f.sel('state').textContent,'Session only · v2');
  assert.equal(state.serves.length,2);
});


test('a late opening preview registration cannot replace an already saved website version',async(t)=>{
  let completeOld;
  const state={art:base(),draft:null,serves:[],serveReply:(call,result)=>
    call===1 ? new Promise(resolve=>{completeOld=()=>resolve(result('1234abcd'));}) : result('5678defa'),
  };
  const f=await mount(t,state), a=f.d.querySelector('textarea:not([hidden])');
  assert.equal(f.d.querySelector('#viewport iframe'),null,'opening registration is still pending');
  a.value='<!doctype html><title>New page</title><main>Newest saved source</main>';
  a.dispatchEvent(new f.w.Event('input')); f.sel('save').click(); await f.flush();
  const frame=f.d.querySelector('#viewport iframe');
  assert.equal(f.sel('state').textContent,'Saved · v2');
  assert.equal(frame.src,'dexsite://5678defa/index.html');
  completeOld(); await f.flush();
  assert.equal(f.d.querySelector('#viewport iframe'),frame);
  assert.equal(frame.src,'dexsite://5678defa/index.html');
});

test('a saved revision replaces the old remote frame and accepts decimal-prefixed preview hosts', async (t) => {
  const state = { art:base(), draft:null, serves:[], serveReply:(i, reply) => reply(i === 1 ? '1234abcd' : 'site-37970720') };
  const f = await mount(t, state);
  const first = f.d.querySelector('#viewport iframe');
  assert.equal(first.src, 'dexsite://1234abcd/index.html');
  const a = f.d.querySelector('textarea:not([hidden])');
  a.value = '<!doctype html><main>Updated preview</main>';
  a.dispatchEvent(new f.w.Event('input'));
  f.sel('save').click();
  await f.flush();
  const latest = f.d.querySelector('#viewport iframe');
  assert.notEqual(latest, first, 'load a new origin in a fresh browsing context');
  assert.equal(first.isConnected, false);
  assert.equal(latest.src, 'dexsite://site-37970720/index.html');
  assert.equal(latest.getAttribute('sandbox'), 'allow-scripts allow-same-origin allow-forms');
  assert.equal(f.sel('preview-status').hidden, true);
  first.dispatchEvent(new f.w.Event('error'));
  assert.equal(f.sel('preview-status').hidden, true, 'an old host cannot report failure on the replacement');
  f.sel('refresh').click();
  await f.flush();
  assert.equal(f.d.querySelector('#viewport iframe'), latest, 'reload within the same origin retains the frame');
});

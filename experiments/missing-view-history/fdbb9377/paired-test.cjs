'use strict';
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(process.argv[2] || path.join(__dirname,'../../..'));
const file=rel=>fs.readFileSync(path.join(root,rel),'utf8');
const blob=text=>crypto.createHash('sha1').update('blob '+Buffer.byteLength(text)+'\0').update(text).digest('hex');
const flag="  // E-dev experiment only; the default retains the stock navigation probe.\n  const skipMissingNavHistoryProbe = process.env.DEX_E_DEV_SKIP_MISSING_NAV_HISTORY_PROBE === '1';\n";
const wrapped="if (!skipMissingNavHistoryProbe || wc != null) {\n          try { canBack = wc.navigationHistory.canGoBack(); canForward = wc.navigationHistory.canGoForward(); } catch {}\n        }";
const stockProbe="try { canBack = wc.navigationHistory.canGoBack(); canForward = wc.navigationHistory.canGoForward(); } catch {}";
const b=file('code/code/src/main/browser.js');
assert.equal(b.split(flag).length,2,'expected single default-off initializer');
assert.equal(b.split(wrapped).length,2,'expected single scoped wrapper');
const stock=b.replace(flag,'').replace(wrapped,stockProbe);
assert.equal(blob(stock),'6f24835bf157b83250e1ee46788045dd83327ddd','no out-of-scope browser change');
assert.equal(blob(file('code/code/src/main/workspaces.js')),'8ca08995e5ffa50840989ba242effe876a7f6e64');
const workspaces=require(path.join(root,'code/code/src/main/workspaces.js'));
const makeFlag=value=>new Function('process',flag+'return skipMissingNavHistoryProbe;')({env:{DEX_E_DEV_SKIP_MISSING_NAV_HISTORY_PROBE:value}});
for(const disabled of [undefined,'0','true','01','']) assert.equal(makeFlag(disabled),false);
assert.equal(makeFlag('1'),true);
const one=(body,frag)=>{assert.equal(body.split(frag).length,2,frag);return frag;};
const section=(source,from,to)=>{const a=source.indexOf(one(source,from)),end=source.indexOf(one(source,to));assert.ok(end>a);return source.slice(a,end);};
const stockSerial=section(stock,'  function serial(winId) {','  function broadcast(ch, ...args) {');
const trialSerial=section(b,'  function serial(winId) {','  function broadcast(ch, ...args) {');
const tabPatch=section(stock,'  function tabPatch(winId, tabId, patch) {','  // ---------- history (per account) ----------');
const nav1=section(stock,"    wc.on('did-start-loading', () => { tabPatch", "    wc.on('page-title-updated', (e, title) => { tabPatch");
const nav2=section(stock,"    wc.on('did-navigate', (_event, url, status) => {","    textSize.bindTabDocuments(wc,");
const getState=one(b,"  ipcMain.handle('dex:get-state', (e) => { const { st } = needChrome(e); return serial(st.id); });");
const target=one(stockSerial,'try { canBack = wc.navigationHistory.canGoBack(); canForward = wc.navigationHistory.canGoForward(); } catch {}');
function setup(mode, cfg, instrument) {
  let call=target;
  if(instrument)call=call.replace('catch {}',"catch (error) { metrics[wc == null ? 'absentCatches' : 'liveCatches']++; }");
  const resolved=(mode==='stock'?stockSerial:trialSerial).replace(target,call);
  const make=new Function('EventEmitter','workspaceTabs','cfg','structuredClone','skipMissingNavHistoryProbe',[
    'const metrics={sends:0,back:0,forward:0,absentCatches:0,liveCatches:0};',
    'const st={id:1,active:"v0",activeWorkspace:"main",accountId:"account", order:[], tabs:new Map(),groups:new Map(),workspaces:new Map()};',
    'st.workspaces.set("main",{id:"main",name:"Main"});st.workspaces.set("side",{id:"side",name:"Side"});',
    'st.groups.set("g1",{id:"g1",name:"Test group"});',
    'const windows = new Map([[st.id,st]]), receipts=[], events = [];',
    'st.win={webContents:{send(channel,payload){assertState(channel);metrics.sends++;receipts.push(structuredClone(payload));}}};',
    'function assertState(c){if(c!=="dex:state")throw Error("unexpected send "+c);}',
    'const S={settings:{},downloads:[],defaultAccountId:"account"}, DEFAULT_THEME="dark", DEFAULT_ACCENT="teal";',
    'const onboardingThemeDrafts=new Map(), uiZoom={level(){return 5;}}, lastAudioWin=null;',
    'const accData=()=>({bookmarks:{roots:{}}}), accountPublic=id=>({id}), listAccounts=()=>[{id:"account"}], starredShortcuts=()=>({rows:[],more:false});',
    'const uiSkin=()=>"stock", inspectorRect=()=>null, extensions={records:()=>[]}, pomodoro={state:()=>null}, tasksPublic=()=>[];',
    'function add(i, entry={}) { const id="v"+i; const cur={id,title:"Tab "+i,url:"https://example.invalid/start",loading:false, workspaceId:"main",...entry};',
    'cur.view=null;if(entry.undefinedView)delete cur.view;',
    'if(entry.live){const wc=new EventEmitter();const flags={back:i%2===0,forward:i%2!==0};',
    'wc.status=flags; wc.url=cur.url;wc.getURL=()=>wc.url;wc.getTitle=()=>cur.title;wc.isLoadingMainFrame=()=>false;',
    'wc.navigationHistory={canGoBack(){metrics.back++;if(entry.throwBack)throw Error("dead before back");return flags.back;},canGoForward(){metrics.forward++;if(entry.throwForward)throw Error("dead before forward");return flags.forward;}};',
    'cur.view={webContents:wc};}else if(entry.noContents){cur.view={};}',
    'if(!st.tabs.has(id)) st.order.push(id); st.tabs.set(id,cur);return cur; }',
    'for(let i=0;i<cfg.rows.length;i++)add(i,cfg.rows[i]); st.split=cfg.split || null;',
    resolved,tabPatch,
    'const ipcMain={handle(name,fn){this.get = fn;}},needChrome=()=>({st});',
    getState,
    'function attach(tabId) { const wc = st.tabs.get(tabId).view.webContents, winId=st.id; let awaitingDocument=false;',
    'const currentTab=()=>st.tabs.get(tabId), armWatchdog=()=>events.push("arm"), clearWatchdog=()=>events.push("clear");',
    'const firstNoDocument={didCommit:()=>events.push("commit")}, advanceTabCredential=()=>{}, advanceTabIdentifier=()=>{}, tabNet=()=>null;',
    'const shouldRecord=url=>!url.startsWith("dexerion:"),addHistory=(id,row)=>events.push(["history",row.url]),trackTopSite=(id,url)=>events.push(["site",url]);',
    'const clearTabIdentifier=()=>{},clearCredentialChoice=()=>{};',
    nav1,nav2,
    'return wc;}',
    'return {st,receipts,events,metrics,add,attach,pushState,getState:()=>ipcMain.get({}),raw:()=>serial(1)};'
  ].join('\n'));
  return make(EventEmitter,workspaces,cfg,structuredClone,makeFlag(mode==='guard'?'1':undefined));
}
const live=(entry={})=>({live:true,...entry});
const aged=i=> i%2===0 ? {sleeping:true,groupId:'g1'} : {lazy:true,...(i===1?{workspaceId:'side',pinned:true,sidebarBookmarkUrl:'https://example.invalid/pinned'}:{})};
const mixed = {rows:[live(),...Array.from({length:8},(_,j)=>aged(j+1))]};
function navigate(t,n=1){
  const wc=t.attach('v0');
  for(let i=0;i<n;i++){
    wc.emit('did-start-loading');
    wc.url='https://example.invalid/page'+i;
    wc.status.back=true;wc.status.forward=false;
    wc.emit('did-navigate',{},wc.url,200);
    wc.emit('did-finish-load');
    wc.emit('did-stop-loading');
    wc.url+='#route';wc.status.forward=true;
    wc.emit('did-navigate-in-page',{},wc.url,true);
  }
  return [t.events,t.receipts];
}
const cases=[];
function pair(name,cfg,exercise,instrument=false){
  const a=setup('stock',cfg,instrument),off=setup('off',cfg,instrument),x=setup('guard',cfg,instrument),ex=exercise(a),ox=exercise(x);
  const disabled=exercise(off);
  assert.deepEqual(disabled,ex,name+' default off');
  assert.equal(JSON.stringify(disabled),JSON.stringify(ex),name+' default off bytes');
  assert.deepEqual(off.metrics,a.metrics,name+' default off metrics');
  assert.deepEqual(ox,ex,name);
  assert.equal(JSON.stringify(ox),JSON.stringify(ex),name+' projected JSON and key order');
  cases.push(name);return {stock:a.metrics,guard:x.metrics};
}
const countA=pair('exact 4 successful load callbacks plus one main-frame in-page transition, 9 logical 1 live', mixed, t=>{
  const result=navigate(t,6);
  assert.equal(t.receipts.length,30);
  assert.equal(t.receipts[0].tabs.length,9);
  assert.equal(t.receipts[0].tabs[1].pinned,true);
  assert.equal(t.receipts[0].tabs[1].lazy,true);
  assert.deepEqual(t.receipts[0].groups.map(g=>g.id),['g1']);
  assert.equal(t.receipts[0].tabs[2].sleeping,true);
  assert.equal(t.receipts[29].tabs[0].canForward,true);
  return result;
},true);
assert.deepEqual(countA.stock,{sends:30,back:30,forward:30,absentCatches:240,liveCatches:0});
assert.deepEqual(countA.guard,{sends:30,back:30,forward:30,absentCatches:0,liveCatches:0});
const countB=pair('nine entirely live tabs across exact same navigation callbacks', {rows:Array.from({length:9},()=>live())}, t=>navigate(t,6),true);
assert.deepEqual(countB.stock,{sends:30,back:270,forward:270,absentCatches:0,liveCatches:0});
assert.deepEqual(countB.guard,countB.stock);
pair('real get-state returns identical flags for inactive live, missing, foreign-workspace and split tabs',
  {rows:[live(),live(),{workspaceId:'side',pinned:false},{workspaceId:'side',pinned:true,lazy:true},{sleeping:true}],split:['v0','v1']}, t=>{
    const s=t.getState();
    assert.deepEqual(s.split,['v0','v1']);assert.deepEqual(s.tabs.map(x=>x.id),['v0','v1','v3','v4']);
    assert.equal(s.tabs[1].canForward,true);assert.equal(s.tabs[2].canBack,false);assert.equal(s.tabs[0].canBack,true);return s;
  });
const countC=pair('native-call exceptions retain exact stock partial results; absent view and view lacking contents remain false',
  {rows:[live({throwForward:true}),live({throwBack:true}),{undefinedView:true},{noContents:true},{sleeping:true}]}, t=>{
    const s=t.getState();
    assert.deepEqual(s.tabs.map(x=>[x.canBack,x.canForward]),[[true,false],[false,false],[false,false],[false,false],[false,false]]);
    return s;
  },true);
assert.deepEqual(countC.stock,{sends:0,back:2,forward:1,absentCatches:3,liveCatches:2});
assert.deepEqual(countC.guard,{sends:0,back:2,forward:1,absentCatches:0,liveCatches:2});
pair('later view replacement immediately restores live history without caching a false', mixed, t=>{
    const a=t.getState();
    t.add(1,live({pinned:true,lazy:false}));
    t.st.active='v1';
    t.pushState(1);
    const c=t.receipts[0];
    assert.equal(a.tabs[1].canForward,false);assert.equal(c.active,'v1');assert.equal(c.tabs[1].canForward,true);
    return [a,c];
  });
pair('pre-restore empty tabset still emits full empty state', {rows:[]}, t=>{
    t.pushState(1);assert.deepEqual(t.receipts[0].tabs,[]);return [t.receipts,t.getState()];
  });
console.log(JSON.stringify({node:process.version,pairedScenarios:cases.length, cases, mixture:countA, allLive:countB, errors:countC},null,2));

'use strict';
// Cloud-only QA: exact Electron/Chromium renderer and actual Dexerion preload,
// exact renderer assets; synthetic article, fixed clock and main-process data/IPC.
// No installed BrowserWindow, OS menus, live app handlers, credentials, external
// requests or production profile. Usage:
//   node test-ui-native.cjs --output <out> [--electron <pinned binary>]
//   Add --source <app code folder> --ref <SHA> when comparing Git archives.
//   Add --baseline only for the original no-design/no-type-picker capture.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {pathToFileURL}=require('node:url');
const {parseArgs}=require('node:util');
const os=require('node:os');
const {spawnSync}=require('node:child_process');

function runDriver(){
 const {values} = parseArgs({options:{
  electron:{type:'string'},source:{type:'string'},output:{type:'string'},
  ref:{type:'string'},baseline:{type:'boolean'},quick:{type:'boolean'},'workspace-only':{type:'boolean'},'downloads-only':{type:'boolean'},
 }});
 if(!values.output)throw new Error('Required --output <directory>; optional --source <cloned app code directory>, --electron <binary>, --ref <commit>, --baseline, --quick');
 if(values.baseline&&values.quick)throw new Error('Choose one of --baseline or --quick.');
 const electron=values.electron||process.env.DEX_UI_TEST_ELECTRON||require('electron');
 assert.equal(typeof electron,'string','Use --electron with the pinned binary path.');
 const source=path.resolve(values.source||path.join(__dirname,'../../code'));
 const output=path.resolve(values.output);
 assert(fs.statSync(source).isDirectory());
 assert(fs.existsSync(path.join(source,'src/renderer/shell.html')),'Invalid --source: point to the code folder containing preload.js');
 assert(output!==source&&!output.startsWith(source+path.sep),'Save QA results outside repository app source.');
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),'dex-ui-native-test-'));
 const marker=crypto.randomBytes(24).toString('hex');
 const markerFile=path.join(profile,'.fixture-marker');
 fs.writeFileSync(markerFile,marker,{mode:0o600,flag:'wx'});
 const stage=values.baseline?'baseline':values['workspace-only']?'workspaces':values['downloads-only']?'downloads':values.quick?'quick':'all';
 try{
  const p=spawnSync(electron,[
   '--headless','--disable-gpu',
   ...(process.platform==='linux'?['--ozone-platform=headless']:[]),
   '--user-data-dir='+profile,__filename,source,output,stage,
  ],{stdio:'inherit',timeout:110000,windowsHide:true,env:{...process.env,TZ:'UTC',DX_NATIVE_PROFILE:profile,DX_NATIVE_TEST_MARKER:marker,DX_NATIVE_SOURCE_REF:values.ref||''}});
  if(p.error)throw p.error;
  assert.equal(p.status,0,'Electron fixture exited '+(p.signal||p.status));
 }finally{
  // Only delete the specific marked temporary directory just made by this test.
  if(fs.existsSync(markerFile)&&fs.readFileSync(markerFile,'utf8')===marker)fs.rmSync(profile,{recursive:true,force:true,maxRetries:6,retryDelay:120});
 }
}
if(!process.versions.electron){
 runDriver();
 return;
}
const {app,protocol,session,net,WebContentsView,ipcMain}=require('electron');

const [rootArg,outArg,stageArg='all']=process.argv.slice(-3);
const root=path.resolve(rootArg);
const out=path.resolve(outArg);
assert.equal(process.versions.electron,require('../package-lock.json').packages['node_modules/electron'].version,
 'Use the exact Electron version from the tested release lockfile.');
assert(!app.commandLine.hasSwitch('no-sandbox')&&!app.commandLine.hasSwitch('disable-setuid-sandbox')&&!process.env.ELECTRON_DISABLE_SANDBOX,'Sandbox switches must stay enabled');
const profile=path.resolve(app.getPath('userData'));
assert.equal(profile,process.env.DX_NATIVE_PROFILE,'Run through the Node driver only.');
assert.equal(path.dirname(profile),path.resolve(os.tmpdir()),'Only temporary profiles allowed.');
assert(path.basename(profile).startsWith('dex-ui-native-test-'),'Wrong fixture profile directory.');
assert.equal(fs.readFileSync(path.join(profile,'.fixture-marker'),'utf8'),process.env.DX_NATIVE_TEST_MARKER,'Isolated QA profile marker required.');
assert(!out.startsWith(profile+path.sep),'Keep evidence outside the disposable profile.');
assert(fs.existsSync(path.join(root,'preload.js')),'Point --source to app code, not a profile.');
const captureOn=process.env.DX_NATIVE_CAPTURE!=='0';
const testFiles=[
 'preload.js','assets/page-theme.css','assets/page-theme.js','assets/text-size.css','assets/color-disclosure.js','assets/color-disclosure.css',
 'src/main/browser.js','src/main/text-size.js','src/renderer/shell.html','src/renderer/shell.css','src/renderer/tab-rail.css','src/renderer/shell.js','assets/bookmark-tree.js','assets/download-rule-page.js',
 'src/renderer/ai-sidebar.js','assets/ai-artifacts.css','assets/ai-artifacts.js','src/renderer/pages/settings.html','src/renderer/pages/newtab.html','src/renderer/pages/welcome.html','src/renderer/pages/bookmarks.html','src/renderer/pages/downloads.html','src/renderer/pages/history.html'
 ];
const fingerprint = () => Object.fromEntries(testFiles.map(f=>[f,fs.existsSync(path.join(root,f))?crypto.createHash('sha256').update(fs.readFileSync(path.join(root,f))).digest('hex'):null]));
const stage=stageArg;
const isBaseline=stage==='baseline';
const wait=(ms=80)=>new Promise(r=>setTimeout(r,ms));
const pageDir=path.join(root,'src/renderer/pages');
const assetDir=path.join(root,'assets');
const renderer=path.join(root,'src/renderer');
const report={fixture:'native offscreen Electron/WebContentsView; real sandboxed preload and renderer; fake IPC and local synthetic article',
 electron:process.versions.electron, chrome:process.versions.chrome, ref: process.env.DX_NATIVE_SOURCE_REF || '', assertions:[], cases:[], rendererLogs:[]};
const article=`<!doctype html><meta charset="utf-8"><title>Tidal pools</title><style>*{box-sizing:border-box}body{background:#f5f3eb;color:#292b29;margin:0;font:17px/1.55 Georgia,serif}main{max-width:790px;margin:auto;padding:clamp(20px,5vw,65px)}header{font:600 13px/1.4 Arial,sans-serif;letter-spacing:.08em;border-bottom:2px solid;padding-bottom:14px;margin-bottom:clamp(30px,6vw,84px)}h1{font-size:clamp(36px,7vw,82px);line-height:.98;letter-spacing:-.05em;font-weight:400;margin:.16em 0 .25em}small,figcaption{font:12px/1.6 Arial,sans-serif;color:#555b55}h2{font-size:26px;font-weight:normal}p{max-width:55ch}figure{margin:32px 0 24px;padding:20px 0;border-block:1px solid #91968b}svg{width:100%;height:90px;display:block}figcaption{margin-top:10px}</style><main><header>North Coast Field Notes</header><small>Coastal ecology &nbsp; / &nbsp; Field observations</small><h1>Tidal pools</h1><p>Between high and low water, each hollow in the shore keeps a different record of the tide.</p><figure><svg viewBox="0 0 600 90" preserveAspectRatio="none" aria-label="Shore cross section"><path d="M0 15 Q38 10 64 36 T117 32 T172 48 T241 41 T297 60 T365 48 T421 68 T488 59 T548 76 T600 70 V90 H0Z" fill="#c4c7b6" stroke="#535c54" stroke-width="2"/><path d="M0 28H600 M0 65H600" fill="none" stroke="#617875" stroke-dasharray="4 5"/></svg><figcaption>Fig. 1 &nbsp; The intertidal shore in profile</figcaption></figure><h2>Reading the shore</h2><p>Rock pools shelter small communities as the water recedes. Their depth, shade and distance from the open sea influence how quickly the water warms.</p></main>`;
const ids=['Field notebook','Tidal pools','Survey methods','Species register','Coastal observations — northern transect, autumn','Field notebook','Draft manuscript','Tide predictions','Water temperature','Archive catalogue','Reference maps','Coastline atlas','Field recordings','Travel notes','Species index','Research library','Low-water marks','New Tab'];
const makeTabs=(n=18)=>Array.from({length:n},(_,i)=>({
 id:'t'+i,title:i<ids.length?ids[i]:'Supplement '+i+' — observations and superseded drafts',
 url:'https://'+['notebook','fieldnotes','lab','atlas'][i%4]+'.example/'+(i===1?'tidal-pools':'entry-'+i),
 groupId:i>=1&&i<=4?'coast':i>=8&&i<=10?'maps':i>=64&&i<=69?'far':null,
 canBack:true, canForward:false, loading:i===6, sleeping:i===5||i===11,
 ...(i===0?{favicon:'dexerion://assets/logo.png'}:{})
}));
const groups=[{id:'coast',name:'Fieldwork',color:'green'},{id:'maps',name:'Reference',color:'purple'},{id:'far',name:'Comparative notes',color:'orange'}];
const baseState=()=>({active:'t1',workspaces:[{id:'main',name:'Main'}],activeWorkspace:'main',tabs:makeTabs(),groups:groups.slice(0,2).map(x=>({...x})),ui:{theme:'dark',skin:'dexerion',accent:'#1f6f6b',fontSize:'small'},
 account:{id:'fixture-a',name:'Casey',color:'#1f6f6b'},extensions:Array.from({length:2},(_,i)=>({id:'e'+i,name:['Reader','Citations'][i],enabled:true,version:'1'})),
 bookmarksBar:true,bookmarks:{roots:{bar:Array.from({length:6},(_,i)=>({id:'bm'+i,title:i===5?'Long reading reference for a second field site':'Reference '+(i+1),url:'https://reference-'+(i+1)+'.example/'})),other:[]}},
 pomodoro:{phase:'idle',running:false,remainMs:1500000,workMin:25,breakMin:5,sound:'off',volume:45,blocklist:['video.example']},
 pomoAudio:false, aiOpen:false});
const makeTasks=()=>Array.from({length:8},(_,i)=>({
 id:'task'+i,title:i===0?'Draft a complete field observation record':'Field task '+(i+1),
 notes:i===0?'Confirm the priority, dates, and observations before the next field visit.':'Check the reference list before closing.',
 priority:i<=2?'high':i<=5?'medium':'low',done:false,dueMs:Date.UTC(2026,10,29,i),hasTime:i%2===0
}));
const syntheticChat=()=>({
 id:'qa-report-chat',title:'North Coast field briefing',updatedAt:Date.UTC(2026,10,28,15),messageCount:2,
 messages:[{role:'user',text:'Draft a field report from the notebook.',id:'qa-q'},{role:'model',text:'Here is the field briefing.',id:'qa-a',
 artifact:{kind:'report',title:'North Coast field briefing',theme:'clean',paper:'paper',pattern:'solid',font:'neutral',version:1,kicker:'Field brief',summary:'A short synthetic report for offline visual QA.',
 sections:[{heading:'The shoreline',body:'Check the field maps before low tide, and take samples only from the existing marked transect.'},{heading:'Notes for the next visit',body:'Bring the reference atlas and work from the same survey positions.'}]}}]
});
const ui=()=>({theme:'dark',skin:'dexerion',accent:'#1f6f6b',fontSize:'small'});
const cfg={...ui(),searchEngine:'google',welcomeDaily:true,showBookmarksBar:true,memorySaver:true,memoryCapMB:1536, autoUpdate:true};
const views=new Map(), calls=[], seq={count:0};
const pages={newtab:'newtab.html',welcome:'welcome.html',settings:'settings.html',history:'history.html',bookmarks:'bookmarks.html',downloads:'downloads.html',extensions:'extensions.html',accounts:'accounts.html',report:'report.html'};
const mime={'.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2','.json':'application/json','.ico':'image/x-icon','.woff':'font/woff','.mp3':'audio/mpeg'};
protocol.registerSchemesAsPrivileged([{scheme:'dexerion',privileges:{secure:true,supportFetchAPI:true,corsEnabled:true}},{scheme:'qa-fixture',privileges:{standard:true,secure:true}}]);

function firstPartyHtml(file){
 const nonce=crypto.randomBytes(18).toString('base64');
 const clock=`<script nonce="${nonce}">globalThis.Date=class FixtureDate extends Date {
  constructor(...args){super(...(args.length?args:[Date.UTC(2026,10,28,15)]));}
  static now(){return Date.UTC(2026,10,28,15);}
 };</script>`;
 const html=fs.readFileSync(path.join(pageDir,file),'utf8').replace(/<script\b([^>]*)>/gi,(whole,atts)=>/\ssrc\s*=/i.test(atts)?whole:'<script nonce="'+nonce+'"'+atts+'>').replace('<head>','<head>'+(['newtab.html','welcome.html'].includes(file)?clock:''));
 const csp=["default-src 'none'","script-src 'nonce-"+nonce+"' dexerion:","style-src 'unsafe-inline' dexerion:","img-src dexerion: data: blob:","font-src dexerion:","connect-src dexerion:","frame-src dexsite:","base-uri 'none'","form-action 'none'","frame-ancestors 'none'","object-src 'none'"].join('; ');
 return new Response(html,{headers:{'content-type':'text/html; charset=utf-8','content-security-policy':csp,'x-content-type-options':'nosniff','cache-control':'no-cache'}});
}
function installProtocol(ses){
 ses.protocol.handle('qa-fixture',()=>new Response(article,{headers:{'content-type':'text/html;charset=utf-8','content-security-policy':"default-src 'none';style-src 'unsafe-inline'"}}));
 ses.protocol.handle('dexerion',async(req)=>{
  const u=new URL(req.url);
  if(u.hostname!=='assets')return Object.hasOwn(pages,u.hostname)?firstPartyHtml(pages[u.hostname]):new Response('not found',{status:404});
  const f=path.resolve(assetDir,'.'+decodeURIComponent(u.pathname));
  if(!f.startsWith(assetDir+path.sep)||!fs.existsSync(f))return new Response('not found',{status:404});
  const res=await net.fetch(pathToFileURL(f).href);
  const hdr={'access-control-allow-origin':'*','x-content-type-options':'nosniff','cache-control':'no-cache','content-type':mime[path.extname(f)]||res.headers.get('content-type')||'application/octet-stream'};
  return new Response(res.body,{status:res.status,headers:hdr});
 });
 // No external hosts. Report visual URLs/HTML never represent actual navigation destinations.
 ses.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_details,cb)=>cb({cancel:true}));
}

function publish(rec){rec.wc.send('dex:state',rec.state);}
function handle(name,fn){
 ipcMain.handle(name,(e,...args)=>{
  const rec=views.get(e.sender.id); const url=e.senderFrame?.url||'';
  if(!rec||e.senderFrame!==e.sender.mainFrame||!(url.startsWith('file:')||url.startsWith('dexerion:')))throw new Error('Fixture IPC denied');
  calls.push({view:rec.id,name,args});
  return fn(rec,...args);
 });
}
function installIpc(){
 handle('dex:get-state',r=>r.state);
 handle('dex:release-info',()=>({name:'Dexerion S1.0.0'}));
 handle('dex:settings',()=>({...cfg}));
 handle('dex:search-keywords',()=>[]);
 handle('dex:download-rule',r=>r.downloadRule||null);
 handle('dex:download-rule-choose',(r,ext)=>r.downloadRule={extension:ext,folder:'/fixture/Downloads/research-material-with-a-long-folder-name'});
 handle('dex:download-rule-remove',r=>{r.downloadRule=null;return null;});
 handle('dex:settings-save',(r,patch)=>{
  if(patch.fontSize!==undefined&&!['small','medium','large'].includes(patch.fontSize))throw new Error('Unsupported fixture size');
  Object.assign(cfg,patch);
  for(const e of views.values()){
   const p={theme:cfg.theme,accent:cfg.accent,fontSize:cfg.fontSize};
   Object.assign(e.state.ui,p);
   publish(e);e.wc.send('dex:ui-theme',p);
  }
  return {...cfg};
 });
 handle('dex:update-status',()=>({supported:true,build:'0.0.0-fixture'}));
 handle('dex:default-status',()=>({supported:false}));
 handle('dex:ai-status',r=>({provider:'nim',hasKey:r.hasDemoReport,models:[],allModels:r.hasDemoReport?['fixture-only']:[],providers:[],model:r.hasDemoReport?'fixture-only':''}));
 handle('dex:report-overlay-open',()=>true);
 handle('dex:ai-chat-open',(_r,id)=>id==='qa-report-chat'?syntheticChat():null);
 handle('dex:ai-artifact-look',(_r,req)=>({ok:true,artifact:{...syntheticChat().messages[1].artifact,...req.look}}));
 handle('dex:logins',()=>[]);
 handle('dex:history',(_r,needle='')=>[
  {title:'Outcrop diagrams and study protocol',url:'https://fieldnotes.example/study-protocol',at:Date.UTC(2026,10,28,12)},
  {title:'Reference atlas',url:'https://atlas.example/northern-transect',at:Date.UTC(2026,10,28,10)},
  {title:'Coastline photographs',url:'https://archive.example/field-images',at:Date.UTC(2026,10,27,8)}
 ].filter(x=>!needle||x.title.toLowerCase().includes(needle.toLowerCase())));
 handle('dex:downloads',()=>[
 {id:'d0',fileName:'Northern transect – reference atlas.pdf',path:'/fixture/downloads/Northern transect – reference atlas.pdf',state:'progressing',received:45000000,total:100000000,active:true,canResume:true,bytesPerSecond:4242880},
 {id:'d1',fileName:'Field observations.csv',path:'/fixture/downloads/Field observations.csv',state:'completed',received:114688,total:114688,active:false},
 {id:'d2',fileName:'Archive photographs.zip',path:'/fixture/downloads/Archive photographs.zip',url:'https://archive.example/field-images.zip',state:'interrupted',received:3000000,total:10000000,active:false,error:'Connection interrupted'}
 ]);
 handle('dex:confirm',()=>false); // no destructive operation in the test fixture
 for(const n of ['dex:tab-drop','dex:group-add','dex:download-open','dex:download-folder','dex:download-pause','dex:download-cancel','dex:contact','dex:history-delete','dex:bookmark-move'])handle(n,()=>true);
 handle('dex:memory',()=>({usedMB:367,limitMB:1536,tabs:18}));
 handle('dex:ext-icon',()=>null);
 handle('dex:ai-chats-list',r=>r.hasDemoReport?[{...syntheticChat(),messages:undefined}]:[]);
 handle('dex:ai-memory-list',()=>[]);
 handle('dex:ai-ui-get',()=>({showUsage:true,aiLayout:'a',width:480}));
 for(const name of ['dex:ai-models-refresh','dex:ai-prewarm','dex:ai-page-get','dex:ai-site-get','dex:ai-agent-get','dex:ai-caps-get','dex:ai-difficulty-get','dex:ai-take-pending'])handle(name,()=>null);
 handle('dex:ai-history',()=>[]);
 handle('dex:bookmark-favicons',()=>({}));
 handle('dex:reading-save-active',async(r,tab)=>{
  await wait(120);
  return tab===r.state.active?{ok:true,added:true}:{ok:false,error:'Fixture: stale item'};
 });
 handle('dex:suggest',()=>[]);
 handle('dex:chrome-h',(r,n)=>{r.chromeH=n;return true;});
 handle('dex:rail-w',(r,n)=>{r.railW=n;return true;});
 handle('dex:tasks-list',r=>r.tasks);
 handle('dex:tasks-toggle',(r,id,done)=>{const task=r.tasks.find(t=>t.id===id);if(task)task.done=done;return true;});
 handle('dex:ai-toggle',r=>{r.state.aiOpen=!r.state.aiOpen;r.wc.send(r.state.aiOpen?'dex:ai-open':'dex:ai-close');return true;});
 handle('dex:tab-pin',(r,id,value)=>{const t=r.state.tabs.find(t=>t.id===id);if(!t||typeof value!=='boolean')return false;t.pinned=value;t.groupId=null;publish(r);return true;});
 handle('dex:workspace-create',(r,name)=>{
  name=name.trim();if(!name||r.state.workspaces.some(w=>w.name===name))return {error:'Choose another name.'};
  const id='created';r.state.workspaces.push({id,name});r.state.activeWorkspace=id;publish(r);return {id};
 });
 handle('dex:workspace-switch',(r,id)=>{if(!r.state.workspaces.some(w=>w.id===id))return false;r.state.activeWorkspace=id;publish(r);return true;});
 handle('dex:workspace-rename',(r,id,name)=>{const w=r.state.workspaces.find(w=>w.id===id);if(!w||!name.trim())return {error:'Missing name.'};w.name=name.trim();publish(r);return {ok:true};});
 handle('dex:workspace-remove',(r,id)=>{r.state.workspaces=r.state.workspaces.filter(w=>w.id!==id);if(r.state.activeWorkspace===id)r.state.activeWorkspace='main';publish(r);return {ok:true};});
 handle('dex:workspace-finder-tabs',r=>({tabs:r.state.tabs.concat(r.otherTabs||[]),groups:r.state.groups}));
 handle('dex:activate-tab',(r,id)=>{
  const hidden=r.otherTabs?.find(t=>t.id===id);if(hidden){r.state.activeWorkspace=hidden.workspaceId;r.state.tabs.push(hidden);}
  if(r.state.tabs.some(t=>t.id===id)){r.state.active=id;publish(r);}return true;
 });
 handle('dex:close-tab',(r,id)=>{r.state.tabs=r.state.tabs.filter(t=>t.id!==id);if(r.state.active===id)r.state.active=r.state.tabs[0]?.id;publish(r);return true;});
 handle('dex:group-set',(r,id,patch)=>{const g=r.state.groups.find(x=>x.id===id);if(g)Object.assign(g,patch);publish(r);return true;});
 handle('dex:pomo-state',r=>r.state.pomodoro);
 handle('dex:pomo-toggle',r=>{
  const t=r.state.pomodoro;
  t.running=!t.running;
  if(t.phase==='idle')t.phase='work';
  publish(r);
  return t;
 });
 handle('dex:pomo-configure',(r,p)=>{Object.assign(r.state.pomodoro,p);publish(r);return r.state.pomodoro;});
 handle('dex:pomo-skip',r=>{r.state.pomodoro.phase='break';publish(r);return true;});
 handle('dex:pomo-reset',r=>{Object.assign(r.state.pomodoro,baseState().pomodoro);publish(r);return true;});
 handle('dex:ai-sidebar-state',()=>true);
 for(const n of ['dex:nav','dex:navigate','dex:new-tab','dex:menu-open','dex:menu-close','dex:suggest-show','dex:suggest-select','dex:ctx-dismiss','dex:bookmark-add','dex:bookmark-remove','dex:snip-open','dex:ai-model-set','dex:ai-ready','dex:ai-new-chat','dex:ext-popup','dex:update-preference','dex:ai-state','dex:ai-width','dex:ai-resize','dex:ai-pane','dex:busy','dex:update-check'])handle(n,()=>true);
}
async function newView(url,opt={}){
 const [width,height]=opt.size||[1200,800];
 const view=new WebContentsView({webPreferences:{session:session.defaultSession,sandbox:true,contextIsolation:true,nodeIntegration:false,offscreen:true,backgroundThrottling:false,preload:path.join(root,'preload.js')}});
 const wc=view.webContents;
 const rec={id:++seq.count,wc,view,width,height,state:baseState(),tasks:makeTasks(),hasDemoReport:Boolean(opt.report),errors:[]};
 Object.assign(rec.state.ui,cfg.fontSize?{fontSize:cfg.fontSize}:{},opt.ui||{});
 if(opt.tabCount>18){rec.state.tabs=makeTabs(opt.tabCount);rec.state.groups=groups.map(x=>({...x}));}
 if(opt.extensions)rec.state.extensions=Array.from({length:opt.extensions},(_,i)=>({id:'e'+i,name:['Reader','Citations','Notes','Archive','Translate','Capture'][i],enabled:true,version:'1'}));
 views.set(wc.id,rec);
 assert.equal(wc.isOffscreen(),true);
 const pref=wc.getLastWebPreferences();
 assert.equal(pref.sandbox,true);
 assert.equal(pref.nodeIntegration,false);
 assert.equal(pref.contextIsolation,true);
 wc.setWindowOpenHandler(()=>({action:'deny'}));
 wc.on('render-process-gone',(_,d)=>rec.errors.push(['renderer',d]));
 wc.on('console-message',e=>{if(e?.level==='error'||e?.level==='warning')rec.errors.push([e.level,e.message]);});
 await wc.loadURL("about:blank");wc.debugger.attach('1.3');
 await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 if(opt.forcedColors||opt.reducedMotion)await wc.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[...(opt.forcedColors?[{name:'forced-colors',value:'active'}]:[]),...(opt.reducedMotion?[{name:'prefers-reduced-motion',value:'reduce'}]:[])]});
 if(url==='shell')await wc.loadFile(path.join(renderer,'shell.html'));
 else await wc.loadURL('dexerion://'+url);
 assert.deepEqual(await js(rec,"[innerWidth,innerHeight,typeof require,typeof process,typeof window.dexerion.invoke]"),[width,height,'undefined','undefined','function']);
 await js(rec,'document.fonts.ready.then(()=>true)');
 await wait(220);
 if(url==='shell'){
  await until(rec,'.tab.active');
  // A separate fixture article iframe occupies the page canvas. This exactly
  // mirrors the renderer-only comparison frame; not a native mounted tab.
  await js(rec,`(() => {
   const f=document.createElement('iframe');
   f.id='qa-page-canvas';f.title='Synthetic page canvas';f.src='qa-fixture://page/article';
   f.style.cssText='position:fixed;z-index:-1;left:var(--rail-w,48px);top:var(--chrome-h,82px);width:calc(100% - var(--rail-w,48px));height:calc(100% - var(--chrome-h,82px));border:0';
   document.body.prepend(f);return true;
  })()`);
 }
 return rec;
}
function js(rec,src){return rec.wc.executeJavaScript(src,true);}
async function waitFor(pred,msg,timeout=4000){for(let t=0;t<timeout;t+=50){if(await pred())return;await wait(50);}throw new Error(msg);}
function until(rec,sel){return waitFor(()=>js(rec,'Boolean(document.querySelector('+JSON.stringify(sel)+'))'),'missing '+sel);}
async function mouse(rec,x,y,type='mouseMove',button='none'){
 await rec.wc.debugger.sendCommand('Input.dispatchMouseEvent',{type:type==='mouseMove'?'mouseMoved':type,x,y,button,clickCount:button==='none'?0:1});
}
async function key(rec,key,modifiers=0){
 const codeMap={Enter:13,Tab:9,Escape:27,F10:121,ArrowLeft:37,ArrowRight:39,ArrowUp:38,ArrowDown:40,PageUp:33,PageDown:34,End:35,Home:36,l:76,k:75,p:80};
 const n=codeMap[key];
 await rec.wc.debugger.sendCommand('Input.dispatchKeyEvent',{type:key==='Enter'?'keyDown':'rawKeyDown',code:['l','k','p'].includes(key)?'Key'+key.toUpperCase():key,key,...(key==='Enter'?{text:'\r',unmodifiedText:'\r'}:{}),windowsVirtualKeyCode:n,nativeVirtualKeyCode:n,modifiers});
 await rec.wc.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key,windowsVirtualKeyCode:n,nativeVirtualKeyCode:n,modifiers});
}
async function hover(rec,sel){
 const rect=await js(rec,`(() => {const r=document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect();return r?[r.x+r.width/2,r.y+r.height/2]:null})()`);
 assert(rect,'missing mouse target '+sel); await mouse(rec,...rect);
}
async function click(rec,sel,button='left'){
 const rect=await js(rec,`(() => {const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null; const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
 assert(rect,'missing click target '+sel);
 await mouse(rec,...rect);
 await mouse(rec,...rect,'mousePressed',button);
 await mouse(rec,...rect,'mouseReleased',button);
}
async function expanded(rec){
 await mouse(rec,10,50);
 await until(rec,'#tabstrip.rail-open');
 await wait(170);
}
async function capture(rec,name){
 if(!captureOn)return;
 // capturePage can return the last composited frame even after DOM state changes.
 await js(rec,'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
 await wait(90);
 const img=await rec.wc.capturePage({x:0,y:0,width:rec.width,height:rec.height},{stayHidden:false});
 assert.deepEqual(img.getSize(),{width:rec.width,height:rec.height});
 assert(img.toPNG().length>2500,name+' raster too small');
 fs.writeFileSync(path.join(out,name+'.png'),img.toPNG());
}
function note(x){report.assertions.push(x);console.log('PASS',x);}
function logCase(rec,name,detail){
 report.cases.push({name,viewport:[rec.width,rec.height],...detail});
 report.rendererLogs.push(...rec.errors.map(x=>[name,...x])); 
}
function close(rec){views.delete(rec.wc.id);rec.wc.close({waitForBeforeUnload:false});}
const geom=`(() => {
 const q=(x)=>document.querySelector(x),r=(x)=>q(x).getBoundingClientRect().toJSON();
 const tabs=r('#tabs'), plus=r('#newtab-btn'), timer=r('#rail-timer'), omni=r('#omnibox'), toolbar=r('#toolbar'), tr=q('#toolbar'), s=q('.timer-options summary');
 const icons=[...document.querySelectorAll('.rt-btns svg')].filter(e=>getComputedStyle(e).display!=='none').map(e=>({w:e.getBoundingClientRect().width,h:e.getBoundingClientRect().height}));
 const complete=[...document.querySelectorAll('.tab')].filter(e=>{const t=e.getBoundingClientRect();return t.top>=tabs.top-1&&t.bottom<=plus.top+1}).length;
 return {tabs,plus,timer,omni,toolbar,visibleTransportSvg:icons,complete,toolbarScrollable:tr.scrollWidth>tr.clientWidth,scrollHeight:q('#tabs').scrollHeight,timerSummary:s?.getBoundingClientRect().toJSON()||null};
})()`;

async function compactTimerReading(){
 const rec=await newView('shell',{size:[480,390],ui:{textSize:'large'}});
 await mouse(rec,470,380);
 const marker=await js(rec,`(() => {
  const style=getComputedStyle(document.querySelector('.tab.active'),'::after');
  const c=document.createElement('canvas').getContext('2d');
  c.fillStyle=style.backgroundColor;c.fillRect(0,0,1,1);
  return [style.width,style.height,...c.getImageData(0,0,1,1).data.slice(0,3)];
 })()`);
 assert.deepEqual(marker.slice(0,2),['2px','12px']);
 assert(marker[3]>marker[2]+25&&Math.abs(marker[3]-marker[4])<15,'compact active marker must be teal, not focus white');
 const readings=[['38','53',2333000],['01','00',60000],['00','59',59000],['180','00',10800000],['00','00',0]];
 for(const [minutes,seconds,remainMs] of readings){
  Object.assign(rec.state.pomodoro,{phase:'work',running:true,remainMs});
  publish(rec);
  await waitFor(()=>js(rec,`document.querySelector('#rm-minutes').textContent===${JSON.stringify(minutes)} &&
   document.querySelector('#rm-seconds').textContent===${JSON.stringify(seconds)}`),'compact timer did not update');
  const placement=await js(rec,`(() => {
   const q=id=>document.getElementById(id), rect=id=>q(id).getBoundingClientRect();
   const a=rect('rm-minutes'),b=rect('rm-seconds'),rail=rect('tabstrip');
   return {fits:a.width>0&&a.left>=rail.left&&a.right<=rail.right&&b.top>=a.bottom,
    startHidden:getComputedStyle(q('rm-start')).display==='none',
    transportHidden:getComputedStyle(q('rm-toggle')).display==='none',
    expanded:q('rt-time').textContent,label:q('rm-time').getAttribute('aria-label')}
  })()`);
  assert(placement.fits&&placement.transportHidden);
  assert(placement.startHidden, 'idle Start button must not render beside the running clock');
  assert.equal(placement.expanded,minutes+':'+seconds);
  assert.equal(placement.label,Number(minutes)+' minutes, '+Number(seconds)+' seconds remaining');
  if(minutes==='38')await capture(rec,'compact-focus-timer');
 }
 Object.assign(rec.state.pomodoro,{phase:'idle',running:false,remainMs:1500000});publish(rec);
 await until(rec,'#rm-start:not([hidden])');
 assert(await js(rec,'document.querySelector("#rm-run").hidden'));
 logCase(rec,'compact-focus-timer',{});close(rec);
 note('Compact timer stacks minutes over seconds for Large, including minute rollover, a three-digit maximum and idle.');
}

async function pinnedTabReading(){
 const rec=await newView('shell',{size:[760,510],reducedMotion:true});
 for (const tab of rec.state.tabs.slice(0,4)) Object.assign(tab,{pinned:true,groupId:null});
 publish(rec);
 await until(rec,'.tab.pinned');
 assert.equal(await js(rec,`getComputedStyle(document.querySelector('.tab.pinned .tab-pin-mark')).display`),'none');
 await capture(rec,'pinned-tab-compact');
 await expanded(rec);
 assert.equal(await js(rec,`(() => {
  const pin=document.querySelector('.tab.pinned .tab-pin-mark');
  const rect=pin.getBoundingClientRect(), row=pin.closest('.tab').getBoundingClientRect();
  return rect.width>0&&rect.left>=row.left&&rect.right<=row.right&&
    /\\(pinned\\)$/.test(pin.parentElement.querySelector('.t').getAttribute('aria-label'));
 })()`),true);
 const grid=await js(rec,`(() => { const parent=document.querySelector('#tabs'), box=e=>e.getBoundingClientRect().toJSON();
    return {pins:[...parent.querySelectorAll('.pinned')].map(box),row:box(parent.querySelector('.tab:not(.pinned)')),
    full:parent.clientWidth,horizontal:parent.scrollWidth,activeButton:parent.querySelector('.pinned.active button.t').getAttribute('aria-label')}; })()`);
 const [first,second,third,fourth]=grid.pins;
 assert(first.top===second.top&&second.top===third.top&&fourth.top>=first.bottom&&fourth.left===first.left,
    'Pinned launches form three real columns even with an incomplete final row');
 assert(grid.row.width>first.width*2.5 && grid.horizontal<=grid.full+1 && /pinned/.test(grid.activeButton));
 await capture(rec,'pinned-tab-expanded');
 const id=rec.state.tabs[0].id;
 await click(rec,'.pinned .tab-pin-mark');
 await waitFor(()=>rec.state.tabs.find(t=>t.id===id)?.pinned===false,'unpin button must call real preload');
 assert.equal(rec.state.active,'t1','unpin must not activate the tab');
 await hover(rec,`[data-tab-id="${id}"][data-tab-action="activate"]`);
 await click(rec,`[data-tab-id="${id}"][data-tab-action="pin"]`);
 await waitFor(()=>rec.state.tabs.find(t=>t.id===id)?.pinned===true,'pin button must restore the same tab');
 logCase(rec,'pinned-tab-expanded',{});
 close(rec);
 note('A restored pinned tab remains labelled; the expanded glyph stays in the row and the compact rail adds no control.');
}

// Exercises the actual shell DOM, keyboard/pointer events and preload. The
// fixture main above intentionally does not stand in for native session tests.
async function downloadRoutingAcceptance(){
 for(const [width,height] of [[900,620],[380,560]]){
  const page=await newView('settings?section=downloads',{size:[width,height]});
  await until(page,'#download-rule-ext:not(:disabled)');
  await js(page,"document.querySelector('#download-rule').scrollIntoView({block:'center'});true");
  await capture(page,'download-routing-empty-'+width);
  await js(page,"document.querySelector('#download-rule-ext').value='pdf';document.querySelector('#download-rule-form').requestSubmit();true");
  await waitFor(()=>js(page,"document.querySelector('#download-rule-status').textContent==='Download rule saved.'"),'Download rule did not display its saved result');
  const geometry=await js(page,"({label:document.querySelector('#download-rule-current').textContent,scroll:document.documentElement.scrollWidth,width:document.documentElement.clientWidth,outer:innerWidth})");
  assert(geometry.label.startsWith('.pdf →') && geometry.scroll<=geometry.outer,JSON.stringify(geometry));
  await capture(page,'download-routing-saved-'+width);
  await js(page,"document.querySelector('#download-rule-remove').focus();true");
  await key(page,'Enter');
  await waitFor(()=>js(page,"document.querySelector('#download-rule-current').textContent==='No file type rule set.' && document.activeElement.id==='download-rule-ext'"),'Removing the download rule must restore focus to the extension input');
  logCase(page,'download-routing-'+width,{width,height});
  close(page);
 }
 note('File type routing remains readable at 380px; saving and removing through the real renderer preserve feedback and keyboard focus.');
}
async function workspaceControls(){
 const rec=await newView('shell',{size:[900,600],reducedMotion:true});
 rec.state.workspaces=[{id:'main', name:'Main'},{id:'lab',name:'Field notes'}];
 rec.state.activeWorkspace='main';
 rec.otherTabs=[{id:'ocean',workspaceId:'lab',workspaceName:'Field notes',url:'https://ocean.example/',title:'Sonar log',sleeping:true}];
 rec.state.bookmarks.tabFolders=[{id:'fj',root:'bar',name:'Field journal'}, {id:'fx',root:'bar',parentId:'fj',name:'Inner folder'}];
 rec.state.bookmarks.roots.bar[0].tabFolderId='fx';
 publish(rec);await until(rec,'#workspace-btn:not([hidden])');
 await expanded(rec);
 assert.equal(await js(rec,"document.querySelectorAll('#bookmarkbar a').length"),5);
 assert.equal(await js(rec,"document.querySelectorAll('#bookmarkbar .bar-folder').length"),1);
 await click(rec,'#bookmarkbar .bar-folder');
 await waitFor(()=>calls.some(c=>c.view===rec.id&&c.name==='dex:navigate'&&c.args[1]==='dexerion://bookmarks?folder=fj'),'folder link not wired');
 const count=n=>calls.filter(c=>c.view===rec.id&&c.name===n).length;
 const oldOpen=count('dex:menu-open');
 await expanded(rec);await click(rec,'#workspace-btn'); await until(rec,'#workspace-dialog[open]');
 assert.equal(await js(rec,"document.activeElement.textContent"),'Main');
 assert.equal(await js(rec,"document.querySelector('#workspace-list [aria-current]').textContent"),'Main');
 const centered=await js(rec,`(()=>{const a=document.querySelector('#workspace-dialog').getBoundingClientRect();
  return Math.abs(a.x+a.width/2-innerWidth/2)<2 && Math.abs(a.y+a.height/2-innerHeight/2)<2;})()`);assert(centered);
 await capture(rec,'workspace-picker');
 await click(rec,'.workspace-manage');await until(rec,'#workspace-edit:not([hidden])');
 await js(rec,"document.querySelector('#workspace-edit-name').value='Research';true");
 await key(rec,'Enter');await until(rec,'#workspace-picker:not([hidden])');
 assert.equal(await js(rec,"document.querySelector('.workspace-manage').getAttribute('aria-label')"),'Manage workspace: Research');
 await click(rec,'.workspace-manage');await click(rec,'#workspace-remove-open');await until(rec,'#workspace-remove:not([hidden])');
 await capture(rec,'workspace-remove-confirm');
 await click(rec,'#workspace-remove-cancel');await until(rec,'#workspace-edit:not([hidden])');
 assert.equal(count('dex:workspace-remove'),0);
 await key(rec,'Escape');await until(rec,'#workspace-picker:not([hidden])');await key(rec,'Escape');
 await until(rec,'#workspace-dialog:not([open])');
 assert.equal(await js(rec,"document.activeElement.id"),'workspace-btn');
 await click(rec,'#workspace-btn');await until(rec,'#workspace-dialog[open]');
 await js(rec,"let i=document.querySelector('#workspace-input');i.value='Main';i.focus();true");await key(rec,'Enter');
 await until(rec,'#workspace-error:not([hidden])');
 await js(rec,"document.querySelector('#workspace-input').value='Studio';true");await key(rec,'Enter');
 await until(rec,'#workspace-dialog:not([open])');
 await waitFor(()=>js(rec,"document.querySelector('#workspace-name').textContent==='Studio'"),'created workspace name');
 await click(rec,'#workspace-btn');await until(rec,'#workspace-dialog[open]');
 await click(rec,'.workspace-row button:first-child');await until(rec,'#workspace-dialog:not([open])');
 assert.equal(rec.state.activeWorkspace,'main');
 assert(count('dex:menu-open')>=oldOpen+3&&count('dex:workspace-create')===2&&count('dex:workspace-switch')===1);
 // This hidden tab is never in ordinary renderer state before selection.
 rec.wc.send('dex:menu','find-tab');await until(rec,'#tab-finder[open]');
 await js(rec,"let q=document.querySelector('#tab-finder-query');q.value='Sonar';q.dispatchEvent(new Event('input'));true");
 await waitFor(()=>js(rec,"document.querySelector('#tab-finder-results').textContent.includes('Field notes')"),'hidden workspace label');
 assert.equal(count('dex:workspace-finder-tabs'),1);assert.equal(count('dex:activate-tab'),0);
 await capture(rec,'find-tab-across-workspaces');await key(rec,'Enter');
 await waitFor(()=>rec.state.active==='ocean','selected other workspace tab');
 assert.equal(rec.state.activeWorkspace,'lab');
 // Simulate the metrics supplied by Chromium on desktops with native caption
 // buttons; the actual platform BrowserWindow is verified separately.
 await js(rec,`(() => { const r=document.documentElement; r.setAttribute('data-window-overlay','');
  r.style.setProperty('--window-caption-height','46px');r.style.setProperty('--window-caption-right','138px');
  return true;})()`);
 await js(rec,"new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
 const metrics=await js(rec,`(()=>{const b=s=>document.querySelector(s).getBoundingClientRect(), t=b('#toolbar'), d=b('#window-drag-handle'),m=b('#menu-btn'),c=b('#toolbar-controls');
  return {safe:d.right<=innerWidth-138,drag:d.width>=20&&m.right<=d.left+1,controls:c.width>100&&c.right<=m.left+1,height:t.height,rects:[c.toJSON(),m.toJSON(),d.toJSON(),t.toJSON()]};})()`);
 await capture(rec,'workspace-caption-safe-area');
 const originFit=await js(rec,addressGeom);
 assert(originFit.visibleTextWidth+.25>=originFit.glyphWidth,'inline native caption must not truncate the representative origin');
 assert(metrics.safe&&metrics.drag&&metrics.controls&&metrics.height>=46,JSON.stringify(metrics));logCase(rec,'workspace-controls',metrics);close(rec);
 note('Workspace switch/create/rename/duplicate/cancel, focus return and confirmation, scoped bookmark folders, on-demand cross-workspace Find Tabs, three-column pins and simulated native caption safe areas passed.');
}

async function commonCaptures(){
 for(const [name,opt,act] of [
  ['expanded',{},expanded],['compact',{},null],['medium',{size:[760,510]},expanded],
  ['short',{size:[600,390]},expanded],['narrow',{size:[480,390]},expanded],
  ['light',{ui:{theme:'light'}},expanded],['crowded',{size:[600,390],extensions:6},expanded],
  ['halo',{ui:{skin:'halo'}},expanded],['forced-colors',{forcedColors:true},expanded],
  ['reduced-motion',{reducedMotion:true},expanded],
 ]){
  const rec=await newView('shell',opt);
  if(act)await act(rec);
  const data=await js(rec,geom);
  if(!isBaseline&&act&&name!=='halo'){
   assert(data.timerSummary && data.timerSummary.bottom <= data.timer.bottom + .1,
    `${name}: collapsed timer disclosure must be completely visible.`);
  }
  await capture(rec,name);
  logCase(rec,name,data); close(rec);
 }
}
// Measure painted text, not just an input's nominal width. Chromium returns
// an empty font shorthand with the active font-size-adjust at Medium/Large.
const addressGeom=`(() => {
 const input=document.querySelector('#omnibox'), toolbar=document.querySelector('#toolbar');
 const timer=document.querySelector('#rail-timer'), details=timer.querySelector('.timer-options');
 const summary=details.querySelector('summary');
 const ir=input.getBoundingClientRect(), tr=toolbar.getBoundingClientRect(), rt=timer.getBoundingClientRect();
 const cs=getComputedStyle(input), s=summary.getBoundingClientRect();
 const marker=document.createElement('span');
 const origin=new URL(input.value).origin;
 marker.textContent=origin;
 marker.style.cssText='position:fixed;visibility:hidden;display:inline-block;white-space:pre;top:0;left:0;padding:0;border:0';
 for(const p of ['fontFamily','fontSize','fontWeight','fontStyle','fontSizeAdjust','fontStretch','fontKerning','fontVariant','fontFeatureSettings','fontVariationSettings','letterSpacing','wordSpacing','textTransform','direction']){
  marker.style[p]=cs[p];
 }
 document.body.append(marker);
 const glyphWidth=marker.getBoundingClientRect().width;
 marker.remove();
 const scrollerWidth=toolbar.clientWidth;
 const viewportWidth=document.documentElement.clientWidth;
 const visible=Math.min(ir.right,tr.left+toolbar.clientLeft+scrollerWidth,viewportWidth)-
               Math.max(ir.left,tr.left+toolbar.clientLeft,0);
 const edges=['paddingLeft','paddingRight','borderLeftWidth','borderRightWidth'].reduce((n,k)=>n+(parseFloat(cs[k])||0),0);
 const scrollport={top:rt.top+timer.clientTop,bottom:rt.top+timer.clientTop+timer.clientHeight,left:rt.left+timer.clientLeft,right:rt.left+timer.clientLeft+timer.clientWidth};
 const arrow=getComputedStyle(summary,'::after');
 const menu=document.querySelector('#menu-btn').getBoundingClientRect();
 return {
  value:input.value,origin,glyphWidth,visibleTextWidth:Math.max(0,visible-edges),fontSizeAdjust:cs.fontSizeAdjust,
  inputScroll:input.scrollLeft,toolbarScroll:toolbar.scrollLeft,
  timer:{summary:s.toJSON(),scrollport,detailsOpen:details.open,contained:s.left>=scrollport.left-.6&&s.right<=scrollport.right+.6&&s.top>=scrollport.top-.6&&s.bottom<=scrollport.bottom+.6,indicatorShown:arrow.display!=='none'},
  railOpen:document.querySelector('#tabstrip').classList.contains('rail-open'),size:document.documentElement.dataset.textSize,
  toolbarScrollable:toolbar.scrollWidth>scrollerWidth,menuReachable:menu.left>=tr.left-1&&menu.right<=Math.min(tr.right,viewportWidth)+1,
  menuBounds:menu.toJSON(),toolbarBounds:tr.toJSON(),viewportWidth,
  focused:document.activeElement?.id
 };
})()`;
async function addressAcceptance(){
 for(const width of [480,600]){
  const rec=await newView('shell',{size:[width,390],extensions:6});
  for(const size of ['small','medium','large']){
   // Restore the natural leading end between cases. Menu and address focus are
   // then exercised only through the app's actual keyboard events.
   await js(rec,"document.activeElement?.blur();document.querySelector('#toolbar').scrollLeft=0;true");
   await mouse(rec,Math.min(width-1,460),210);
   rec.state.ui.fontSize=size;
   publish(rec);
   await waitFor(()=>js(rec,`document.documentElement.dataset.textSize===${JSON.stringify(size)}`),'Shell received '+size);
   await expanded(rec);
   const prefix='address-'+width+'-'+size;
   const leading=await js(rec,addressGeom);
   assert.equal(leading.origin,'https://fieldnotes.example');
   assert.equal(leading.value,'https://fieldnotes.example/tidal-pools','unabridged editable value');
   assert(leading.railOpen&&leading.toolbarScrollable,'expanded rail and original horizontal overflow');
   assert(leading.inputScroll<1&&leading.visibleTextWidth+.25>=leading.glyphWidth, prefix+' paints origin: '+JSON.stringify(leading));
   assert(leading.timer.contained&&!leading.timer.detailsOpen, prefix+' closed timer control remains inside its scrollport: '+JSON.stringify(leading.timer));
   await capture(rec,prefix);
   await wait(370); // product intentionally deduplicates the same shortcut for 350 ms
   await key(rec,'l',2);
   await waitFor(()=>js(rec,"document.activeElement?.id==='omnibox'"),prefix+' Ctrl+L must focus the input');
   let steps=0;
   for(;steps<16;steps++){
    await key(rec,'Tab');
    if(await js(rec,"document.activeElement?.id==='menu-btn'"))break;
   }
   assert(steps<16,prefix+' keyboard reaches last toolbar action');
   // Chrome can scroll as focus changes while the rail animation is active.
   // Wait for the actually visible focus target, not a pre-paint layout.
   await js(rec,'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
   let menuEnd=await js(rec,addressGeom);
   for(let retry=0;retry<12&&!menuEnd.menuReachable;retry++){
    await wait(50);
    menuEnd=await js(rec,addressGeom);
   }
   report.cases.push({name:prefix+'-intermediate',viewport:[width,390],keyboardTabCount:steps+1,leading,menuEnd});
   assert(menuEnd.menuReachable&&menuEnd.toolbarScroll>0,prefix+' last action is visibly within chrome: '+JSON.stringify(menuEnd));
   if(size==='large')await capture(rec,prefix+'-keyboard-menu-end');
   await wait(370); // product intentionally deduplicates the same shortcut for 350 ms
   await key(rec,'l',2);
   await waitFor(()=>js(rec,"document.activeElement?.id==='omnibox'"),prefix+' Ctrl+L must return from last action');
   // Focusing after the final toolbar action may coincide with the rail's
   // stow animation. Sample the steady input, not an intermediate scrollbar.
   await js(rec,'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
   await wait(310);
   const returned=await js(rec,addressGeom);
   const returnedFits=returned.inputScroll<=1&&returned.visibleTextWidth-returned.inputScroll+.25>=returned.glyphWidth;
   if(size==='large'||!returnedFits)await capture(rec,prefix+'-focus-return');
   assert(returnedFits,prefix+' focus return shows the full origin: '+JSON.stringify(returned));
   report.cases[report.cases.length-1]={name:prefix,viewport:[width,390],keyboardTabCount:steps+1,leading,menuEnd,returned};
  }
  report.rendererLogs.push(...rec.errors.map(x=>['address-'+width,...x]));
  close(rec);
 }
 note('At 480 and 600×390 in Small/Medium/Large, the full HTTPS origin fits with the rail expanded; closed timer Summary is in its scrollport, Tab reaches the final menu and Ctrl+L returns to the visible origin.');
}
const groupGeom=`(() => {
 const q=x=>document.querySelector(x),r=x=>q(x)?.getBoundingClientRect().toJSON();
 return {rail:r('#tabstrip'),dialog:r('#gedit'),summary:r('#gedit summary'),
          swatches:[...document.querySelectorAll('#gedit .gswb')].map(e=>({label:e.title,...e.getBoundingClientRect().toJSON()}))};
})()`;
async function palette(rec,description,pointer='left'){
 const summary='#gedit summary';
 const hoverCap=await js(rec,"matchMedia('(any-hover:hover)').matches");
 if(pointer==='key'){
  await js(rec,`document.querySelector('#gedit summary').focus();true`);
  await key(rec,'Enter');
 }else if(hoverCap)await hover(rec,summary);else await click(rec,summary);
 await until(rec,'#gedit details[open]');
 await waitFor(()=>js(rec,`[...document.querySelectorAll('#gedit .gswb')].every(e=>e.getBoundingClientRect().height>=24)`),'opened palette did not lay out visible/swappable controls');
 const rects=await js(rec,groupGeom);
 const {dialog,rail,summary:s,swatches}=rects;
 assert(swatches.length>=9);
 assert(dialog.top>=rail.top-1&&dialog.bottom<=rail.bottom+1&&dialog.right<=rail.right,'popup stays in rail');
 assert(swatches.every(r=>r.top>=s.bottom-.5&&r.right<=dialog.right+.5&&r.bottom<=dialog.bottom+.5),'all swatch boxes reachable within open dialog');
 await capture(rec,description);
 report.cases.push({name:description,rects});
 return hoverCap;
}
async function targeted(){
 const rec=await newView('shell');
 await expanded(rec);
 await click(rec,'.gchip','right');
 await until(rec,'#gedit');
 await wait(140);
 await capture(rec,'group-editor');
 if(!isBaseline){
  const reportedHover=await palette(rec,'group-editor-colours');
  await js(rec,"document.querySelector('#gedit summary').focus();true");
  await key(rec,'Escape');
  await waitFor(()=>js(rec,'!document.querySelector("#gedit details")?.open'),'Escape did not close open palette');
  await key(rec,'Escape');
  await waitFor(()=>js(rec,'!document.querySelector("#gedit")'),'Escape did not close group editor');
  assert.equal(await js(rec,`document.activeElement?.dataset.groupId`),'coast','restore focus to opening group');
  // A trusted injected drag event checks the app renderer dispatches the
  // exact existing move command; synthetic main does not emulate grouping rules.
  const target=await js(rec,`(() => {const r=document.querySelector('.tab.active').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  const drag={...target,data:{items:[{mimeType:'text/tab',data:'t0'}],dragOperationsMask:1}};
  for(const type of ['dragEnter','dragOver','drop'])await rec.wc.debugger.sendCommand('Input.dispatchDragEvent',{...drag,type});
  assert(calls.some(c=>c.name==='dex:tab-drop'&&c.args[0]==='t0'&&c.args[1]==='t1'&&c.args[2]==='center'),'group drop invokes unchanged route');
  note('Trusted CDP center drop dispatches the existing tab-drop command; group data mutation belongs to application main.');
  note('Group editor opens on right-click; palette via '+(reportedHover?'hover':'click (offscreen reports no hover capability)')+', and two-stage Escape works; popup stays inside rail.');
  const timerBefore=await js(rec,geom);
  await click(rec,'#rt-toggle');
  await waitFor(()=>js(rec,`document.querySelector('#rt-toggle').dataset.running==='true'`),'timer did not run');
  await click(rec,'#rt-skip');
  await waitFor(()=>js(rec,`document.querySelector('#rt-phase').textContent.includes('Break')`),'timer did not skip');
  await click(rec,'#rt-reset');
  await waitFor(()=>js(rec,`document.querySelector('#rt-phase').textContent==='Ready'`),'timer did not reset');
  await click(rec,'.timer-options>summary');
  await until(rec,'.timer-options[open]');
  assert.equal(await js(rec,`document.querySelector('#rt-sound').value`),'off');
  await capture(rec,'timer-expanded-options');
  await click(rec,'.timer-options>summary');
  assert.deepEqual((await js(rec,geom)).plus,timerBefore.plus);
  note('Transport buttons dispatch toggle, skip, and reset; default timer settings Summary remains reachable after a roundtrip.');
 }else await key(rec,'Escape');
 await click(rec,'#ai-btn');
 await waitFor(()=>js(rec,'!document.querySelector("#ai-sidebar").hidden'),'AI fixture toggle');
 await js(rec,`(() => {const f=document.getElementById('qa-page-canvas'),p=document.querySelector('#ai-sidebar');f.style.width='calc(100% - var(--rail-w,48px) - '+p.offsetWidth+'px)';return true})()`);
 await wait(250);
 await capture(rec,'assistant-no-key');
 if(!isBaseline){
  const connect=await js(rec,`(() => {const el=document.querySelector('#ai-key-save'),br=el.getBoundingClientRect();return document.elementFromPoint(br.x+br.width/2,br.y+br.height/2)===el})()`);
  assert(connect,'jump-to-bottom does not intercept Connect');
  note('Unconfigured assistant using the real renderer: Connect remains unhindered after panel opens.');
 }
 logCase(rec,'assistant-no-key',{});close(rec);

 const preview=await newView('shell',{report:true});
 await click(preview,'#ai-btn');
 await waitFor(()=>js(preview,'!document.querySelector("#ai-sidebar").hidden'),'open assistant before report');
 await click(preview,'#ai-history');
 await until(preview,'#ai-chat-sheet:not([hidden]) .ai-chat-row');
 await click(preview,'#ai-chat-sheet .ai-chat-row');
 await until(preview,'.dxa-more-btn');
 await click(preview,'#ai-chats-close');
 await js(preview,`document.querySelector('.dxa-more-btn').scrollIntoView({block:'center'});true`);
 await click(preview,'.dxa-more-btn');
 await until(preview,'.dxa-menu:not([hidden]) [title="Look controls, versions and revisions"]');
 await click(preview,'.dxa-menu [title="Look controls, versions and revisions"]');
 await until(preview,'#ai-report-sheet:not([hidden]) .ai-paper-dot');
 await capture(preview,'report-sidebar');
 if(!isBaseline){
  await click(preview,'.report-palette summary');
  await until(preview,'.report-palette[open]');
  await waitFor(()=>js(preview,`document.querySelector('#ai-report-papers button').getBoundingClientRect().width>=24`),'report paper swatches still concealed');
  await capture(preview,'report-sidebar-colours');
  assert.equal(await js(preview,`(() => {const b=document.querySelector('#ai-report-papers button[data-paper=blue]');b.focus();return document.activeElement===b;})()`),true,'Blue must support keyboard focus');
  await key(preview,'Enter');
  await waitFor(()=>calls.some(c=>c.name==='dex:ai-artifact-look'&&c.args[0]?.look?.paper==='blue'),'paper selection did not call existing report look IPC');
  assert.equal(await js(preview,`document.querySelector('.report-palette summary').getAttribute('aria-label')`),'Paper colour: blue');
  note('Report sidebar opens actual existing artifact Design menu; keyboard Blue changes the sample and sends unchanged report-look IPC.');
  await click(preview,'#ai-report-back');
  await until(preview,'.dxa-report-edit-btn');
  await click(preview,'.dxa-report-edit-btn');
  await waitFor(()=>calls.some(c=>c.name==='dex:report-overlay-open'&&c.args[0]?.edit===true&&c.args[0]?.chatId==='qa-report-chat'),'Report Edit did not open the formatted preview');
 }
 logCase(preview,'report-sidebar',{title:await js(preview,`document.querySelector('#ai-report-title').textContent`)});
 close(preview);

 const welcome=await newView('welcome?first=1'); await wait(1400);
 assert.equal(await js(welcome,'document.querySelector(".mark img").naturalWidth>0'),true);
 await capture(welcome,'welcome-first'); logCase(welcome,'welcome-first',{title:await js(welcome,'document.querySelector("h1").textContent')});close(welcome);

 const nt=await newView('newtab'); await until(nt,'#starred .tile'); await until(nt,'#tasks-nt .tk-todo');
 await wait(600);
 const counts=await js(nt,`(() => {const b=document.querySelector('#tasks-nt').getBoundingClientRect();const items=[...document.querySelectorAll('#tasks-nt .tk-todo')];const fit=items.filter(e=>e.getBoundingClientRect().bottom<=b.bottom+.1);return {fit:fit.length,tiles:document.querySelectorAll('#starred .tile').length,tasks:items.length,quote:document.querySelector('#quote').textContent}})()`);
 assert.equal(counts.fit,3);assert.equal(counts.tiles,6);assert.equal(counts.tasks,8);assert(counts.quote.length>10);
 await capture(nt,'newtab-og');logCase(nt,'newtab-og',counts);
 note('Original New Tab renders the daily quote, all six synthetic Starred entries and exactly the three top tasks above fold, with eight retained.');
 close(nt);

 if(!isBaseline){
  const small=cfg.fontSize;
  cfg.fontSize='large';
  const narrow=await newView('newtab',{size:[480,680]});
  cfg.fontSize=small;
  await until(narrow,'#tasks-nt .tk-todo');
  await js(narrow,"document.fonts.ready.then(()=>true)");
  await wait(400);
  const fit=await js(narrow,`(() => {const b=document.querySelector('#tasks-nt').getBoundingClientRect();
    return {fit:[...document.querySelectorAll('#tasks-nt .tk-todo')].filter(e=>e.getBoundingClientRect().bottom<=b.bottom+.1).length,
    size:document.documentElement.dataset.textSize, viewport:document.documentElement.clientWidth, scroll:document.documentElement.scrollWidth,
    clock:document.querySelector('#clock').textContent,quoteCSS:getComputedStyle(document.querySelector('#quote')).display}})()`);
  assert.equal(fit.size,'large');assert.equal(fit.fit,3);assert.equal(fit.viewport,fit.scroll);
  const size=width=>narrow.wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width,height:narrow.height,deviceScaleFactor:1,mobile:false});
  for(const w of [360,590,480]){
   await size(w);
   await wait(120);
   const taskFit=await js(narrow,`(() => {const box=document.querySelector('#tasks-nt');const {bottom}=box.getBoundingClientRect();const rows=[...box.children];return {fits:rows.filter(e=>e.getBoundingClientRect().bottom<=bottom+.1).map(e=>e.querySelector('b').textContent),count:rows.length,scrollWidth:document.documentElement.scrollWidth,clientWidth:document.documentElement.clientWidth};})()`);
   assert.equal(taskFit.count,8);
   assert.deepEqual(taskFit.fits,['Draft a complete field observation record','Field task 2','Field task 3']);
   assert.equal(taskFit.scrollWidth,taskFit.clientWidth);
  }
  await capture(narrow,'newtab-narrow-large');
  await js(narrow,"document.querySelector('#tasks-panel').scrollIntoView({block:'end'});true");
  await capture(narrow,'newtab-narrow-large-tasks');
  logCase(narrow,'newtab-narrow-large',fit);
  note('Narrow Launcher at Large keeps the same ranked first 3/8 tasks visible and no x overflow when resizing 480→360→590→480.');
  close(narrow);
 }
 for(const name of ['bookmarks','history','downloads']){
   const library=await newView(name);
   await until(library,'.dx-item');
   await capture(library,name+'-populated');
   const counts=await js(library,`[document.querySelectorAll('.dx-item').length,document.querySelector('h1').textContent]`);
   logCase(library,name,{rows:counts[0],title:counts[1]});
   close(library);
 }
 const page=await newView('settings');
 await until(page,'.dx-card');
 await capture(page,'settings-entry');
 const appSel=isBaseline?'.dx-card:has(#swatches)':'#appearance';
 if(isBaseline)await js(page,`document.querySelector(${JSON.stringify(appSel)}).scrollIntoView();true`);
 else {
  await click(page,'.settings-links a[href$="?section=appearance"]');
  await waitFor(()=>page.wc.getURL().includes('?section=appearance'),'Settings did not navigate to Appearance');
  await until(page,'#appearance:not([hidden])');
  assert.equal(await js(page,"[...document.querySelectorAll('.settings-workbench>.dx-card:not([hidden])')].map(card=>card.id).join()"),'appearance');
 }
 await wait(140);
 await capture(page,'settings-appearance-small');
 if(!isBaseline){
  const shell=await newView('shell',{size:[600,390],tabCount:96,extensions:6});
  const peer=await newView('shell',{size:[600,390]});
  assert.equal(await js(peer,`document.querySelector('#tabstrip').classList.contains('rail-collapsed')`),true);
  await expanded(shell);
  assert.equal(await js(peer,`document.querySelector('#tabstrip').classList.contains('rail-collapsed')`),true);
  await expanded(peer);
  await js(peer,`document.querySelector('.gchip').focus();true`);
  await key(peer,'F10',8);await until(peer,'#gedit');
  assert.equal(await js(shell,`document.querySelector('#gedit')===null`),true);
  await key(peer,'Escape');
  await waitFor(()=>js(peer,`!document.querySelector('#gedit')`),'group editor in peer should close independently');
  await mouse(peer,480,200);
  await wait(550);
  assert.equal(await js(peer,`document.querySelector('#tabstrip').classList.contains('rail-open')`),true,'keyboard focus keeps rail open when pointer leaves');
  await js(peer,`document.querySelector('#omnibox').focus();true`);
  await waitFor(()=>js(peer,`document.querySelector('#tabstrip').classList.contains('rail-collapsed')`),'focus leaves second view rail: it should compact');
  await expanded(shell);
  logCase(peer,'rail-second-view',await js(peer,geom));
  close(peer);
  note('Independent renderer views keep focus, open group editor and rail compaction local (not OS window focus).');
  const box=await js(shell,geom);
  const scrollTail=await js(shell,`(() => {const t=document.querySelector('#tabs');t.scrollTop=t.scrollHeight;return t.scrollTop;})()`);
  assert(scrollTail>2000);
  const end=await js(shell,geom);
  assert(Math.abs(end.plus.y-box.plus.y)<1,'New Tab remains sticky across rounding');
  assert.equal(await js(shell,'document.querySelectorAll(".tab").length'),96);
  const menuX=await js(shell,`(() => {const e=document.querySelector('#menu-btn');e.focus();return e.getBoundingClientRect().right;})()`);
  await wait(100);
  assert(menuX<=601,'last action reachable through focused overflow');
  await capture(shell,'rail-96-tabs-toolbar-end');
  await js(shell,"document.querySelector('#toolbar').scrollLeft=0;document.querySelector('#tabs').scrollTop=0;true");
  await expanded(shell);
  await click(shell,'.gchip','right');await until(shell,'#gedit');
  await palette(shell,'group-editor-colours-narrow-small','key');
  await js(shell,"document.querySelector('#gedit summary').focus();true");
  await key(shell,'Escape');await until(shell,'#gedit details:not([open])');
  await key(shell,'Escape');await waitFor(()=>js(shell,'!document.querySelector("#gedit")'),'second Escape closes Small editor');
  assert.equal(await js(shell,'document.activeElement?.dataset.groupId'),'coast');
  note('96 tabs, three groups and six extensions in a short shell: actual list scrolls, New Tab stays sticky, last toolbar action is focus-reachable, and Escape restores group focus at Small.');
  const large='label:has(input[name="font-size"][value="large"])';
  await js(page,`document.querySelector(${JSON.stringify(large)}).scrollIntoView({block:'center'});true`);
  await click(page,large);
  await waitFor(()=>js(shell,'document.documentElement.dataset.textSize==="large"'),'Shell does not receive large via preload');
  await waitFor(()=>js(page,'document.documentElement.dataset.textSize==="large"'),'Settings does not receive large via preload');
  assert.equal(calls.some(c=>c.name==='dex:settings-save'&&c.args[0]?.fontSize==='large'),true);
  await js(page,`document.querySelector('#appearance').scrollIntoView();true`);
  await capture(page,'settings-appearance-large');
  await js(shell,"document.querySelector('#toolbar').scrollLeft=0;document.querySelector('#tabs').scrollTop=0;true");
  await expanded(shell);
  await capture(shell,'rail-96-tabs-large');
  await js(shell,"document.querySelector('#menu-btn').focus();true");
  await capture(shell,'rail-96-tabs-large-toolbar-end');
  assert(await js(shell,"document.querySelector('#menu-btn').getBoundingClientRect().right<=innerWidth+1"),'Large toolbar end enters viewport');
  await js(shell,"document.querySelector('#toolbar').scrollLeft=0;true");
  const g=await js(shell,geom);
  report.cases.push({name:'rail-96-tabs-large', ...g});
  assert(g.visibleTransportSvg.length===3&&g.visibleTransportSvg.every(r=>r.w>=12&&r.h>=12),
    'three visible 12px+ transport icons in Large short viewport: '+JSON.stringify(g.visibleTransportSvg));
  await click(shell,'.gchip','right'); await until(shell,'#gedit');
  await palette(shell,'group-editor-colours-narrow-large','key');
  await js(shell,"document.querySelector('#gedit summary').focus();true");
  await key(shell,'Escape');await until(shell,'#gedit details:not([open])');
  await key(shell,'Escape');await waitFor(()=>js(shell,'!document.querySelector("#gedit")'),'second Escape closes Large editor');
  assert.equal(await js(shell,'document.activeElement?.dataset.groupId'),'coast');
  await key(shell,'F10',8);await until(shell,'#gedit');
  await palette(shell,'group-editor-colours-narrow-large-focused','key');
  await js(shell,`document.querySelector('#gedit .gswb[title="purple"]').focus();true`);
  await key(shell,'Enter');
  await waitFor(()=>calls.some(c=>c.name==='dex:group-set'&&c.args[0]==='coast'&&c.args[1]?.color==='purple'),'Group colour keyboard choice did not hit existing IPC');
  await until(shell,'.gchip[style*="#8b7bff"]');
  await waitFor(()=>js(shell,'!document.querySelector("#gedit")'),'group editor did not close after palette selection');
  note('Short Large palette restores focus on Escape and chooses Purple via native key events, retains all nine swatches and sends the original group IPC; transport icons remain >=12px.');
  await js(page,`document.querySelector("input[name='font-size'][value='large']").focus();true`);
  await key(page,'ArrowLeft');
  await waitFor(()=>js(shell,'document.documentElement.dataset.textSize==="medium"'),'Shell does not receive medium via preload after arrow key');
  await key(page,'ArrowLeft');
  await waitFor(()=>js(shell,'document.documentElement.dataset.textSize==="small"'),'Shell does not receive restored small via preload after arrow key');
  note('Pointer picked Large; two real keyboard inputs selected Medium then Small, via actual preload IPC into fixture and live second shell.');
  logCase(shell,'rail-96-tabs',box);close(shell);
 }
 logCase(page,'settings',{ title:await js(page,'document.querySelector("h1").textContent'),fontLoaded:await js(page,'document.fonts.check("15px Geist")')});
 close(page);
}
async function s101Chrome(){
 const rec=await newView('shell',{size:[720,480],tabCount:96,reducedMotion:true});
 await js(rec,"document.querySelector('#menu-btn').focus();true");
 await key(rec,'Enter');
 await until(rec,'#dmenu:not([hidden])');
 assert.equal(await js(rec,"[document.querySelector('#menu-btn').getAttribute('aria-expanded'),document.activeElement.dataset.m].join(':')"),'true:accounts');
 await key(rec,'End');
 assert.equal(await js(rec,'document.activeElement.dataset.m'),'about');
 await key(rec,'Escape');
 assert.equal(await js(rec,"document.activeElement.id+':'+document.querySelector('#menu-btn').getAttribute('aria-expanded')"),'menu-btn:false');
 await key(rec,'k',10);
 await until(rec,'#tab-finder[open]');
 assert.equal(await js(rec,"document.activeElement.id"),'tab-finder-query');
 assert.equal(await js(rec,"document.querySelectorAll('#tab-finder-results [role=option]').length"),80);
 assert.deepEqual(await js(rec,`[document.querySelector('#tab-finder-match-0').getAttribute('aria-setsize'),
   document.querySelector('#tab-finder-match-79').getAttribute('aria-posinset')]`),['96','80']);
 assert.equal(await js(rec,`Array.from(document.querySelectorAll('#tab-finder-results [role=option]'))
   .filter(e=>e.textContent.includes('Sleeping')).length`),2);
 await capture(rec,"s101-finder-initial-with-sleeping");
 await key(rec,'PageDown');
 await key(rec,'PageDown');
 const scrollProbe=`[document.querySelector('#tab-finder-results').scrollTop,
   document.querySelector('#tab-finder-query').getAttribute('aria-activedescendant')]`;
 const scrolled=await js(rec,scrollProbe);
 assert(scrolled[0]>0);
 assert.notEqual(scrolled[1],'tab-finder-match-0');
 assert.equal(await js(rec,"document.activeElement.id"),'tab-finder-query');
 rec.state.tabs[0].title='Refreshed field notebook';
 publish(rec);
 await waitFor(()=>js(rec,"document.querySelector('#tab-finder-results').textContent.includes('Refreshed field notebook')"),
   'live finder did not paint an updated tab title');
 const afterRefresh=await js(rec,scrollProbe);
 assert.equal(afterRefresh[1],scrolled[1]);
 assert(Math.abs(afterRefresh[0]-scrolled[0])<=2);
 await key(rec,'PageUp');
 await key(rec,'PageUp');
 assert.equal(await js(rec,`document.querySelector('#tab-finder-results [aria-selected=true]').dataset.index`),'0');
 await js(rec,`(() => {const input=document.querySelector('#tab-finder-query');input.value='Coastline atlas';
   input.dispatchEvent(new Event('input'));return true})()`);
 assert.match(await js(rec,"document.querySelector('#tab-finder-results').textContent"),/Coastline atlas.*Sleeping/);
 assert(!calls.some(c=>c.name==='dex:activate-tab'&&c.args[0]==='t11'));
 await capture(rec,'s101-finder-sleeping-search');
 await js(rec,`(() => {const input=document.querySelector('#tab-finder-query');input.value='comparative Supplement 68';input.dispatchEvent(new Event('input'));return true})()`);
 assert.match(await js(rec,"document.querySelector('#tab-finder-results').textContent"),/Supplement 68/);
 assert.equal(await js(rec,"document.querySelectorAll('#tab-finder-results [role=option]').length"),1);
 assert(!calls.some(c=>c.name==='dex:activate-tab'&&c.args[0]==='t68'));
 await capture(rec,'s101-tab-finder-filtered');
 await key(rec,'Enter');
 await waitFor(()=>calls.some(c=>c.name==='dex:activate-tab'&&c.args[0]==='t68'),'finder selection did not activate original tab id');
 await waitFor(()=>js(rec,"!document.querySelector('#tab-finder').open"),'finder should close once selected');
 await wait(370);
 await key(rec,'k',10); await until(rec,'#tab-finder[open]');
 await js(rec,`(() => {const input=document.querySelector('#tab-finder-query');input.value='no match expected';input.dispatchEvent(new Event('input'));return true})()`);
 assert.equal(await js(rec,"document.querySelector('#tab-finder-feedback').textContent"),'No matching tabs');
 await key(rec,'Escape');
 await waitFor(()=>js(rec,"document.activeElement.id==='menu-btn'"),'Escape returns to launching control');
 await js(rec,"document.querySelector('#tabs .gchip').focus();true");
 assert.equal(await js(rec,"document.querySelector('#tabstrip').classList.contains('rail-open')"),true);
 await key(rec,'ArrowDown');
 assert.equal(await js(rec,"document.activeElement.dataset.tabId"),'t1');
 await key(rec,'Home');
 assert.equal(await js(rec,"document.activeElement.dataset.tabId"),'t0');
 await js(rec,"document.querySelector('#omnibox').focus();true");
 await key(rec,'p',10); await until(rec,'#tab-finder[open]');
 assert.equal(await js(rec,"document.querySelector('#tab-finder-label').textContent"),'Command launcher');
 assert(await js(rec,"document.querySelectorAll('.command-group-label').length===5"));
 assert(await js(rec,"[...document.querySelectorAll('#tab-finder-results kbd')].some(k=>k.textContent.includes('Shift')||k.textContent.includes('⇧'))"));
 const enterForIme = await js(rec,`(() => {
   const input=document.querySelector('#tab-finder-query'); input.value='open downloads';
   input.dispatchEvent(new Event('input'));
   input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,isComposing:true}));
   const edge=new KeyboardEvent('keydown',{key:'Enter',keyCode:229,bubbles:true,isComposing:false});
   input.dispatchEvent(edge);
   return edge.keyCode===229 && document.querySelector('#tab-finder').open;
 })()`);
 assert.equal(enterForIme,true);
 assert(!calls.some(c=>c.view===rec.id&&c.name==='dex:navigate'&&c.args.includes('dexerion://downloads')));
 await capture(rec,'s101-command-launcher');
 await key(rec,'Enter');
 await waitFor(()=>calls.some(c=>c.view===rec.id&&c.name==='dex:navigate'&&c.args.includes('dexerion://downloads')),'validated command did not route to existing Downloads command');
 assert.equal(await js(rec,"document.querySelector('#tab-finder').open"),false);
 note('Command Launcher is a distinct grouped catalogue: actual shortcut key opens it, searching and IME do not execute, keyboard accepts a local allowlisted Downloads command.');
 const saveCalls=()=>calls.filter(c=>c.view===rec.id&&c.name==='dex:reading-save-active');
 const heightBefore=rec.chromeH;
 await js(rec,"menuAction('save-reading',{dedupe:false}); menuAction('save-reading',{dedupe:false}); true");
 await until(rec,'#chrome-feedback-queue:not([hidden])');
 assert.equal(saveCalls().length,1);
 assert.deepEqual(saveCalls()[0].args,[rec.state.active]);
 assert(await js(rec,`document.querySelector('#chrome-feedback-panel').getBoundingClientRect().top
   >= document.querySelector('#toolbar').getBoundingClientRect().bottom`));
 await waitFor(()=>rec.chromeH>heightBefore,'feedback bar did not reserve native space');
 assert.equal(await js(rec,"document.querySelector('#chrome-feedback-live').textContent"),'Saved to Read Later');
 assert(!calls.some(c=>c.view===rec.id&&c.name==='dex:new-tab'&&c.args[0]==='dexerion://read-later'));
 await capture(rec,'s101-read-later-explicit-open');
 await js(rec,"document.querySelector('#chrome-feedback-queue').focus();true");
 await key(rec,'Enter');
 await waitFor(()=>calls.some(c=>c.view===rec.id&&c.name==='dex:new-tab'&&c.args[0]==='dexerion://read-later'),
   'Explicit queue action did not open the library');
 assert.equal(await js(rec,"document.querySelector('#chrome-feedback-panel').hidden"),true);
 await waitFor(()=>rec.chromeH===heightBefore,'feedback bar did not release native space');
 const compact=await newView('shell',{size:[480,390],tabCount:96,ui:{fontSize:'large'},forcedColors:true,reducedMotion:true});
 await js(compact,"document.querySelector('#omnibox').focus();true");
 await key(compact,'k',10);await until(compact,'#tab-finder[open]');
 const geometry=await js(compact,`(() => {
  const dlg=document.querySelector('#tab-finder'), r=dlg.getBoundingClientRect(), selected=dlg.querySelector('[aria-selected="true"]');
  return [r.left,r.top,r.right,r.bottom,innerWidth,innerHeight,getComputedStyle(selected).outlineStyle];
 })()`);
 assert(geometry[0]>=0&&geometry[1]>=0&&geometry[2]<=geometry[4]&&geometry[3]<=geometry[5]);
 assert.equal(geometry[6],'solid','forced colors retain an independent selection marker');
 await capture(compact,'s101-finder-narrow-forced-colors');
 await key(compact,'Escape');
 await waitFor(()=>js(compact,"document.activeElement.id==='omnibox'"),'narrow/high contrast Escape restores address focus');
 close(compact);
 report.rendererLogs.push(...rec.errors.map(x=>['s101-chrome',...x]));
 note('S1.0.1 menu and Finder use native key input and sandboxed preload: focus opens and returns, 96 tabs cap at 80 while filtering all, filter does not activate, Enter switches existing stable ID, rail opens immediately under reduced motion, arrows cross group header.');
 close(rec);
}
(async()=>{
 const timeout=setTimeout(()=>{console.error('native QA timed out');app.exit(124);},90000);
 try{
  report.filesBefore=fingerprint();
  await app.whenReady();fs.mkdirSync(out,{recursive:true});
  installProtocol(session.defaultSession);installIpc();
  if(stage==='workspaces'){await pinnedTabReading();await workspaceControls();}
  else if(stage==='downloads'){await downloadRoutingAcceptance();}
  else {
  if(stage!=='quick')await commonCaptures();
  await targeted();
  if(!isBaseline){await addressAcceptance();await compactTimerReading();await pinnedTabReading();await workspaceControls();await downloadRoutingAcceptance();await s101Chrome();}
  }
  clearTimeout(timeout);report.calls=calls;report.filesAfter=fingerprint();
  assert.deepEqual(report.filesBefore,report.filesAfter,'Source changed during capture; rerun against immutable files.');
  const rendererErrors=report.rendererLogs.filter(x=>x[1]==='error'||x[1]==='renderer');
  // The matched before image deliberately preserves the original broken
  // downloads tray icon. No new errors are accepted on the candidate.
  const oldDownloadIcon=msg=>msg[0]==='downloads'&&msg[1]==='error'&&msg[2].includes('Expected moveto path command')&&msg[2].includes('5 19h14');
  report.knownBaselineErrors=isBaseline?rendererErrors.filter(oldDownloadIcon):[];
  assert.deepEqual(rendererErrors.filter(msg=>!isBaseline||!oldDownloadIcon(msg)),[],'unexplained renderer errors');
  fs.writeFileSync(path.join(out,'native-render-results.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify({cases:report.cases.length,checks:report.assertions.length,rendererLogs:report.rendererLogs.length}));
  app.exit(0);
 }catch(e){
  clearTimeout(timeout);
  console.error(e);
  for(const rec of views.values())console.error('open view',rec.id,rec.errors.slice(-20));
  try{report.error=String(e.stack||e);report.calls=calls;fs.writeFileSync(path.join(out,'native-render-results.json'),JSON.stringify(report,null,2));}
  catch{}
  app.exit(1);
 }
})();

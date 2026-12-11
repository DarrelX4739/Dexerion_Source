'use strict';
// Isolated standard Windows runner, real Electron source app, fake devices only.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {spawn}=require('node:child_process');
const {performance}=require('node:perf_hooks');
const {setTimeout:sleep}=require('node:timers/promises');
const CASES=Object.freeze([
  {id:'stock_audio_overlap',role:'stock',first:'audio',scenario:'overlap',a:'Allow',b:null,x:'allowed',y:'denied'},
  {id:'candidate_audio_overlap',role:'candidate',first:'audio',scenario:'overlap',a:'Deny',b:'Allow',x:'denied',y:'allowed'},
  {id:'candidate_video_overlap',role:'candidate',first:'video',scenario:'overlap',a:'Allow',b:'Deny',x:'allowed',y:'denied'},
  {id:'candidate_dismiss_overlap',role:'candidate',first:'audio',scenario:'overlap',a:'Close',b:null,x:'denied',y:'denied'},
  {id:'candidate_single_audio',role:'candidate',first:'audio',scenario:'single',a:'Allow',b:null,x:'allowed',y:null},
  {id:'candidate_single_video',role:'candidate',first:'video',scenario:'single',a:'Allow',b:null,x:'allowed',y:null},
  {id:'candidate_combined',role:'candidate',first:'audio',scenario:'combined',a:'Allow',b:null,x:'allowed',y:null},
]);
const STAGES=new Set(['unsupported_host','stock_launch_unverified','candidate_launch_unverified',
  'synthetic_trigger_unverified','prompt_missing','prompt_ownership_unverified',
  'consent_outcome_unverified','cleanup_unverified']);
const device={audio:'microphone',video:'camera'};
class Hold extends Error {}
const STOCK_PHASES=new Set(['fixture_click','first_modal_check','pending_modal_snapshot',
  'pending_modal_check','first_choice_snapshot','first_choice_click']);
const NATIVE_GUARDS=new Set(['dpi_context','process','image','foreground','visibility','window_dpi',
  'hit_test','cursor','input_abi','sendinput']);
const WITNESS_GUARDS=new Set(['observer_snapshot','bad_argument','native_helper',...NATIVE_GUARDS]);
function ownership(phase,guard){
  const e=new Hold('prompt_ownership_unverified');
  if(STOCK_PHASES.has(phase)&&WITNESS_GUARDS.has(guard)) e.witness={phase,guard};
  return e;
}
function checkOwnership(value,phase,guard){
  if(!value) throw ownership(phase,guard);
}
function holdReceipt(rows,error){
  const stage=error instanceof Hold&&STAGES.has(error.message)?error.message:'unsupported_host';
  const result={status:'HOLD',stage,cases:rows};
  const w=error?.witness;
  if(stage==='prompt_ownership_unverified'&&rows.length===0&&w&&
     STOCK_PHASES.has(w.phase)&&WITNESS_GUARDS.has(w.guard)&&
     (w.guard==='observer_snapshot')===(w.phase==='pending_modal_snapshot'||w.phase==='first_choice_snapshot'))
    result.witness={phase:w.phase,guard:w.guard};
  return result;
}
function need(x,why){ if(!x) throw new Hold(why); return x; }
async function until(action,ms,stage){
  const end=performance.now()+ms;
  do{
    const state=await action();
    if(state) return state;
    if(performance.now()>=end) break;
    await sleep(70);
  }while(performance.now()<end);
  throw new Hold(stage);
}
async function bounded(p,ms,why){
  let t;
  try{ return await Promise.race([p,new Promise((_,reject)=>{t=setTimeout(()=>reject(new Hold(why)),ms);})]); }
  finally{ clearTimeout(t); }
}
const ACTION_KEYS=['id','pid','parentId','parent','hwnd','x','y','w','h','kind','documentStamp','frameToken',
  'viewX','viewY','viewWidth','viewHeight'];
function sameTarget(a,b){
  return Boolean(a&&b&&ACTION_KEYS.every(k=>a[k]===b[k])&&
    JSON.stringify(a.points)===JSON.stringify(b.points)&&JSON.stringify(a.button)===JSON.stringify(b.button));
}
function validPID(pid){ return Number.isInteger(pid)&&pid>4&&pid<=0x7fffffff; }
function validHWND(id){return typeof id==='string'&&/^[1-9][0-9]{0,18}$/.test(id)&&BigInt(id)<=0x7fffffffffffffffn;}
function pointSet(pts,w,h){
  const int=(v,lo,hi)=>Number.isInteger(v)&&v>=lo&&v<=hi;
  if(!Array.isArray(pts)||pts.length!==3||!pts.every(p=>Array.isArray(p)&&p.length===2&&
        int(p[0],0,w-1)&&int(p[1],0,h-1)))return false;
  const [a,b,c]=pts;
  return (b[0]-a[0])*(c[1]-a[1])!==(b[1]-a[1])*(c[0]-a[0]);
}
function inputFrame(info,action,phase){
  const int=(v,lo,hi)=>Number.isInteger(v)&&v>=lo&&v<=hi;
  checkOwnership(['check','position','press'].includes(action)&&info&&validPID(info.pid)&&
    validHWND(info.parent)&&validHWND(info.hwnd)&&int(info.w,1,8192)&&int(info.h,1,8192)&&
    pointSet(info.points,info.w,info.h)&&info.x===info.points[0][0]&&info.y===info.points[0][1]&&
    (info.kind==='fixture'?info.parent===info.hwnd:info.kind==='modal'&&info.parent!==info.hwnd),phase,'bad_argument');
  return {op:action,kind:info.kind,parent:info.parent,hwnd:info.hwnd,x:info.x,y:info.y,w:info.w,h:info.h,
    points:info.points};
}
function bridgeLine(line){
  if(['bound','owned','closed','cleanup'].includes(line))return {marker:line};
  const tag=/^guard ([a-z_]+)$/.exec(line)?.[1];
  if(tag&&['bad_argument','native_helper',...NATIVE_GUARDS].includes(tag))return {guard:tag};
  return null;
}
function bridgeInterpreter(raw){
  const exe=fs.realpathSync(raw);
  need(path.isAbsolute(exe)&&/^python3?\.exe$/i.test(path.basename(exe))&&fs.statSync(exe).isFile(),'unsupported_host');
  return exe;
}
function startBridge(exe,appImage,launch=spawn,baseEnv=process.env){
  // Pass only the exact runner/workflow identity plus allowlisted OS runtime.
  const admitted=Object.fromEntries(['GITHUB_ACTIONS','GITHUB_REF','ImageOS','ImageVersion'].map(k=>[k,baseEnv[k]]));
  const child=launch(exe,['-I','-S','-B','-u',path.join(__dirname,'win_media_equivalent_pointer.py')],{
    windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...isolatedEnv(),...admitted,
      DEX_MEDIA_QA_IMAGE:appImage,DEX_MEDIA_QA_NODE_IMAGE:fs.realpathSync(process.execPath)}
  });
  let pending=null,buffer='',dead=false,closed=false,everBound=false;
  let resolveEnd;
  const ended=new Promise(resolve=>{resolveEnd=resolve;});
  function settle(ok,value){
    if(!pending)return;
    const p=pending;pending=null;clearTimeout(p.timer);
    if(ok)p.resolve(value);else p.reject(value);
  }
  function stop(){
    if(dead)return;
    dead=true;
    settle(false,new Error('bridge'));
    try{child.stdin.destroy();}catch{}
    if(!closed){try{child.kill();}catch{}}
  }
  child.once('error',stop);
  child.once('close',code=>{
    closed=true;dead=true;
    settle(false,new Error('bridge'));
    resolveEnd(code);
  });
  child.stderr.on('data',stop); // No raw subprocess output is ever surfaced.
  child.stdin.on('error',stop);
  child.stdout.on('data',chunk=>{
    if(dead)return;
    if(buffer.length+chunk.length>96||[...chunk].some(c=>c>127))return stop();
    buffer+=chunk.toString('ascii');
    const end=buffer.indexOf('\n');
    if(end<0)return;
    if(!pending||end!==buffer.length-1)return stop();
    const value=bridgeLine(buffer.slice(0,end).replace(/\r$/,''));
    buffer='';
    if(!value)return stop();
    settle(true,value);
  });
  async function request(value,expected,phase=null){
    checkOwnership(!dead&&!pending&&!buffer,phase,'native_helper');
    const line=JSON.stringify(value)+'\n';
    checkOwnership(Buffer.byteLength(line)<384,phase,'bad_argument');
    let got;
    try{
      got=await new Promise((resolve,reject)=>{
        pending={resolve,reject,timer:setTimeout(stop,4800)};
        child.stdin.write(line,'ascii',error=>{if(error)stop();});
      });
    }catch{ throw ownership(phase,'native_helper'); }
    if(got.guard) throw ownership(phase,got.guard);
    checkOwnership(got.marker===expected,phase,'native_helper');
  }
  return {
    bind:async(pid,wrapper,phase)=>{
      await request({op:'bind',pid,wrapper},'bound',phase);
      everBound=true;
    },
    call:(info,act,phase)=>request(inputFrame(info,act,phase),'owned',phase),
    dispose:async()=>{
      try{
        if(everBound)await request({op:'finish'},'closed');
        if(!closed)child.stdin.end();
        const code=await bounded(ended,1500,'cleanup_unverified');
        return everBound?code===0:closed;
      }catch{
        stop();
        try{await bounded(ended,1200,'cleanup_unverified');}catch{
          try{child.unref();}catch{}
          try{child.stdout.destroy();}catch{}
          try{child.stderr.destroy();}catch{}
        }
        return false;
      }
    },
  };
}

async function inspect(app,opts,phase,expected=null,action=null){
  return app.evaluate(async ({BrowserWindow,app,session},{opts,phase,expected,action})=>{
    const {fixture,dialog,exec,root,profile}=opts;
    const same=(a,b)=> String(a).toLowerCase().replace(/\//g,'\\')===String(b).toLowerCase().replace(/\//g,'\\');
    if(!same(process.execPath,exec)||!same(app.getAppPath(),root)||!same(app.getPath('userData'),profile) ||
       process.versions.electron!=='44.11.6' ||
       !app.commandLine.hasSwitch('use-fake-device-for-media-stream') ||
       ['no-sandbox','disable-setuid-sandbox','disable-web-security','disable-site-isolation-trials',
        'use-fake-ui-for-media-stream','auto-accept-camera-and-microphone-capture',
        'use-file-for-fake-video-capture','use-file-for-fake-audio-capture'].some(f=>app.commandLine.hasSwitch(f)) ||
       process.env.ELECTRON_DISABLE_SANDBOX) return null;
    const all=BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed());
    const owned=all.flatMap(w=>w.getParentWindow()?[]:(w.contentView.children||[])
      .filter(v=>v.webContents && !v.webContents.isDestroyed() && v.webContents.getURL()===fixture)
      .map(v=>({w,v})));
    if(owned.length!==1) return null;
    const {w:parent,v:view}=owned[0], child=all.filter(w=>w.getParentWindow()===parent && w.isModal()
      && w.isVisible() && w.webContents.getURL()===dialog);
    if(phase==='presence') return {count:child.length};
    const sandboxed=(wc)=>{
      const pref=wc.getLastWebPreferences();
      const pid=wc.getOSProcessId();
      return pref && pref.sandbox===true && pref.contextIsolation===true && pref.nodeIntegration===false &&
        pid>0 && app.getAppMetrics().some(m=>m.pid===pid&&m.sandboxed===true) && wc.getZoomFactor()===1;
    };
    if(!view.getVisible() || !sandboxed(view.webContents) || view.webContents.session!==session.defaultSession) return null;
    const window=phase==='fixture'?parent:child.length===1?child[0]:null;
    if(!window||!window.isVisible()||window.isMinimized()||
       BrowserWindow.getFocusedWindow()!==window||!window.isFocused()) return null;
    const box=window.getContentBounds();
    const rect=(phase==='fixture')?view.getBounds():{x:0,y:0,width:box.width,height:box.height};
    const wc=(phase==='fixture')?view.webContents:window.webContents;
    const frame=wc.mainFrame;
    const expectedURL=phase==='fixture'?fixture:dialog;
    if(!sandboxed(wc)||!frame||frame.detached||frame.url!==expectedURL||frame.visibilityState!=='visible'||
       !frame.frameToken||wc.isLoadingMainFrame()) return null;
    const frameToken=frame.frameToken;
    // Observation only. This never activates a control, changes focus, or grants a permission.
    const info=await wc.executeJavaScript('('+String((mode,act)=>{
      const documentStamp=performance.timeOrigin;
      if(window.devicePixelRatio!==1||window.visualViewport?.scale!==1||window.visualViewport?.offsetLeft!==0||
         window.visualViewport?.offsetTop!==0||window.scrollX!==0||window.scrollY!==0||
         document.visibilityState!=='visible'||!Number.isFinite(documentStamp)||documentStamp<=0) return null;
      const good=(e)=>{
        if(!e||e.disabled||e.getClientRects().length!==1) return null;
        const r=e.getBoundingClientRect();
        if(r.width<=0||r.height<=0)return null;
        const points=[[.5,.5],[.25,.25],[.75,.25]].map(([x,y])=>[Math.round(r.x+r.width*x),Math.round(r.y+r.height*y)]);
        for(const [x,y] of points){
          if(x<0||y<0||x>=innerWidth||y>=innerHeight||x<r.left||x>=r.right||y<r.top||y>=r.bottom)return null;
          const hit=document.elementFromPoint(x,y);
          if(!hit||(hit!==e&&!e.contains(hit)))return null;
        }
        const [a,b,c]=points;
        if((b[0]-a[0])*(c[1]-a[1])===(b[1]-a[1])*(c[0]-a[0]))return null;
        return {points,button:[r.left,r.top,r.right,r.bottom],viewWidth:innerWidth,viewHeight:innerHeight};
      };
      if(mode==='fixture'){
        const b=document.getElementById('begin');
        return {documentStamp,point:document.readyState==='complete'&&window.isSecureContext&&b?.textContent==='Start synthetic test'?good(b):null};
      }
      const buttons=[...document.querySelectorAll('#actions button')];
      const names=buttons.map(b=>b.textContent);
      const e=act==='Close'?document.getElementById('close'):buttons.find(b=>b.textContent===act);
      return {documentStamp,point:good(e), names, head:document.getElementById('message')?.textContent,
              dialog:document.querySelector('main')?.getAttribute('role')==='dialog',
              defaultDeny:document.activeElement===buttons[0]};
    })+')('+JSON.stringify(phase)+','+JSON.stringify(action)+')',false);
    if(!info?.point||!Number.isFinite(info.documentStamp)||info.documentStamp<=0||
       window.isDestroyed()||parent.isDestroyed()||wc.isDestroyed()||wc.getZoomFactor()!==1||
       wc.isLoadingMainFrame()||wc.mainFrame?.frameToken!==frameToken||frame.detached||
       frame.url!==expectedURL||frame.visibilityState!=='visible'||
       !window.isVisible()||window.isMinimized()||!view.getVisible()||
       BrowserWindow.getFocusedWindow()!==window||!window.isFocused()||
       (phase!=='fixture'&&window.getParentWindow()!==parent)) return null;
    if(phase!=='fixture' && (wc.getURL()!==dialog || info.head!==expected || !info.dialog ||
         !info.defaultDeny || info.names?.join('\0')!=='Deny\0Allow')) return null;
    if(phase==='fixture'&&wc.getURL()!==fixture) return null;
    const raw=window.getNativeWindowHandle(), parentRaw=parent.getNativeWindowHandle();
    if(!Buffer.isBuffer(raw)||raw.length!==8||!Buffer.isBuffer(parentRaw)||parentRaw.length!==8) return null;
    const content=window.getContentBounds();
    const now=phase==='fixture'?view.getBounds():{x:0,y:0,width:content.width,height:content.height};
    if(rect.x!==now.x||rect.y!==now.y||rect.width!==now.width||rect.height!==now.height||
       view.getVisible()!==true||info.point.viewWidth!==now.width||info.point.viewHeight!==now.height||
       box.width!==content.width||box.height!==content.height||box.x!==content.x||box.y!==content.y)return null;
    const points=info.point.points.map(([x,y])=>[x+now.x,y+now.y]);
    return {id:window.id,hwnd:raw.readBigUInt64LE().toString(),pid:process.pid,parentId:parent.id,
            parent:parentRaw.readBigUInt64LE().toString(),kind:phase,documentStamp:info.documentStamp,frameToken,
            x:points[0][0],y:points[0][1],w:content.width,h:content.height,points,button:info.point.button,
            viewX:now.x,viewY:now.y,viewWidth:now.width,viewHeight:now.height};
  },{opts,phase,expected,action});
}

async function dispatchObserved(info,act,phase,read,bindings){
  checkOwnership(act==='check'||act==='click',phase,'bad_argument');
  const fresh=await read();
  checkOwnership(sameTarget(info,fresh),phase,'bad_argument');
  if(act==='check')return bindings(fresh,'check',phase);
  await bindings(fresh,'position',phase);
  // Moving the cursor may change hover/geometry/visibility, but never grants
  // consent. Read the same exact owner/document/role before an armed press.
  const after=await read();
  checkOwnership(sameTarget(info,after)&&sameTarget(fresh,after),phase,'bad_argument');
  return bindings(after,'press',phase);
}

function makeObserver(app,opts,bindings){
  const snapshots=new WeakMap();
  const query=async(phase,heading,action)=>{
    try{
      const entry=await bounded(inspect(app,opts,phase,heading,action),3000,'prompt_ownership_unverified');
      if(entry&&phase!=='presence')snapshots.set(entry,{phase,heading,action});
      return entry;
    }catch{ return null; }
  };
  return {
    trigger:()=>query('fixture',null,null),
    modal:(heading,action)=>query('modal',heading,action),
    presence:()=>query('presence',null,null),
    native:async(info,act,phase)=>{
      const proof=snapshots.get(info);
      checkOwnership(proof,phase,'bad_argument');
      return dispatchObserved(info,act,phase,()=>query(proof.phase,proof.heading,proof.action),bindings);
    },
  };
}

const outcome=(events,which)=>{
  const rows=events.filter(s=>s.startsWith(which+'-')&&!s.endsWith('-invoked'));
  return rows.length===1?rows[0].slice(which.length+1):null;
};
async function expectOutcome(fixture,which,wanted){
  const actual=await until(()=>outcome(fixture.events(),which),4500,'consent_outcome_unverified');
  need(actual===wanted,'consent_outcome_unverified');
}
async function noFollowup(obs,fixture,id){
  const end=performance.now()+425;
  do {
    const p=await obs.presence();
    need(p&&p.count===0,'consent_outcome_unverified');
    if(id.scenario!=='overlap')
      need(!fixture.events().some(e=>e.startsWith('second-')),'consent_outcome_unverified');
    if(performance.now()<end) await sleep(70);
  }while(performance.now()<end);
}

async function drive(id,fixture,obs){
  const from=new URL(fixture.url).origin;
  const heading=(name)=>from+' wants to use your '+name+'.';
  const name=id.scenario==='combined'?'camera and microphone':device[id.first];
  const trigger=await until(()=>obs.trigger(),7500,'synthetic_trigger_unverified');
  // Separate read-only cross-process preflight on the exact fixture before any input.
  await obs.native(trigger,'check','fixture_click');
  await obs.native(trigger,'click','fixture_click');
  await until(()=>fixture.events().includes('first-invoked'),5000,'synthetic_trigger_unverified');
  const first=await until(()=>obs.modal(heading(name),id.a),7500,'prompt_missing');
  await obs.native(first,'check','first_modal_check');
  let secondWhileFirst=false, secondOwned=false;
  if(id.scenario==='overlap'){
    await until(()=>fixture.releaseSecond(),1600,'synthetic_trigger_unverified');
    await until(()=>fixture.events().includes('second-invoked'),5000,'synthetic_trigger_unverified');
    // Establish the actual stock drop before any first user choice, so the
    // first action's Allow/Deny cannot explain the stock-vs-candidate difference.
    if(id.role==='stock') await expectOutcome(fixture,'second','denied');
    const still=await obs.modal(heading(name),id.a);
    checkOwnership(still&&still.id===first.id&&still.hwnd===first.hwnd&&!outcome(fixture.events(),'first'),
                   'pending_modal_snapshot','observer_snapshot');
    await obs.native(still,'check','pending_modal_check');
    secondWhileFirst=true;
    if(id.role==='candidate') need(!outcome(fixture.events(),'second'),'consent_outcome_unverified');
  }
  // Fresh snapshot from the exact still-open dialog; native click uses HWND foreground and owner again.
  const firstButton=await obs.modal(heading(name),id.a);
  checkOwnership(firstButton&&firstButton.id===first.id&&firstButton.hwnd===first.hwnd,
                 'first_choice_snapshot','observer_snapshot');
  await obs.native(firstButton,'click','first_choice_click');
  await expectOutcome(fixture,'first',id.x);
  if(id.b){
    const other=device[id.first==='audio'?'video':'audio'];
    const next=await until(()=>obs.modal(heading(other),id.b),4500,'prompt_missing');
    need(next.id!==first.id,'prompt_ownership_unverified');
    await obs.native(next,'check');
    secondOwned=true;
    await obs.native(next,'click');
  }
  if(id.y) await expectOutcome(fixture,'second',id.y);
  await noFollowup(obs,fixture,id);
  return {case:id.id,firstOwned:true,secondInvokedWhileFirst:secondWhileFirst,secondOwned,
          fakeDeviceSandbox:true,firstOutcome:id.x,secondOutcome:id.y};
}

function isolatedEnv(modules){
  const known=new Set(['SYSTEMROOT','WINDIR','SYSTEMDRIVE','PATH','PATHEXT','COMSPEC','TEMP','TMP',
    'USERPROFILE','HOMEDRIVE','HOMEPATH','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMW6432',
    'PROGRAMDATA','COMMONPROGRAMFILES','LOCALAPPDATA','APPDATA','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS']);
  return {...Object.fromEntries(Object.entries(process.env).filter(([k])=>known.has(k.toUpperCase()))),...(modules?{NODE_PATH:modules}:{})};
}
function gone(pid){
  try{ process.kill(pid,0); return false; }catch(e){ return e.code==='ESRCH'; }
}
async function attempt(id,source,modules,executor,openFixture,python){
  const launchFailure=id.role+'_launch_unverified';
  let owned=null, parent=null, bridge=null, bound=false, wrapper=null;
  let fixture=null, profile=null, electron=null, completed=null, failure=null;
  try {
    const cwd=path.join(source,'code','build');
    const exe=fs.realpathSync(path.join(modules,'electron','dist','electron.exe'));
    const ready=path.join(cwd,'e2e','windows-electron-ready.cjs');
    const dialog=pathToFileURL(path.join(source,'code','code','src','renderer','dialog.html')).href;
    need(fs.statSync(ready).isFile(),'unsupported_host');
    profile=await fs.promises.mkdtemp(path.join(os.tmpdir(),'dexerion-synthetic-consent-'));
    fixture=await openFixture({first:id.first,scenario:id.scenario});
    need(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/[0-9a-f]{32}\/page$/.test(fixture.url),launchFailure);
    electron=await executor.launch({executablePath:exe,chromiumSandbox:true,cwd,
      args:['-r',ready,'.','--user-data-dir='+profile,'--use-fake-device-for-media-stream',fixture.url],
      env:isolatedEnv(modules),timeout:24000});
    wrapper=electron.process();
    need(wrapper&&validPID(wrapper.pid)&&wrapper.exitCode===null,launchFailure);
    const opts={fixture:fixture.url,dialog,exec:exe,root:cwd,profile};
    const observer=makeObserver(electron,opts,async(info,action,phase)=>{
      checkOwnership(validPID(info.pid)&&(owned===null||owned===info.pid)&&
        (parent===null||parent===info.parent),phase,'process');
      if(!bridge){
        checkOwnership(action==='check'&&phase==='fixture_click'&&wrapper.exitCode===null,phase,'process');
        owned=info.pid;parent=info.parent;
        try{bridge=startBridge(python,exe);}catch{throw ownership(phase,'native_helper');}
        await bridge.bind(owned,wrapper.pid,phase);
        bound=true;
      }
      await bridge.call(info,action,phase);
    });
    completed=await drive(id,fixture,observer);
  }catch(e){ failure=e instanceof Hold?e:new Hold(electron?'consent_outcome_unverified':launchFailure); }
  try{
    if(electron) {
      await bounded(electron.close(),6000,'cleanup_unverified');
      if(!bound&&owned!==null) await until(()=>gone(owned),3500,'cleanup_unverified');
      else if(!bound&&!failure) throw new Hold('cleanup_unverified');
    }
  }catch{failure=new Hold('cleanup_unverified');}
  try{
    if(bridge&&!await bridge.dispose()) throw new Hold('cleanup_unverified');
  }catch{failure=new Hold('cleanup_unverified');}
  try{
    if(fixture) await bounded(fixture.close(),3000,'cleanup_unverified');
  }catch{failure=new Hold('cleanup_unverified');}
  try{
    if(profile&&failure?.message!=='cleanup_unverified')
      await fs.promises.rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }catch{failure=new Hold('cleanup_unverified');}
  if(failure) throw failure;
  return completed;
}

function argumentsFor(argv){
  if(argv.length!==6) throw new Error('usage');
  const fields={};
  for(let i=0;i<argv.length;i+=2){
    const k=argv[i];
    if(!['--stock','--candidate','--receipt'].includes(k)||k in fields||!path.isAbsolute(argv[i+1])) throw Error('usage');
    fields[k]=argv[i+1];
  }
  return fields;
}
async function main(argv){
  const args=argumentsFor(argv);
  const rows=[];
  let result;
  try{
    need(process.platform==='win32'&&process.arch==='x64'&&process.env.GITHUB_ACTIONS==='true'&&
       process.env.GITHUB_REF==='refs/heads/E-dev'&&process.env.ImageOS==='win25-vs2026'&&
       process.env.ImageVersion==='20261207.335.1','unsupported_host');
    const roots={stock:fs.realpathSync(args['--stock']),candidate:fs.realpathSync(args['--candidate'])};
    need(roots.stock!==roots.candidate,'unsupported_host');
    const modules=fs.realpathSync(process.env.DEX_MEDIA_QA_STOCK_MODULES);
    need(modules.toLowerCase()===path.join(roots.stock,'code','build','node_modules').toLowerCase(),'unsupported_host');
    const python=bridgeInterpreter(process.env.DEX_MEDIA_QA_PYTHON);
    const {_electron}=require(path.join(modules,'@playwright','test'));
    const {openFixture}=require('./fixture.cjs');
    for(const id of CASES) rows.push(await attempt(id,roots[id.role],modules,_electron,openFixture,python));
    result={status:'PASS',stage:'complete',cases:rows};
  }catch(e){
    result=holdReceipt(rows,e);
  }
  fs.writeFileSync(args['--receipt'],JSON.stringify(result)+'\n',{mode:0o600,flag:'wx'});
  return result.status==='PASS'?0:2;
}


async function selfTest(){
  // Does not import the fixture or Playwright, start a process, or touch OS input.
  const assert=require('node:assert/strict');
  const origin='http://127.0.0.1:49300';
  const modal=(n)=>({id:n,hwnd:String(n+100),pid:321,x:22,y:30});
  function mock(id,bad=false){
    let phase='new',firstChecked=false,fixtureChecked=false,read=0;
    const events=[],clicks=[];
    return {clicks,
      fixture:{url:origin+'/00000000000000000000000000000001/page',events:()=>[...events],
        releaseSecond(){
          assert.equal(phase,'first');
          assert.equal(firstChecked,true);
          events.push('second-invoked');
          if(id.role==='stock')events.push('second-denied');
          return true;
        }},
      obs:{
        trigger:async()=>modal(1),
        modal:async(heading,action)=>{
          if(phase==='first'){
            const expected=id.scenario==='combined'?'camera and microphone':device[id.first];
            assert.equal(heading,origin+' wants to use your '+expected+'.');
            assert.equal(action,id.a);
            return modal(bad&&read++>0?9:2);
          }
          assert.equal(phase,'second');
          assert.equal(heading,origin+' wants to use your '+device[id.first==='audio'?'video':'audio']+'.');
          assert.equal(action,id.b);
          return modal(3);
        },
        presence:async()=>({count:phase==='done'?0:1}),
        native:async(m,act)=>{
          if(act==='check'){
            if(m.id===1)fixtureChecked=true;
            if(m.id===2)firstChecked=true;
            return;
          }
          clicks.push(m.id);
          if(m.id===1){assert.equal(fixtureChecked,true);phase='first';events.push('first-invoked');}
          if(m.id===2){
            events.push('first-'+id.x);
            phase=id.b?'second':'done';
            if(id.scenario==='overlap'&&id.role==='candidate'&&!id.b)events.push('second-denied');
          }
          if(m.id===3){phase='done';events.push('second-'+id.y);}
        },
      }};
  }
  for(const id of CASES){
    const m=mock(id);
    const row=await drive(id,m.fixture,m.obs);
    assert.deepEqual(row,{case:id.id,firstOwned:true,secondInvokedWhileFirst:id.scenario==='overlap',
       secondOwned:Boolean(id.b),fakeDeviceSandbox:true,firstOutcome:id.x,secondOutcome:id.y});
    assert.deepEqual(m.clicks,id.b?[1,2,3]:[1,2]);
  }
  const bad=mock(CASES[1],true);
  await assert.rejects(drive(CASES[1],bad.fixture,bad.obs),/prompt_ownership_unverified/);
  assert.deepEqual(bad.clicks,[1]);
  const noIdentity=mock(CASES[0]);
  noIdentity.obs.native=async()=>{throw new Hold('prompt_ownership_unverified');};
  await assert.rejects(drive(CASES[0],noIdentity.fixture,noIdentity.obs),/prompt_ownership_unverified/);
  assert.deepEqual(noIdentity.clicks,[]);
  const marked=mock(CASES[0],true);
  let snapshotHold;
  try { await drive(CASES[0],marked.fixture,marked.obs); } catch (e) { snapshotHold=e; }
  assert.deepEqual(holdReceipt([],snapshotHold),{status:'HOLD',stage:'prompt_ownership_unverified',cases:[],
    witness:{phase:'pending_modal_snapshot',guard:'observer_snapshot'}});
  assert.equal('witness' in holdReceipt([{case:'stock_audio_overlap'}],snapshotHold),false);
  const goneBeforeAction=ownership('first_choice_click','foreground');
  assert.deepEqual(holdReceipt([],goneBeforeAction).witness,{phase:'first_choice_click',guard:'foreground'});
  assert.equal('witness' in holdReceipt([],ownership('not_a_phase','foreground')),false);
  assert.equal('witness' in holdReceipt([],ownership('fixture_click','observer_snapshot')),false);
  assert.equal('witness' in holdReceipt([],ownership('first_choice_snapshot','foreground')),false);
  for(const tag of ['process','cursor','sendinput','native_helper']) assert.deepEqual(bridgeLine('guard '+tag),{guard:tag});
  for(const raw of ['guard observer_snapshot','guard process\nsecret','guard image C:\\Raw','owned trailing','guard constructor'])
    assert.equal(bridgeLine(raw),null);
  const target={id:8,pid:412,parentId:7,parent:'789',hwnd:'123',x:20,y:30,w:100,h:100,kind:'modal',documentStamp:12345,frameToken:'mock',points:[[20,30],[24,26],[16,26]],button:[8,17,32,43],viewX:0,viewY:0,viewWidth:100,viewHeight:100};
  assert.deepEqual(inputFrame(target,'check','first_modal_check'),
    {op:'check',kind:'modal',parent:'789',hwnd:'123',x:20,y:30,w:100,h:100,points:[[20,30],[24,26],[16,26]]});
  assert(sameTarget(target,{...target})&&!sameTarget(target,{...target,x:21})&&!sameTarget(target,{...target,parent:'790'}));
  assert(!sameTarget(target,{...target,documentStamp:12346})&&!sameTarget(target,{...target,frameToken:'different'}));
  for(const patch of [{pid:3},{hwnd:'90000000000000000000'},{y:100},{kind:'fixture'},
    {points:[[21,30],[24,26],[16,26]]},{points:[[20,30],[21,31],[22,32]]}])
    assert.throws(()=>inputFrame({...target,...patch},'press','first_choice_click'),/prompt_ownership_unverified/);
  assert(!sameTarget(target,{...target,points:[[20,30],[25,26],[16,26]]}));
  assert(!sameTarget(target,{...target,button:[8,17,33,43]}));
  assert(!sameTarget(target,{...target,viewWidth:101}));
  let events=[];
  const record=async(info,phase)=>{assert(sameTarget(info,target));events.push(phase);};
  await dispatchObserved(target,'check','first_modal_check',async()=>({...target}),record);
  assert.deepEqual(events,['check']);
  events=[];
  await dispatchObserved(target,'click','first_choice_click',async()=>({...target}),record);
  assert.deepEqual(events,['position','press']);
  for(const changed of [{frameToken:'moved-frame'},{documentStamp:12378},{points:[[20,30],[25,26],[16,26]]},
                       {button:[8,17,33,43]},{viewWidth:101},{parent:'999'},null]){
    events=[];let count=0;
    const reads=async()=>count++===0?target:changed?{...target,...changed}:null;
    await assert.rejects(dispatchObserved(target,'click','first_choice_click',reads,record),/prompt_ownership_unverified/);
    assert.deepEqual(events,['position']);
  }
  console.log('Offline consent matrix and post-position exact-document gate passed; no native app, input, or device.');
  return 0;
}


module.exports={CASES,drive,argumentsFor};
if(require.main===module) {
  const args=process.argv.slice(2);
  const result=args.length===1&&args[0]==='--self-test'?selfTest():main(args);
  result.then(code=>{process.exitCode=code;},()=>{process.exitCode=2;});
}

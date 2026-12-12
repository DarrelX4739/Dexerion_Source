'use strict';
// Immutable Beta combined microphone + camera controls; synthetic devices only.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {spawn}=require('node:child_process');
const {performance}=require('node:perf_hooks');
const {setTimeout:sleep}=require('node:timers/promises');
const CASES=Object.freeze([
  Object.freeze({id:'combined_deny',first:'audio',scenario:'combined',choice:'Deny',outcome:'denied',passive:true}),
  Object.freeze({id:'combined_allow',first:'audio',scenario:'combined',choice:'Allow',outcome:'allowed',passive:false}),
]);
const STAGES=new Set(['unsupported_host','stock_launch_unverified','permission_status_unverified',
  'synthetic_trigger_unverified','prompt_missing','prompt_ownership_unverified',
  'consent_outcome_unverified','cleanup_unverified']);
const TERMINALS=new Set(['allowed','denied','failed']);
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
const onlyUnattempted=id=>({...rowFor(id),stage:'not_attempted'});
function stageOf(error,fallback='unsupported_host'){
  return error instanceof Hold&&STAGES.has(error.message)?error.message:fallback;
}
function rowFor(id){
  return {case:id.id,stage:'stock_launch_unverified',firstInvoked:false,ownedPrompt:false,
    choiceSent:false,terminal:'none',noExtra:false,cleanup:false,
    permissions:{microphone:'not_checked',camera:'not_checked'}};
}
function receipt(rows,error){
  const failure=rows.find(row=>row.stage==='cleanup_unverified')||rows.find(row=>row.stage!=='complete'&&row.stage!=='not_attempted');
  const good=!error&&!failure&&rows.length===CASES.length&&rows.every(
    (row,i)=>row.case===CASES[i].id&&row.firstInvoked&&row.ownedPrompt&&row.choiceSent&&
      row.terminal===CASES[i].outcome&&row.noExtra&&row.cleanup&&
      (i===0?qualifies(row.permissions):
        row.permissions.microphone==='not_checked'&&row.permissions.camera==='not_checked'));
  return {status:good?'PASS':'HOLD',stage:good?'complete':stageOf(error,failure?.stage||'unsupported_host'),cases:rows};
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

const PERMISSION_STATES=new Set(['denied','prompt','granted','unsupported','failed','not_checked']);
function permissionPair(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||
    Object.keys(value).sort().join(',')!=='camera,microphone'||
    !PERMISSION_STATES.has(value.microphone)||!PERMISSION_STATES.has(value.camera))return null;
  return {microphone:value.microphone,camera:value.camera};
}
function qualifies(value){
  const row=permissionPair(value);
  return Boolean(row&&[row.microphone,row.camera].every(x=>x==='denied'||x==='prompt'));
}
async function pagePermissionRead(expectedStamp){
  // This entire callback runs in the one exact first-party test document
  // without activating it. Never prompt for nor request a permission here.
  const current=()=>Number.isFinite(expectedStamp)&&expectedStamp>0&&performance.timeOrigin===expectedStamp&&
    document.visibilityState==='visible'&&document.readyState==='complete'&&window.isSecureContext&&
    window.devicePixelRatio===1&&window.visualViewport?.scale===1&&window.visualViewport?.offsetLeft===0&&
    window.visualViewport?.offsetTop===0&&window.scrollX===0&&window.scrollY===0&&
    document.getElementById('begin')?.textContent==='Start synthetic test'&&
    document.getElementById('begin')?.disabled===false;
  if(!current())return null;
  async function one(name){
    if(typeof navigator.permissions?.query!=='function')return 'unsupported';
    try{
      const status=await navigator.permissions.query({name});
      const state=status?.state;
      return ['denied','prompt','granted'].includes(state)?state:'failed';
    }catch(ex){
      return ['TypeError','NotSupportedError'].includes(ex?.name)?'unsupported':'failed';
    }
  }
  const [microphone,camera]=await Promise.all([one('microphone'),one('camera')]);
  return current()?{microphone,camera}:null;
}
const PASSIVE_QUERY_SOURCE="("+String(pagePermissionRead)+")";
async function passivePermissions(electron,opts,target){
  const read=await electron.evaluate(async ({app,BrowserWindow,session},{opts,target,callback})=>{
    const same=(a,b)=>String(a).toLowerCase().replace(/\//g,'\\')===String(b).toLowerCase().replace(/\//g,'\\');
    if(!same(process.execPath,opts.exec)||!same(app.getAppPath(),opts.root)||
       !same(app.getPath('userData'),opts.profile)||process.pid!==target.pid||process.versions.electron!=='44.11.6')return null;
    const parent=BrowserWindow.fromId(target.id);
    if(!parent||parent.isDestroyed()||parent.getParentWindow())return null;
    const views=(parent.contentView.children||[]).filter(v=>v.webContents&&!v.webContents.isDestroyed()&&
      v.webContents.getURL()===opts.fixture);
    if(views.length!==1)return null;
    const view=views[0],wc=view.webContents,frame=wc.mainFrame;
    const win=parent.getNativeWindowHandle();
    if(!Buffer.isBuffer(win)||win.length!==8||win.readBigUInt64LE().toString()!==target.hwnd)return null;
    const current=()=>{
      if(parent.isDestroyed()||wc.isDestroyed()||!parent.isVisible()||parent.isMinimized()||!parent.isFocused()||
         BrowserWindow.getFocusedWindow()!==parent||!view.getVisible()||wc.getURL()!==opts.fixture||
         wc.session!==session.defaultSession||wc.getZoomFactor()!==1||wc.isLoadingMainFrame()||
         !frame||frame.detached||frame.url!==opts.fixture||frame.visibilityState!=='visible'||
         frame.frameToken!==target.frameToken||wc.mainFrame?.frameToken!==target.frameToken||
         BrowserWindow.getAllWindows().some(w=>!w.isDestroyed()&&(w.isModal()||w.webContents.getURL()===opts.dialog)))return false;
      const pref=wc.getLastWebPreferences(),id=wc.getOSProcessId();
      return pref?.sandbox===true&&pref.contextIsolation===true&&pref.nodeIntegration===false&&id>0&&
        app.getAppMetrics().some(m=>m.pid===id&&m.sandboxed===true);
    };
    if(!current())return null;
    const data=await frame.executeJavaScript(callback+'('+JSON.stringify(target.documentStamp)+')',false);
    return current()?data:null;
  },{opts,target,callback:PASSIVE_QUERY_SOURCE});
  return permissionPair(read);
}

async function dispatchObserved(info,act,phase,read,bindings,beforePress=()=>{}){
  checkOwnership(act==='check'||act==='click',phase,'bad_argument');
  const fresh=await read();
  checkOwnership(sameTarget(info,fresh),phase,'bad_argument');
  if(act==='check')return bindings(fresh,'check',phase);
  await bindings(fresh,'position',phase);
  // Moving the cursor may change hover/geometry/visibility, but never grants
  // consent. Read the same exact owner/document/role before an armed press.
  const after=await read();
  checkOwnership(sameTarget(info,after)&&sameTarget(fresh,after),phase,'bad_argument');
  beforePress(phase);
  return bindings(after,'press',phase);
}

function makeObserver(app,opts,bindings,beforePress){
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
    permissions:async target=>{
      const proven=snapshots.get(target);
      if(proven?.phase!=='fixture')return null;
      const before=await query('fixture',null,null);
      if(!sameTarget(target,before))return null;
      const found=await bounded(passivePermissions(app,opts,target),3000,'permission_status_unverified')
        .catch(()=>({microphone:'failed',camera:'failed'}));
      const after=await query('fixture',null,null);
      return sameTarget(target,after)?found:null;
    },
    native:async(info,act,phase)=>{
      const proof=snapshots.get(info);
      checkOwnership(proof,phase,'bad_argument');
      return dispatchObserved(info,act,phase,()=>query(proof.phase,proof.heading,proof.action),bindings,beforePress);
    },
  };
}

function observe(row,fixture){
  const events=fixture.events();
  row.firstInvoked=row.firstInvoked||events.includes('first-invoked');
  if(row.firstInvoked){
    const result=events.filter(s=>s.startsWith('first-')&&s!=='first-invoked');
    const status=result.length===1?result[0].slice(6):null;
    if(TERMINALS.has(status))row.terminal=status;
    else if(result.length>1) row.terminal='none';
  }
}
function pendingBeforePress(fixture,phase){
  const events=fixture.events();
  if(phase==='fixture_click')need(events.length===0,'synthetic_trigger_unverified');
  else need(phase==='first_choice_click'&&events.length===1&&events[0]==='first-invoked',
            'consent_outcome_unverified');
}
async function noFollowup(obs,fixture){
  const end=performance.now()+425;
  do {
    const p=await obs.presence();
    need(p&&p.count===0,'consent_outcome_unverified');
    need(!fixture.events().some(e=>e.startsWith('second-')),'consent_outcome_unverified');
    if(performance.now()<end) await sleep(70);
  }while(performance.now()<end);
}
async function drive(id,fixture,obs,row){
  const heading=new URL(fixture.url).origin+' wants to use your camera and microphone.';
  const trigger=await until(()=>obs.trigger(),7500,'synthetic_trigger_unverified');
  if(id.passive){
    need(fixture.events().length===0,'permission_status_unverified');
    await obs.native(trigger,'check','fixture_click'); // Read-only native ownership; never positions or presses.
    need(fixture.events().length===0,'permission_status_unverified');
    const read=await obs.permissions(trigger);
    const scoped=permissionPair(read);
    if(scoped)row.permissions=scoped;
    need(fixture.events().length===0&&qualifies(scoped),'permission_status_unverified');
    await obs.native(trigger,'check','fixture_click'); // Same owned foreground after the passive pair.
    need(fixture.events().length===0,'permission_status_unverified');
  }else{
    await obs.native(trigger,'check','fixture_click');
  }
  await obs.native(trigger,'click','fixture_click');
  await until(()=>{observe(row,fixture);return row.firstInvoked;},5000,'synthetic_trigger_unverified');
  const first=await until(()=>obs.modal(heading,id.choice),7500,'prompt_missing');
  await obs.native(first,'check','first_modal_check');
  row.ownedPrompt=true;
  const firstButton=await obs.modal(heading,id.choice);
  checkOwnership(sameTarget(first,firstButton),'first_choice_snapshot','observer_snapshot');
  observe(row,fixture);
  pendingBeforePress(fixture,'first_choice_click');
  await obs.native(firstButton,'click','first_choice_click');
  row.choiceSent=true;
  const result=await until(()=>{observe(row,fixture);return row.terminal!=='none'&&row.terminal;},
                            4500,'consent_outcome_unverified');
  need(result===id.outcome,'consent_outcome_unverified');
  // Exact combined fixture reports Allow only if both expected generated
  // kinds were present and all generated tracks were successfully stopped.
  await noFollowup(obs,fixture);
  row.noExtra=true;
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
  const launchFailure='stock_launch_unverified';
  const row=rowFor(id);
  let owned=null, parent=null, bridge=null, bound=false, wrapper=null;
  let fixture=null, profile=null, electron=null, failure=null, launched=false, launchedUnknown=false;
  try {
    const cwd=path.join(source,'code','build');
    const exe=fs.realpathSync(path.join(modules,'electron','dist','electron.exe'));
    const ready=path.join(cwd,'e2e','windows-electron-ready.cjs');
    const dialog=pathToFileURL(path.join(source,'code','code','src','renderer','dialog.html')).href;
    need(fs.statSync(ready).isFile(),'unsupported_host');
    profile=await fs.promises.mkdtemp(path.join(os.tmpdir(),'dexerion-synthetic-consent-'));
    fixture=await openFixture({first:id.first,scenario:id.scenario});
    need(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/[0-9a-f]{32}\/page$/.test(fixture.url),launchFailure);
    launchedUnknown=true;
    electron=await executor.launch({executablePath:exe,chromiumSandbox:true,cwd,
      args:['-r',ready,'.','--user-data-dir='+profile,'--use-fake-device-for-media-stream',fixture.url],
      env:isolatedEnv(modules),timeout:24000});
    launched=true;launchedUnknown=false;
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
    },phase=>pendingBeforePress(fixture,phase));
    await drive(id,fixture,observer,row);
  }catch(e){ failure=e instanceof Hold?e:new Hold(electron?'consent_outcome_unverified':launchFailure); }
  try{
    if(electron) {
      await bounded(electron.close(),6000,'cleanup_unverified');
      if(!bound&&owned!==null) await until(()=>gone(owned),3500,'cleanup_unverified');
      else if(!bound&&!failure) throw new Hold('cleanup_unverified');
      // The exact known Playwright launcher and, if bound, native held
      // Electron main both drain before starting another fresh case.
      if(launched) await until(()=>wrapper&&
        (Number.isInteger(wrapper.exitCode)||(typeof wrapper.signalCode==='string'&&wrapper.signalCode.length>0)),3500,'cleanup_unverified');
    }
    if(launchedUnknown) throw new Hold('cleanup_unverified');
  }catch{failure=new Hold('cleanup_unverified');}
  try{
    if(bridge&&!await bridge.dispose()) throw new Hold('cleanup_unverified');
  }catch{failure=new Hold('cleanup_unverified');}
  try{
    if(fixture)observe(row,fixture);
  }catch{if(!failure)failure=new Hold('consent_outcome_unverified');}
  try{
    if(fixture)await bounded(fixture.close(),3000,'cleanup_unverified');
  }catch{failure=new Hold('cleanup_unverified');}
  try{
    if(profile&&failure?.message!=='cleanup_unverified')
      await fs.promises.rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }catch{failure=new Hold('cleanup_unverified');}
  row.cleanup=failure?.message!=='cleanup_unverified';
  row.stage=failure?stageOf(failure,'stock_launch_unverified'):'complete';
  return row;
}

function argumentsFor(argv){
  if(argv.length!==4||argv[0]!=='--beta'||argv[2]!=='--receipt'||
    !path.isAbsolute(argv[1])||!path.isAbsolute(argv[3]))throw Error('usage');
  return {beta:argv[1],receipt:argv[3]};
}
async function collectCombined(run){
  const rows=[];
  for(const id of CASES){
    if(rows.length&&(!rows[0].cleanup||rows[0].stage!=='complete')){rows.push(onlyUnattempted(id));continue;}
    rows.push(await run(id));
  }
  return rows;
}
async function main(argv){
  const args=argumentsFor(argv);
  let result;
  try{
    need(process.platform==='win32'&&process.arch==='x64'&&process.env.GITHUB_ACTIONS==='true'&&
       process.env.GITHUB_REF==='refs/heads/E-dev'&&process.env.ImageOS==='win25-vs2026'&&
       process.env.ImageVersion==='20261207.335.1','unsupported_host');
    const stock=fs.realpathSync(args.beta),modules=fs.realpathSync(process.env.DEX_MEDIA_QA_STOCK_MODULES);
    need(modules.toLowerCase()===path.join(stock,'code','build','node_modules').toLowerCase(),'unsupported_host');
    const python=bridgeInterpreter(process.env.DEX_MEDIA_QA_PYTHON);
    const {_electron}=require(path.join(modules,'@playwright','test'));
    const {openFixture}=require('./fixture.cjs');
    result=receipt(await collectCombined(id=>attempt(id,stock,modules,_electron,openFixture,python)));
  }catch(e){result=receipt([],e);}
  fs.writeFileSync(args.receipt,JSON.stringify(result)+'\n',{mode:0o600,flag:'wx'});
  return result.status==='PASS'?0:2;
}


async function selfTest(){
  const assert=require('node:assert/strict');
  const origin='http://127.0.0.1:49300';
  const baseline={microphone:'prompt',camera:'denied'};
  function mock(id,{query=baseline,terminal=id.outcome,early=false,extra=false,stale=false,afterQuery=[]}={}){
    const events=[],calls=[];
    let started=false,checked=false,snapshots=0;
    const live={id:2,hwnd:'102',frameToken:'expected',documentStamp:77};
    return {events,calls,fixture:{url:origin+'/00000000000000000000000000000001/page',events:()=>[...events],
      releaseSecond(){throw Error('second request forbidden');}},obs:{
        trigger:async()=>({id:1,hwnd:'101'}),
        permissions:async trigger=>{
          assert(trigger.id===1&&!started&&!checked&&events.length===0);
          assert.deepEqual(calls,[[1,'check','fixture_click']]);
          calls.push('passive');events.push(...afterQuery);return query;
        },
        modal:async(heading,choice)=>{
          assert(started&&heading===origin+' wants to use your camera and microphone.'&&choice===id.choice);
          return stale&&++snapshots>1?{...live,documentStamp:78}:live;
        },
        native:async(info,op,phase)=>{
          calls.push([info.id,op,phase]);
          if(info.id===1&&op==='click'){started=true;events.push('first-invoked');}
          if(info.id===2&&op==='check'){checked=true;if(early)events.push('first-'+terminal);}
          if(info.id===2&&op==='click'){assert(checked);events.push('first-'+terminal);}
        },
        presence:async()=>({count:extra?1:0}),
      }};
  }
  const full=await collectCombined(async id=>{
    const m=mock(id),row=rowFor(id);
    await drive(id,m.fixture,m.obs,row);
    row.stage='complete';row.cleanup=true;
    assert.deepEqual(m.calls,id.passive?[[1,'check','fixture_click'],'passive',[1,'check','fixture_click'],[1,'click','fixture_click'],
      [2,'check','first_modal_check'],[2,'click','first_choice_click']]:
      [[1,'check','fixture_click'],[1,'click','fixture_click'],[2,'check','first_modal_check'],[2,'click','first_choice_click']]);
    return row;
  });
  assert.deepEqual(full.map(x=>x.case),['combined_deny','combined_allow']);
  assert(full[0].terminal==='denied'&&full[1].terminal==='allowed'&&receipt(full).status==='PASS');
  assert.deepEqual(full[1].permissions,{microphone:'not_checked',camera:'not_checked'});
  const id=CASES[0];
  for(const query of [null,{...baseline,microphone:'granted'},{...baseline,camera:'unsupported'},
     {...baseline,camera:'failed'},{...baseline,origin:'secret'},{...baseline,microphone:'not_checked'}]){
    const m=mock(id,{query}),row=rowFor(id);
    await assert.rejects(drive(id,m.fixture,m.obs,row),/permission_status_unverified/);
    assert.deepEqual(m.calls,[[1,'check','fixture_click'],'passive']);
    if(query?.microphone==='granted')assert.equal(row.permissions.microphone,'granted');
    assert(!row.firstInvoked&&!row.choiceSent);
  }
  const raced=mock(id,{afterQuery:['first-invoked']});
  await assert.rejects(drive(id,raced.fixture,raced.obs,rowFor(id)),/permission_status_unverified/);
  assert.deepEqual(raced.calls,[[1,'check','fixture_click'],'passive']);
  for(const [opts,terminal,choice] of [[{early:true},'denied',false],[{terminal:'allowed'},'allowed',true],
      [{extra:true},'denied',true],[{stale:true},'none',false]]){
    const m=mock(id,opts),row=rowFor(id);
    await assert.rejects(drive(id,m.fixture,m.obs,row),e=>['consent_outcome_unverified','prompt_ownership_unverified'].includes(e.message));
    assert(row.firstInvoked&&row.ownedPrompt&&!row.noExtra);
    assert.equal(row.choiceSent,choice);
    assert.equal(row.terminal,terminal);
  }
  for(const stage of ['cleanup_unverified','permission_status_unverified','prompt_missing']){
    const held=await collectCombined(async(id)=>{
      assert.equal(id.id,'combined_deny');
      return {...rowFor(id),cleanup:stage!=='cleanup_unverified',stage};
    });
    assert.deepEqual(held[1],onlyUnattempted(CASES[1]));
    assert.equal(receipt(held).stage,stage);
    assert(!JSON.stringify(receipt(held)).includes('witness'));
  }
  assert.deepEqual(receipt([],new Hold('unsupported_host')),{status:'HOLD',stage:'unsupported_host',cases:[]});
  const target={id:8,pid:412,parentId:7,parent:'789',hwnd:'123',x:20,y:30,w:100,h:100,kind:'modal',
    documentStamp:12345,frameToken:'mock',points:[[20,30],[24,26],[16,26]],button:[8,17,32,43],
    viewX:0,viewY:0,viewWidth:100,viewHeight:100};
  const events=['first-invoked'];
  let steps=[];
  await assert.rejects(dispatchObserved(target,'click','first_choice_click',async()=>target,
    async(info,action)=>{
      assert(sameTarget(info,target));
      steps.push(action);
      if(action==='position')events.push('first-denied');
    },phase=>pendingBeforePress({events:()=>events},phase)),/consent_outcome_unverified/);
  assert.deepEqual(steps,['position']);
  // Execute only the exact closed renderer function in an inert JS context.
  // Its entire fake navigator contains the ordinary read-only Permissions method.
  const vm=require('node:vm'), names=[];
  const fakeBrowser={
    performance:{timeOrigin:101},
    document:{visibilityState:'visible',readyState:'complete',
      getElementById:k=>k==='begin'?{textContent:'Start synthetic test',disabled:false}:null},
    window:{isSecureContext:true,devicePixelRatio:1,visualViewport:{scale:1,offsetLeft:0,offsetTop:0},scrollX:0,scrollY:0},
    navigator:{permissions:{query:async({name})=>{
      names.push(name);
      if(name==='microphone')return {state:'prompt'};
      const e=Error('unexpected details must be suppressed');e.name='NotSupportedError';throw e;
    }}},
  };
  const readOnly=await vm.runInNewContext(PASSIVE_QUERY_SOURCE+'(101)',fakeBrowser);
  assert.deepEqual(permissionPair(readOnly),{microphone:'prompt',camera:'unsupported'});
  assert.deepEqual(names,['microphone','camera']);
  assert.equal(await vm.runInNewContext(PASSIVE_QUERY_SOURCE+'(102)',fakeBrowser),null);
  assert.deepEqual(names,['microphone','camera']);
  console.log('Offline beta combined Deny/Allow, passive query and pre-PRESS guards passed; no native app, input, or device.');
  return 0;
}


module.exports={CASES,drive,argumentsFor,collectCombined};
if(require.main===module) {
  const args=process.argv.slice(2);
  const result=args.length===1&&args[0]==='--self-test'?selfTest():main(args);
  result.then(code=>{process.exitCode=code;},()=>{process.exitCode=2;});
}

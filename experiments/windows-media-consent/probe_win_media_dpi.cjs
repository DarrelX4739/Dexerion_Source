'use strict';
// One exact stock source launch; read-only three-point coordinate diagnosis.
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const {performance}=require('node:perf_hooks');
const {setTimeout:sleep}=require('node:timers/promises');
const ELECTRON='f85deacab8fbe16c0d23c535b7f8117f840c658065c30585bc47b2b840b14f03';
const FIXTURE='2a84eedc36b214d76fc0bea58063d9d2875f74ca';
const STAGES=new Set(['unsupported_host','stock_launch_unverified','fixture_identity_unverified',
  'native_observer_unverified','cleanup_unverified']);
const CONTEXT=new Set(['pm_v2','pm_v1','system','unaware_gdi_scaled','unaware','unknown']);
const BITS=['clientGeometry','mapMatches','inverseMatches','logicalRoundTrip','logicalIdentity','ownHit','stableGeometry'];
const ENV=new Set(['SYSTEMROOT','WINDIR','SYSTEMDRIVE','PATH','PATHEXT','COMSPEC','TEMP','TMP','USERPROFILE',
  'HOMEDRIVE','HOMEPATH','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMW6432','PROGRAMDATA','COMMONPROGRAMFILES',
  'LOCALAPPDATA','APPDATA','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS']);
class Hold extends Error {}
function need(value,tag){if(!value)throw new Hold(tag);return value;}
function keys(value,ls){return value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).sort().join('\0')===[...ls].sort().join('\0');}
function int(v,lo,hi){return Number.isInteger(v)&&v>=lo&&v<=hi;}
function pid(v){return int(v,5,0x7fffffff);}
function hwnd(v){return typeof v==='string'&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=0x7fffffffffffffffn;}
function childEnv(modules){
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>ENV.has(k.toUpperCase())));
  return modules?{...env,NODE_PATH:modules}:env;
}
async function bound(p,ms,stage){
  let timer;
  try{return await Promise.race([p,new Promise((_,rej)=>{timer=setTimeout(()=>rej(new Hold(stage)),ms);})]);}
  finally{clearTimeout(timer);}
}
async function until(fn,ms){
  const end=performance.now()+ms;
  while(performance.now()<end){
    const got=await fn();
    if(got)return got;
    await sleep(70);
  }
  throw new Hold('fixture_identity_unverified');
}
function admissible(proof){
  return keys(proof,['targetContext','nativeDpi','observerPmV2','sameForeground',...BITS])&&
    CONTEXT.has(proof.targetContext)&&int(proof.nativeDpi,48,960)&&proof.observerPmV2===true&&
    proof.sameForeground===true&&BITS.every(k=>typeof proof[k]==='boolean');
}
function report(witness,error){
  if(witness){
    need(admissible(witness),'native_observer_unverified');
    return {status:'OBSERVED',stage:'complete',witness:{kind:'DIAGNOSTIC_ONLY',...witness,sameDocument:true}};
  }
  return {status:'HOLD',stage:error instanceof Hold&&STAGES.has(error.message)?error.message:'unsupported_host',witness:null};
}
function host(){
  return process.platform==='win32'&&process.arch==='x64'&&process.env.GITHUB_ACTIONS==='true'&&
    process.env.GITHUB_REF==='refs/heads/E-dev'&&process.env.ImageOS==='win25-vs2026'&&
    process.env.ImageVersion==='20261207.335.1';
}
function fixtures(){
  const file=path.join(__dirname,'fixture.cjs');
  const raw=fs.readFileSync(file);
  const blob=crypto.createHash('sha1').update('blob '+raw.length+'\0').update(raw).digest('hex');
  need(raw.length<=65536&&blob===FIXTURE,'unsupported_host');
  return require(file);
}
async function exePin(exe){
  const st=fs.statSync(exe);
  need(st.isFile()&&st.size>0&&st.size<400*1024*1024,'stock_launch_unverified');
  const src=fs.createReadStream(exe),hash=crypto.createHash('sha256');
  const result=(async()=>{for await(const data of src)hash.update(data);return hash.digest('hex');})();
  try{need(await bound(result,10000,'stock_launch_unverified')===ELECTRON,'stock_launch_unverified');}
  finally{src.destroy();}
}
function pointSet(points,w,h){
  if(!Array.isArray(points)||points.length!==3||!points.every(p=>Array.isArray(p)&&p.length===2&&
    int(p[0],0,w-1)&&int(p[1],0,h-1)))return false;
  const [a,b,c]=points;
  return (b[0]-a[0])*(c[1]-a[1])!==(b[1]-a[1])*(c[0]-a[0]);
}
function sameDoc(a,b){
  return !!(a&&b&&['pid','id','hwnd','w','h','offsetX','offsetY','viewW','viewH','stamp','frameToken'].every(k=>a[k]===b[k])&&
     JSON.stringify(a.points)===JSON.stringify(b.points));
}
async function inspect(electron,opts){
  const result=await bound(electron.evaluate(async ({app,BrowserWindow,session},{url,dialog,exe,root,profile})=>{
    const same=(a,b)=>String(a).replace(/\//g,'\\').toLowerCase()===String(b).replace(/\//g,'\\').toLowerCase();
    if(!same(process.execPath,exe)||!same(app.getAppPath(),root)||!same(app.getPath('userData'),profile)||
       process.versions.electron!=='44.11.6'||!app.commandLine.hasSwitch('use-fake-device-for-media-stream')||
       ['no-sandbox','disable-setuid-sandbox','disable-web-security','disable-site-isolation-trials',
        'use-fake-ui-for-media-stream','auto-accept-camera-and-microphone-capture',
        'use-file-for-fake-video-capture','use-file-for-fake-audio-capture'].some(f=>app.commandLine.hasSwitch(f))||
        process.env.ELECTRON_DISABLE_SANDBOX)return null;
    const all=BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed());
    if(all.some(w=>w.isModal()||w.webContents.getURL()===dialog))return null;
    const current=all.flatMap(w=>w.getParentWindow()?[]:(w.contentView.children||[]).filter(v=>v.webContents&&
      !v.webContents.isDestroyed()&&v.webContents.getURL()===url).map(v=>({w,v})));
    if(current.length!==1)return null;
    const {w,v}=current[0],wc=v.webContents;
    const owned=()=>!w.isDestroyed()&&!wc.isDestroyed()&&!w.getParentWindow()&&w.isVisible()&&!w.isMinimized()&&
      w.isFocused()&&BrowserWindow.getFocusedWindow()===w&&v.getVisible()&&wc.getURL()===url&&wc.getZoomFactor()===1&&
      wc.session===session.defaultSession&&!wc.isLoadingMainFrame();
    if(!owned())return null;
    const prefs=wc.getLastWebPreferences(),renderer=wc.getOSProcessId();
    if(!prefs||prefs.sandbox!==true||prefs.contextIsolation!==true||prefs.nodeIntegration!==false||renderer<=0||
      !app.getAppMetrics().some(m=>m.pid===renderer&&m.sandboxed===true))return null;
    const frame=wc.mainFrame,view=v.getBounds(),box=w.getContentBounds();
    if(!frame||frame.detached||frame.url!==url||frame.visibilityState!=='visible'||!frame.frameToken)return null;
    const frameToken=frame.frameToken;
    const sample=await wc.executeJavaScript('('+String(()=>{
      if(document.readyState!=='complete'||document.visibilityState!=='visible'||!window.isSecureContext||
        window.devicePixelRatio!==1||window.visualViewport?.scale!==1||window.visualViewport?.offsetLeft!==0||
        window.visualViewport?.offsetTop!==0||window.scrollX!==0||window.scrollY!==0||
        !Number.isFinite(performance.timeOrigin)||performance.timeOrigin<=0)return null;
      const button=document.getElementById('begin');
      if(!button||button.disabled||button.textContent!=='Start synthetic test'||button.getClientRects().length!==1)return null;
      const r=button.getBoundingClientRect();
      const points=[[.5,.5],[.25,.25],[.75,.25]].map(([x,y])=>[Math.round(r.left+r.width*x),Math.round(r.top+r.height*y)]);
      if(points.some(([x,y])=>{
        if(x<0||y<0||x>=innerWidth||y>=innerHeight)return true;
        const hit=document.elementFromPoint(x,y);
        return !hit||(hit!==button&&!button.contains(hit));
      }))return null;
      return {stamp:performance.timeOrigin,w:innerWidth,h:innerHeight,points};
    })+')()',false);
    if(!sample||!owned()||wc.mainFrame?.frameToken!==frameToken||frame.detached||frame.url!==url||
      frame.visibilityState!=='visible'||sample.w!==view.width||sample.h!==view.height||
      JSON.stringify(view)!==JSON.stringify(v.getBounds())||JSON.stringify(box)!==JSON.stringify(w.getContentBounds()))return null;
    const native=w.getNativeWindowHandle();
    if(!Buffer.isBuffer(native)||native.length!==8)return null;
    return {pid:process.pid,id:w.id,hwnd:native.readBigUInt64LE().toString(),w:box.width,h:box.height,
      offsetX:view.x,offsetY:view.y,viewW:view.width,viewH:view.height,stamp:sample.stamp,frameToken,
      points:sample.points.map(([x,y])=>[x+view.x,y+view.y])};
  },opts),3000,'fixture_identity_unverified').catch(()=>null);
  if(!result||!pid(result.pid)||!hwnd(result.hwnd)||!int(result.w,1,8192)||!int(result.h,1,8192)||
    !pointSet(result.points,result.w,result.h)||!Number.isFinite(result.stamp)||!result.frameToken)return null;
  return result;
}
function marker(line){
  let item;
  try{item=JSON.parse(line);}catch{return null;}
  if(keys(item,['status'])&&['ready','closed','unverified'].includes(item.status))return item;
  if(keys(item,['status','proof'])&&item.status==='observed'&&admissible(item.proof))return item;
  return null;
}
function bridge(python,exe,launch=spawn){
  const env={...childEnv(),DEX_MEDIA_QA_IMAGE:exe,DEX_MEDIA_QA_NODE_IMAGE:fs.realpathSync(process.execPath)};
  for(const k of ['GITHUB_ACTIONS','GITHUB_REF','ImageOS','ImageVersion'])env[k]=process.env[k];
  const task=launch(python,['-I','-S','-B','-u',path.join(__dirname,'win_media_dpi_observer.py')],
    {windowsHide:true,stdio:['pipe','pipe','pipe'],env});
  let pending=null,buf='',ended=false,stopped=false;
  let resolveExit;
  const exit=new Promise(resolve=>{resolveExit=resolve;});
  const settle=(value)=>{
    if(!pending)return;
    const p=pending;pending=null;clearTimeout(p.t);
    p.resolve(value);
  };
  function stop(){
    if(stopped)return;
    stopped=true;settle(null);
    try{task.stdin.destroy();}catch{}
    if(!ended)try{task.kill();}catch{}
  }
  task.once('error',stop);
  task.once('close',code=>{ended=true;stopped=true;settle(null);resolveExit(code);});
  task.stderr.on('data',stop);
  task.stdin.on('error',stop);
  task.stdout.on('data',data=>{
    if(stopped)return;
    if(buf.length+data.length>768||[...data].some(c=>c>127))return stop();
    buf+=data.toString('ascii');
    const at=buf.indexOf('\n');
    if(at<0)return;
    if(!pending||at!==buf.length-1)return stop();
    const value=marker(buf.slice(0,at).replace(/\r$/,''));
    buf='';
    if(!value)return stop();
    settle(value);
  });
  async function ask(frame){
    need(!ended&&!stopped&&!pending&&!buf,'native_observer_unverified');
    const line=JSON.stringify(frame)+'\n';
    need(Buffer.byteLength(line)<512,'native_observer_unverified');
    const value=await new Promise(resolve=>{
      pending={resolve,t:setTimeout(stop,4500)};
      task.stdin.write(line,'ascii',error=>{if(error)stop();});
    });
    return need(value,'native_observer_unverified');
  }
  return {ask,finish:async()=>{
      try{
        const result=await ask({op:'finish'});
        need(result.status==='closed','cleanup_unverified');
        if(!ended)task.stdin.end();
        return await bound(exit,1500,'cleanup_unverified')===0;
      }catch{
        stop();
        try{await bound(exit,1000,'cleanup_unverified');}catch{
          try{task.unref();}catch{}
          try{task.stdout.destroy();}catch{}
          try{task.stderr.destroy();}catch{}
        }
        return false;
      }
    }};
}
async function exercise(stock,modules,python,executor,openFixture){
  let electron,fixture,profile,native,witness,failed,wrapper;
  try{
    const root=path.join(stock,'code','build');
    const exe=fs.realpathSync(path.join(modules,'electron','dist','electron.exe'));
    const ready=path.join(root,'e2e','windows-electron-ready.cjs');
    const dialog=pathToFileURL(path.join(stock,'code','code','src','renderer','dialog.html')).href;
    need(fs.statSync(ready).isFile(),'stock_launch_unverified');
    await exePin(exe);
    profile=await fs.promises.mkdtemp(path.join(os.tmpdir(),'dexerion-synthetic-dpi-'));
    fixture=await openFixture({first:'audio',scenario:'single'});
    need(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/[0-9a-f]{32}\/page$/.test(fixture.url),'stock_launch_unverified');
    electron=await executor.launch({executablePath:exe,chromiumSandbox:true,cwd:root,
      args:['-r',ready,'.','--user-data-dir='+profile,'--use-fake-device-for-media-stream',fixture.url],
      env:childEnv(modules),timeout:24000});
    wrapper=electron.process();
    need(wrapper&&pid(wrapper.pid)&&wrapper.exitCode===null,'stock_launch_unverified');
    const opts={url:fixture.url,dialog,exe,root,profile};
    const initial=await until(()=>inspect(electron,opts),7500);
    need(fixture.events().length===0&&wrapper.exitCode===null,'fixture_identity_unverified');
    native=bridge(python,exe);
    const first=await native.ask({op:'begin',pid:initial.pid,wrapper:wrapper.pid,hwnd:initial.hwnd,
      w:initial.w,h:initial.h,points:initial.points});
    need(first.status==='ready','native_observer_unverified');
    const inner=await inspect(electron,opts);
    need(sameDoc(initial,inner)&&fixture.events().length===0,'fixture_identity_unverified');
    const next=await native.ask({op:'sample'});
    need(next.status==='observed'&&admissible(next.proof),'native_observer_unverified');
    const final=await inspect(electron,opts);
    need(sameDoc(initial,inner)&&sameDoc(initial,final)&&fixture.events().length===0,'fixture_identity_unverified');
    witness=next.proof;
  }catch(e){failed=e instanceof Hold?e:new Hold(electron?'native_observer_unverified':'stock_launch_unverified');}
  try{
    if(electron){
      await bound(electron.close(),6000,'cleanup_unverified');
      if(wrapper&&wrapper.exitCode===null&&wrapper.signalCode===null){
        let onExit;
        try{
          await bound(new Promise(resolve=>{
            onExit=resolve;wrapper.once('exit',onExit);
            if(wrapper.exitCode!==null||wrapper.signalCode!==null)resolve();
          }),1600,'cleanup_unverified');
        }finally{wrapper.removeListener('exit',onExit);}
      }
    }
  }catch{failed=new Hold('cleanup_unverified');}
  try{if(native&&!await native.finish())throw new Hold('cleanup_unverified');}
  catch{failed=new Hold('cleanup_unverified');}
  try{if(fixture)await bound(fixture.close(),3000,'cleanup_unverified');}
  catch{failed=new Hold('cleanup_unverified');}
  try{
    if(profile&&failed?.message!=='cleanup_unverified')await fs.promises.rm(profile,{recursive:true,force:true,maxRetries:2,retryDelay:100});
  }catch{failed=new Hold('cleanup_unverified');}
  return failed?report(null,failed):report(witness);
}
async function main(argv){
  if(argv.length!==4||argv[0]!=='--stock'||argv[2]!=='--receipt'||!path.isAbsolute(argv[1])||!path.isAbsolute(argv[3]))return 2;
  let receipt;
  try{
    need(host(),'unsupported_host');
    const stock=fs.realpathSync(argv[1]),modules=fs.realpathSync(process.env.DEX_MEDIA_QA_STOCK_MODULES);
    const python=fs.realpathSync(process.env.DEX_MEDIA_QA_PYTHON);
    need(path.isAbsolute(python)&&/^python3?\.exe$/i.test(path.basename(python))&&fs.statSync(python).isFile()&&
      modules.toLowerCase()===path.join(stock,'code','build','node_modules').toLowerCase(),'unsupported_host');
    const {openFixture}=fixtures(),{_electron}=require(path.join(modules,'@playwright','test'));
    receipt=await exercise(stock,modules,python,_electron,openFixture);
  }catch(e){receipt=report(null,e);}
  fs.writeFileSync(argv[3],JSON.stringify(receipt)+'\n',{mode:0o600,flag:'wx'});
  return receipt.status==='OBSERVED'?0:2;
}
function selfTest(){
  const a={pid:123,id:9,hwnd:'90',w:60,h:50,offsetX:4,offsetY:6,viewW:56,viewH:44,stamp:123,
    frameToken:'test',points:[[8,8],[16,8],[8,16]]};
  assert(pointSet(a.points,a.w,a.h)&&sameDoc(a,{...a}));
  for(const patch of [{stamp:124},{frameToken:'new'},{offsetY:17},{points:[[8,8],[16,8],[8,17]]}])
    assert(!sameDoc(a,{...a,...patch}));
  assert(!pointSet([[5,5],[6,6],[7,7]],60,60));
  assert(!pointSet([[5,5],[65,15],[7,7]],60,60));
  const p={targetContext:'pm_v1',nativeDpi:96,observerPmV2:true,sameForeground:true,
    clientGeometry:true,mapMatches:true,inverseMatches:true,logicalRoundTrip:true,logicalIdentity:false,
    ownHit:true,stableGeometry:true};
  assert(admissible(p)&&report(p).witness.kind==='DIAGNOSTIC_ONLY');
  assert(report(p).witness.sameDocument&&!report(p).witness.logicalIdentity);
  assert.deepEqual(report(null,new Hold('fixture_identity_unverified')),
    {status:'HOLD',stage:'fixture_identity_unverified',witness:null});
  assert.deepEqual(marker(JSON.stringify({status:'observed',proof:p})),{status:'observed',proof:p});
  for(const proof of [{...p,processId:88},{...p,targetContext:'native'}, {...p,nativeDpi:0},
    {...p,nativeDpi:'96'}, {...p,sameForeground:false},{...p,logicalIdentity:undefined}]){
    assert.equal(marker(JSON.stringify({status:'observed',proof})),null);
  }
  assert.equal(marker('{"status":"ready","hwnd":"ignored"}'),null);
  assert.equal(marker('{"status":"observed"}'),null);
  console.log('Offline stock read-only DPI observer tests passed; no browser or native desktop execution.');
  return 0;
}
if(require.main===module){
  const argv=process.argv.slice(2);
  (argv.length===1&&argv[0]==='--self-test'?Promise.resolve().then(selfTest):main(argv))
    .then(code=>{process.exitCode=code;},()=>{process.exitCode=2;});
}

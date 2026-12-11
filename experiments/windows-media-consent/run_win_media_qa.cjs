'use strict';
// Isolated standard Windows runner, real Electron source app, fake devices only.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {performance}=require('node:perf_hooks');
const {setTimeout:sleep}=require('node:timers/promises');
const run=promisify(execFile);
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
const POWERSHELL="\n$ErrorActionPreference='Stop'\n$ProgressPreference='SilentlyContinue'\nAdd-Type -TypeDefinition @'\nusing System;\nusing System.Runtime.InteropServices;\npublic static class P {\n  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }\n  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L, T, R, B; }\n  [StructLayout(LayoutKind.Sequential)] public struct Mouse {\n    public int x,y; public uint data,flags,time; public UIntPtr extra;\n  }\n  [StructLayout(LayoutKind.Sequential)] public struct Input { public uint type; public Mouse mouse; }\n  [DllImport(\"user32.dll\")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr n);\n  [DllImport(\"user32.dll\")] public static extern uint GetDpiForWindow(IntPtr w);\n  [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();\n  [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr w,out uint p);\n  [DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(IntPtr w);\n  [DllImport(\"user32.dll\")] public static extern bool IsIconic(IntPtr w);\n  [DllImport(\"user32.dll\")] public static extern bool GetClientRect(IntPtr w,out Rect r);\n  [DllImport(\"user32.dll\")] public static extern bool ClientToScreen(IntPtr w,ref Point p);\n  [DllImport(\"user32.dll\")] public static extern IntPtr WindowFromPoint(Point p);\n  [DllImport(\"user32.dll\")] public static extern IntPtr GetAncestor(IntPtr w,uint flag);\n  [DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int x,int y);\n  [DllImport(\"user32.dll\")] static extern uint SendInput(uint n,Input[] v,int size);\n  [DllImport(\"dwmapi.dll\")] public static extern int DwmGetWindowAttribute(IntPtr w,uint key,out uint v,uint sz);\n  public static bool SendClick() {\n    var d=new Input[2]; d[0].mouse.flags=2; d[1].mouse.flags=4;\n    return IntPtr.Size==8 && Marshal.SizeOf(typeof(Input))==40 && SendInput(2,d,40)==2;\n  }\n}\n'@\n$w=[IntPtr]::new([long]$env:DEX_MEDIA_QA_HWND)\n$wanted=[uint32]$env:DEX_MEDIA_QA_PID\nfunction Owned {\n  [uint32]$owner=0\n  [uint32]$cloak=1\n  $tid=[P]::GetWindowThreadProcessId($w,[ref]$owner)\n  return ($tid -gt 0 -and $owner -eq $wanted -and [P]::GetForegroundWindow() -eq $w -and\n    [P]::IsWindowVisible($w) -and ![P]::IsIconic($w) -and [P]::GetDpiForWindow($w) -eq 96 -and\n    [P]::DwmGetWindowAttribute($w,14,[ref]$cloak,4) -eq 0 -and $cloak -eq 0)\n}\n$prior=[P]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))\nif ($prior -eq [IntPtr]::Zero) { exit 2 }\ntry {\n  $process=[Diagnostics.Process]::GetProcessById([int]$wanted)\n  try {\n    $null=$process.Handle\n    if ($process.HasExited -or ![StringComparer]::OrdinalIgnoreCase.Equals(\n       $process.MainModule.FileName,$env:DEX_MEDIA_QA_IMAGE) -or !(Owned)) { exit 2 }\n    if ($env:DEX_MEDIA_QA_ACTION -ne 'check') {\n      $r=[P+Rect]::new();$xy=[P+Point]::new()\n      $xy.X=[int]$env:DEX_MEDIA_QA_X;$xy.Y=[int]$env:DEX_MEDIA_QA_Y\n      if (![P]::GetClientRect($w,[ref]$r) -or $xy.X -lt 0 -or $xy.Y -lt 0 -or\n           $xy.X -ge $r.R -or $xy.Y -ge $r.B -or ![P]::ClientToScreen($w,[ref]$xy) -or\n           [P]::GetAncestor([P]::WindowFromPoint($xy),2) -ne $w -or\n           ![P]::SetCursorPos($xy.X,$xy.Y) -or !(Owned) -or\n           [P]::GetAncestor([P]::WindowFromPoint($xy),2) -ne $w -or ![P]::SendClick()) { exit 2 }\n    }\n    [Console]::WriteLine('owned')\n  } finally { $process.Dispose() }\n} finally { $null=[P]::SetThreadDpiAwarenessContext($prior) }\n";
const POINTER=Buffer.from(POWERSHELL,'utf16le').toString('base64');

class Hold extends Error {}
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
async function pointer(info,action,exe){
  need(action==='check'||action==='click','prompt_ownership_unverified');
  need(info && Number.isInteger(info.pid) && info.pid>4 && info.pid<=0x7fffffff &&
       typeof info.hwnd==='string' && /^[1-9][0-9]{0,19}$/.test(info.hwnd) &&
       BigInt(info.hwnd)<=0x7fffffffffffffffn && Number.isInteger(info.x) && Number.isInteger(info.y) &&
       info.x>=0 && info.x<=8192 && info.y>=0 && info.y<=8192,'prompt_ownership_unverified');
  const powershell=path.join(process.env.SystemRoot||'','System32','WindowsPowerShell','v1.0','powershell.exe');
  try{
    const ret=await run(powershell,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',POINTER],
      {timeout:6500,windowsHide:true,maxBuffer:4096,env:{...isolatedEnv(),
       DEX_MEDIA_QA_HWND:info.hwnd,DEX_MEDIA_QA_PID:String(info.pid),DEX_MEDIA_QA_ACTION:action,
       DEX_MEDIA_QA_X:String(info.x),DEX_MEDIA_QA_Y:String(info.y),DEX_MEDIA_QA_IMAGE:exe}});
    need(ret.stdout.trim()==='owned','prompt_ownership_unverified');
  }catch{ throw new Hold('prompt_ownership_unverified'); }
}

async function inspect(app,opts,phase,expected=null,action=null){
  return app.evaluate(async ({BrowserWindow,app,session},{opts,phase,expected,action})=>{
    const {fixture,dialog,exec,root,profile}=opts;
    const same=(a,b)=> String(a).toLowerCase().replace(/\//g,'\\')===String(b).toLowerCase().replace(/\//g,'\\');
    if(!same(process.execPath,exec)||!same(app.getAppPath(),root)||!same(app.getPath('userData'),profile) ||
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
    const rect=(phase==='fixture')?view.getBounds():{x:0,y:0};
    const wc=(phase==='fixture')?view.webContents:window.webContents;
    if(!sandboxed(wc)) return null;
    // Observation only. This never activates a control, changes focus, or grants a permission.
    const info=await wc.executeJavaScript('('+String((mode,act)=>{
      const good=(e)=>{
        if(!e||e.disabled||e.getClientRects().length!==1) return null;
        const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
        const hit=document.elementFromPoint(x,y);
        return r.width>0&&r.height>0&&hit&&(hit===e||e.contains(hit))?{x,y}:null;
      };
      if(mode==='fixture'){
        const b=document.getElementById('begin');
        return {point:document.readyState==='complete'&&window.isSecureContext&&b?.textContent==='Start synthetic test'?good(b):null};
      }
      const buttons=[...document.querySelectorAll('#actions button')];
      const names=buttons.map(b=>b.textContent);
      const e=act==='Close'?document.getElementById('close'):buttons.find(b=>b.textContent===act);
      return {point:good(e), names, head:document.getElementById('message')?.textContent,
              dialog:document.querySelector('main')?.getAttribute('role')==='dialog',
              defaultDeny:document.activeElement===buttons[0]};
    })+')('+JSON.stringify(phase)+','+JSON.stringify(action)+')',false);
    if(!info?.point||window.isDestroyed()||wc.isDestroyed()||
       BrowserWindow.getFocusedWindow()!==window||!window.isFocused()) return null;
    if(phase!=='fixture' && (wc.getURL()!==dialog || info.head!==expected || !info.dialog ||
         !info.defaultDeny || info.names?.join('\0')!=='Deny\0Allow')) return null;
    if(phase==='fixture'&&wc.getURL()!==fixture) return null;
    const raw=window.getNativeWindowHandle();
    if(!Buffer.isBuffer(raw)||raw.length!==8) return null;
    return {id:window.id,hwnd:raw.readBigUInt64LE().toString(),pid:process.pid,
            x:Math.round(rect.x+info.point.x),y:Math.round(rect.y+info.point.y)};
  },{opts,phase,expected,action});
}

function makeObserver(app,opts,bindings=pointer){
  const query=async(phase,heading,action)=>{
    try{ return await bounded(inspect(app,opts,phase,heading,action),3000,'prompt_ownership_unverified'); }
    catch{ return null; }
  };
  return {
    trigger:()=>query('fixture',null,null),
    modal:(heading,action)=>query('modal',heading,action),
    presence:()=>query('presence',null,null),
    native:(info,act)=>bindings(info,act,opts.exec),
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
  await obs.native(trigger,'click');
  await until(()=>fixture.events().includes('first-invoked'),5000,'synthetic_trigger_unverified');
  const first=await until(()=>obs.modal(heading(name),id.a),7500,'prompt_missing');
  await obs.native(first,'check');
  let secondWhileFirst=false, secondOwned=false;
  if(id.scenario==='overlap'){
    await until(()=>fixture.releaseSecond(),1600,'synthetic_trigger_unverified');
    await until(()=>fixture.events().includes('second-invoked'),5000,'synthetic_trigger_unverified');
    // Establish the actual stock drop before any first user choice, so the
    // first action's Allow/Deny cannot explain the stock-vs-candidate difference.
    if(id.role==='stock') await expectOutcome(fixture,'second','denied');
    const still=await obs.modal(heading(name),id.a);
    need(still&&still.id===first.id&&still.hwnd===first.hwnd&&!outcome(fixture.events(),'first'),
         'prompt_ownership_unverified');
    await obs.native(still,'check');
    secondWhileFirst=true;
    if(id.role==='candidate') need(!outcome(fixture.events(),'second'),'consent_outcome_unverified');
  }
  // Fresh snapshot from the exact still-open dialog; native click uses HWND foreground and owner again.
  const firstButton=await obs.modal(heading(name),id.a);
  need(firstButton&&firstButton.id===first.id&&firstButton.hwnd===first.hwnd,'prompt_ownership_unverified');
  await obs.native(firstButton,'click');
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
async function attempt(id,source,modules,executor,openFixture){
  const launchFailure=id.role+'_launch_unverified';
  let owned=null, fixture=null, profile=null, electron=null, completed=null, failure=null;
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
    const opts={fixture:fixture.url,dialog,exec:exe,root:cwd,profile};
    const observer=makeObserver(electron,opts,async(info,action,image)=>{
      need(owned===null||owned===info.pid,'prompt_ownership_unverified');
      owned=info.pid;
      await pointer(info,action,image);
    });
    completed=await drive(id,fixture,observer);
  }catch(e){ failure=e instanceof Hold?e:new Hold(electron?'consent_outcome_unverified':launchFailure); }
  try{
    if(electron) {
      await bounded(electron.close(),6000,'cleanup_unverified');
      if(owned!==null) await until(()=>gone(owned),3500,'cleanup_unverified');
      else if(!failure) throw new Hold('cleanup_unverified');
    }
  }catch{failure=new Hold('cleanup_unverified');}
  try{
    if(fixture) await bounded(fixture.close(),3000,'cleanup_unverified');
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
    const {_electron}=require(path.join(modules,'@playwright','test'));
    const {openFixture}=require('./fixture.cjs');
    for(const id of CASES) rows.push(await attempt(id,roots[id.role],modules,_electron,openFixture));
    result={status:'PASS',stage:'complete',cases:rows};
  }catch(e){
    result={status:'HOLD',stage:e instanceof Hold&&STAGES.has(e.message)?e.message:'unsupported_host',cases:rows};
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
    let phase='new',firstChecked=false,read=0;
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
            if(m.id===2)firstChecked=true;
            return;
          }
          clicks.push(m.id);
          if(m.id===1){phase='first';events.push('first-invoked');}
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
  console.log('9 mocked consent flows passed; no native app, input, or device for these checks');
  return 0;
}


module.exports={CASES,drive,argumentsFor};
if(require.main===module) {
  const args=process.argv.slice(2);
  const result=args.length===1&&args[0]==='--self-test'?selfTest():main(args);
  result.then(code=>{process.exitCode=code;},()=>{process.exitCode=2;});
}

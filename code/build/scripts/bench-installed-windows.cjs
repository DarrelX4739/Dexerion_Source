'use strict';
// Standalone, opt-in hosted benchmark: no browser runtime code depends on this.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const {spawn, execFileSync} = require('node:child_process');
const {randomBytes, createHash} = require('node:crypto');
const {fileURLToPath} = require('node:url');
const {setTimeout: sleep} = require('node:timers/promises');
const {performance} = require('node:perf_hooks');
const {browserArgs,debugPort,edgeExecutable,waitFor,isShellUrl} = require('./measure-native-browser.cjs');
const {endpoint} = require('./measure-long-idle.cjs');
const {Collector} = require('./owned-working-set-preflight.cjs');
const PRODUCT='4757c540f676fdfc016514f4cfbfd0dcc1bafefe';
const SCENES={
  'one-live-idle':{tabs:1,animated:false}, 'one-live-animated':{tabs:1,animated:true},
  'nine-live-reading':{tabs:9,animated:false}, 'nine-live-animated':{tabs:9,animated:true}
};
const TRIALS=4;
const HISTORICAL_TIMING=Object.freeze({before:26000,points:[28000,39000]});
const ORBIT_TIMING=Object.freeze({before:46000,points:[48000,59000]});
const TRANSIENT_SAMPLE=/owned\/native\/PerfProc counts disagree|owned PID generation or ancestry changed|ownership or acquisition wall-time bracket invalid|stale, future, or different-clock PerfProc timestamp/;

const FILENAME={dexerion:'dexerion.exe',chrome:'chrome.exe',firefox:'firefox.exe',edge:'msedge.exe'};
const msg = e=>[e.name,String(e.message).split('\n')[0].slice(0,240)].join(': ');
const sha = file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const median = a=>{assert(a.length>0&&a.every(Number.isFinite));const b=[...a].sort((x,y)=>x-y);return (b[(b.length-1)>>1]+b[b.length>>1])/2;};
const order=(kind,round,scene)=>((round+Object.keys(SCENES).indexOf(scene))%2?[kind,'dexerion']:['dexerion',kind]);
const title = i=>'Dex fixture '+i;
function pageBody(i,animate) {
 return `<!doctype html><html><meta charset="utf-8"><title>${title(i)}</title>
 <style>*{box-sizing:border-box}body{margin:8px;background:white;color:black;font:14px sans-serif}main{width:480px;height:280px;overflow:hidden}canvas{width:320px;height:120px}</style>
 <main><h1>Local reading ${i}</h1><p>Deterministic browser memory fixture, no remote resources.</p><canvas width=320 height=120></canvas><label>Private synthetic draft <input id="draft" value=""></label></main>
 <script>
 const c=document.querySelector('canvas').getContext('2d');let count=0;
 function paint(n){c.fillStyle='#eef';c.fillRect(0,0,320,120);c.fillStyle='#135';c.fillRect(n%270,30,49,49);}
 paint(0);const active=${Boolean(animate&&i===0)};if(active){const step=()=>{if(!document.hidden){++count;paint(count);} requestAnimationFrame(step)};requestAnimationFrame(step);}
 document.querySelector('#draft').value='synthetic-'+${i};
 window.dxProbe=()=>({slot:${i},visible:!document.hidden,frames:count,now:performance.now(),origin:performance.timeOrigin,
 width:innerWidth,height:innerHeight,scale:devicePixelRatio,compiled:!!c&&document.querySelector('main').getBoundingClientRect().width===480,
 draft:document.querySelector('#draft').value==='synthetic-'+${i},area:'480x280',animation:active});
 </script></html>`;
}
async function serve(scene) {
 const {tabs,animated}=SCENES[scene]; const nonce=randomBytes(10).toString('hex'); const loads=Array(tabs).fill(0);
 const hosts=loads.map((_,i)=>'dex-fixture-'+i+'.localhost'); // distinct local fixture hosts; no host resolver overrides
 const routes=loads.map((_,i)=>'/'+nonce+'/t'+i);let port;
 const server=http.createServer((req,res)=>{
   const i=routes.indexOf(req.url);
   if(i<0||req.method!=='GET'||req.headers.host!==hosts[i]+':'+port){res.writeHead(404).end();return;}
   loads[i]++;res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}).end(pageBody(i,animated));
 });
 const ready=once(server,'listening');server.listen(0,'127.0.0.1');await ready;port=server.address().port;
 return {urls:routes.map((r,i)=>'http://'+hosts[i]+':'+port+r),loads,close:()=>closeServers([server])};
}
async function closeServers(servers){await Promise.all(servers.map(s=>{s.closeAllConnections();return !s.listening?null:new Promise(r=>s.close(r));}));}
async function freePort(){const s=http.createServer();const ready=once(s,'listening');s.listen(0,'127.0.0.1');await ready;const p=s.address().port;await closeServers([s]);return p;}
const frontExpression = 'new Promise(resolve=>{const t=performance.now();requestAnimationFrame(()=>requestAnimationFrame(()=>resolve({...window.dxProbe(),frameProofMs:performance.now()-t})))})';
function installed(kind){
 if(kind==='edge')return edgeExecutable();
 const tail=kind==='chrome'?['Google','Chrome','Application','chrome.exe']:['Mozilla Firefox','firefox.exe'];
 assert(kind==='chrome'||kind==='firefox');
 const file=[process.env.ProgramFiles,process.env['ProgramFiles(x86)']].filter(Boolean).map(p=>path.join(p,...tail)).find(f=>fs.existsSync(f));
 assert(file,'requested installed stable browser missing: '+kind);return file;
}
// The Firefox driver is intentionally outside the owned browser tree, controls only its own
// synthetic profile, and is left idle throughout both counter acquisitions for each arm.
async function openFirefox(exe,profile,track) {
 const dir=process.env.GECKOWEBDRIVER;assert(dir&&path.isAbsolute(dir),'hosted geckodriver location is missing');
 const binary=path.join(dir,'geckodriver.exe');assert(fs.existsSync(binary),'installed GeckoDriver missing');
 const port=await freePort();const driver=spawn(binary,['--host','127.0.0.1','--port',String(port)],{windowsHide:true,stdio:'ignore'});
 driver.once('error',()=>{});track.driver=driver;
 const base='http://127.0.0.1:'+port;
 async function req(method,route,body){
   const r=await fetch(base+route,{method,headers:body?{'content-type':'application/json'}:{},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(35000)});
   const {value}=await r.json();if(!r.ok||value?.error)throw Error('WebDriver '+method+' '+route.split('/').at(-1)+': '+String(value?.error||r.status));return value;
 }
 await waitFor(async()=>{if(driver.exitCode!==null)throw Error('installed driver exited');try{return (await req('GET','/status')).ready===true;}catch{return false;}},'owned loopback driver',12000);
 // No downloaded browser, headless mode, disabled security checks, fake GPU, or insecure certs.
 const session=await req('POST','/session',{capabilities:{alwaysMatch:{browserName:'firefox',acceptInsecureCerts:false,
   'moz:firefoxOptions':{binary:exe,args:['-no-remote','-profile',profile]}}}});
 const caps=session.capabilities;assert(/^[a-fA-F0-9-]+$/.test(session.sessionId));
 const scope='/session/'+session.sessionId;track.firefoxClose=()=>req('DELETE',scope);
 assert.equal(caps.browserName,'firefox');assert.equal(caps.acceptInsecureCerts,false);assert.equal(caps['moz:headless'],false);
 assert.equal(path.normalize(caps['moz:profile']).toLowerCase(),path.normalize(profile).toLowerCase());
 assert(Number.isSafeInteger(caps['moz:processID'])&&caps['moz:processID']>1);
 track.root=caps['moz:processID'];
 const cmd=(m,route,body)=>req(m,scope+route,body);
 const act=handle=>cmd('POST','/window',{handle});
 const read=expression=>cmd('POST','/execute/sync',{script:'return ('+expression+')',args:[]});
 let handles=[];
 return {
  version:caps.browserVersion,driverVersion:caps['moz:geckodriverVersion'],root:track.root,
  async setup(urls){
    handles=await cmd('GET','/window/handles');assert.equal(handles.length,1,'unexpected starting tabs or welcome window');
    for(const [i,url] of urls.entries()){
      if(i){const w=await cmd('POST','/window/new',{type:'tab'});assert.equal(w.type,'tab');handles.push(w.handle);await act(w.handle);}
      await cmd('POST','/url',{url});assert.equal(await cmd('GET','/url'),url);
      // Store document identity while tabs are first set up. Do not activate
      // all backgrounds immediately before the actual measurement.
      const d=await read('window.dxProbe()');assert(d.slot===i&&d.draft&&d.compiled);
    }
    await act(handles[0]);assert.equal((await cmd('GET','/window/handles')).length,urls.length);
  },
  async front(){return read(frontExpression);},
  async verifyAfter(urls){
    const live=await cmd('GET','/window/handles');assert.equal(live.length,urls.length);
    assert(handles.every(h=>live.includes(h)));
    for(const [i,url] of urls.entries()){await act(handles[i]);assert.equal(await cmd('GET','/url'),url);const d=await read('window.dxProbe()');assert(d.slot===i&&d.draft&&d.compiled);}
  }
 };
}
async function fixtureReady(read,slot,timeout=12000){
 return waitFor(async()=>{
  const b=await read('typeof window.dxProbe === "function" ? window.dxProbe() : null');
  if(b===null)return null;
  assert(b.slot===slot&&b.draft&&b.compiled,'unexpected local fixture state');
  return b;
 },'finished exact local fixture '+slot,timeout);
}
async function openChromium(kind,exe,profile,track){
 const dex=kind==='dexerion';const child=spawn(exe,browserArgs(dex?'dexerion':'edge',profile,{packaged:dex}),{cwd:path.dirname(exe),stdio:'ignore'});
 child.once('error',()=>{});track.child=child;track.root=child.pid;
 await waitFor(()=>{if(child.exitCode!==null)throw Error('browser exited before setup');return debugPort(profile);},'native debugger',28000);
 const c=await endpoint(profile);track.c=c;
 const version=(await c.send('Browser.getVersion')).product;
 const targets=()=>c.send('Target.getTargets').then(r=>r.targetInfos.filter(t=>t.type==='page'&&!t.subtype));
 const invoke=(id,...args)=>c.eval(id,'window.dexerion.invoke(...'+JSON.stringify(args)+').then(r=>r===undefined?null:r)');
 let shell=null,front=null;let ids=[];
 return {
  version,root:child.pid,
  async setup(urls){
   if(dex){
    shell=(await waitFor(async()=>(await targets()).find(t=>isShellUrl(t.url)),'actual packed shell')).targetId;
    const shellTarget=(await targets()).find(t=>t.targetId===shell);
    assert.equal(path.relative(path.join(path.dirname(exe),'resources','app.asar','src','renderer','shell.html'),fileURLToPath(shellTarget.url)),'');
    const first=await waitFor(async()=>{const s=await invoke(shell,'dex:get-state');return s?.tabs?.length===1&&s.active;},'one initial tab');
    ids.push(first);await invoke(shell,'dex:navigate',first,urls[0]);
    for(const url of urls.slice(1))ids.push(await invoke(shell,'dex:new-tab',url,true));
    assert.equal(new Set(ids).size,urls.length);
   }else{
    front=(await waitFor(async()=>(await targets()).find(t=>t.url==='about:blank'),'actual blank tab')).targetId;
    await c.send('Target.activateTarget',{targetId:front});
    const n=await c.page(front,call=>call('Page.navigate',{url:urls[0]}));assert(!n.errorText);
    for(const url of urls.slice(1)){
      const t=await c.send('Target.createTarget',{url,background:true,forTab:true});
      assert.equal((await c.send('Target.getTargetInfo',{targetId:t.targetId})).targetInfo.type,'tab');
    }
    await c.send('Target.activateTarget',{targetId:front});
   }
   const pages=await waitFor(async()=>{const p=await targets();return p.length===urls.length+(dex?1:0)&&urls.every(u=>p.filter(t=>t.url===u).length===1)?p:null;},'actual unique configured tabs',18000);
   front=pages.find(t=>t.url===urls[0]).targetId;
   if(!dex){
    const w=await Promise.all(pages.map(t=>c.send('Browser.getWindowForTarget',{targetId:t.targetId})));
    assert(w.every(x=>x.windowId===w[0].windowId&&x.bounds.windowState!=='minimized'),'tabs not in one visible window');
   }
   for(const [i,url] of urls.entries()){
    const t=pages.find(p=>p.url===url);
    await fixtureReady(expr=>c.eval(t.targetId,expr),i);
   }
  },
  front:()=>c.eval(front,frontExpression),
  async verifyAfter(urls){
   const pages=await targets();assert.equal(pages.length,urls.length+(dex?1:0));
   if(dex){const s=await invoke(shell,'dex:get-state');assert(s.active===ids[0]&&s.tabs.length===urls.length&&s.tabs.every(t=>ids.includes(t.id)&&!t.sleeping&&!t.loading));}
   for(const [i,url] of urls.entries()){const t=pages.find(x=>x.url===url);assert(t);const d=await c.eval(t.targetId,'window.dxProbe()');assert(d.slot===i&&d.draft&&d.compiled);}
  }
 };
}
function cpuSpan(a,b) {
 const no=missing=>({oneCorePercent:null,missing});
 if(a.rootBirth!==b.rootBirth||a.clockFrequency!==b.clockFrequency||a.scopeOfGenerations.size!==b.scopeOfGenerations.size)return no('owned process tree changed');
 const dt=Number(b.minProviderQpc-a.minProviderQpc)/Number(a.clockFrequency);
 if(!(dt>=9&&dt<=14))return no('invalid native time interval');
 let total=0n;
 for(const [pid,x] of a.scopeOfGenerations){
  const y=b.scopeOfGenerations.get(pid);
  if(!y||y.birth!==x.birth||y.parent!==x.parent)return no('owned process generation changed');
  if(typeof y.cpu100ns!=='bigint'||typeof x.cpu100ns!=='bigint'||y.cpu100ns<x.cpu100ns)return no('invalid 100 ns process CPU count');
  total+=y.cpu100ns-x.cpu100ns;
 }
 if(!total)return no('zero is ambiguous for light workloads');
 return {oneCorePercent:Number(total)/1e7/dt*100,dtSeconds:dt};
}
function frontProof(pre,post,scene,spanMs) {
 const {animated}=SCENES[scene];assert(pre&&post&&pre.slot===0&&post.slot===0&&pre.origin===post.origin&&pre.origin>0&&
 [pre,post].every(d=>d.visible&&d.draft&&d.compiled&&d.frameProofMs>0&&d.frameProofMs<1500&&d.area==='480x280'&&d.width>=496&&d.height>=296&&d.scale>=0.75&&d.scale<=3&&d.animation===animated),
 'foreground document, fixed content, DPR or visibility mismatch');
 assert(pre.width===post.width&&pre.height===post.height&&pre.scale===post.scale,'viewport changed during sample');
 const dur=post.now-pre.now;assert(dur>=9000&&dur<=17000&&Math.abs(dur-spanMs)<1400,'fixture clock did not track sampling period');
 const frames=post.frames-pre.frames,fps=frames*1000/dur;
 assert(animated?fps>=15&&fps<=200:frames===0,'visible animation progression did not match workload');
 return {fps:animated?fps:null,viewport:[post.width,post.height,post.scale],fixedFixtureCssArea:post.area};
}
function qualifyPair(a,b,scene) {
 assert(a?.kind==='dexerion'&&b&&b.kind!=='dexerion'&&a.valid&&b.valid,'missing qualifying arms');
 assert(a.front.viewport[2]===b.front.viewport[2],'unequal render scale');
 if(SCENES[scene].animated){const hi=Math.max(a.front.fps,b.front.fps),lo=Math.min(a.front.fps,b.front.fps);assert(lo/hi>=.85,'different delivered animation throughput');}
 assert(a.samples.length===2&&b.samples.length===2);
 for(let i=0;i<2;i++)assert(Math.abs(a.samples[i].relativeMs-b.samples[i].relativeMs)<=3500,'checkpoint mismatch between paired arms');
 const dm=median(a.samples.map(s=>s.privateMiB)),cm=median(b.samples.map(s=>s.privateMiB));assert(dm>0&&cm>0);
 const dCPU=a.cpu.oneCorePercent,cCPU=b.cpu.oneCorePercent;
 return {dexerionMiB:dm,comparatorMiB:cm,privateRamChangePct:(dm/cm-1)*100,cpuChangePct:dCPU>0&&cCPU>0?(dCPU/cCPU-1)*100:null};
}
async function awaitNativeTime(target){while(performance.now()<target)await sleep(Math.max(1,Math.ceil(target-performance.now())));}
async function collectAt(sample,{target,willFit,waitBetween,rejected,attempts=3}) {
 for(let i=0;i<attempts;i++){
  try { return await sample(); }
  catch(error) {
   if(!TRANSIENT_SAMPLE.test(error.message))throw error;
   rejected.push({target,attempt:i+1,reason:msg(error)});
   if(i===attempts-1||!willFit())throw error;
   await waitBetween();
  }
 }
}
async function observedExit(child,milliseconds){
 if(child.exitCode!==null||child.signalCode!==null)return;
 await new Promise(resolve=>{
  const finish=()=>{clearTimeout(timer);child.removeListener('exit',finish);resolve();};
  const timer=setTimeout(finish,milliseconds);
  child.once('exit',finish);
  if(child.exitCode!==null||child.signalCode!==null)finish();
 });
}
async function cleanup(track,profile,allPids) {
 if(track.firefoxClose){try{await track.firefoxClose();}catch{}}
 if(track.c){try{await track.c.send('Browser.close');}catch{}try{await track.c.close();}catch{}}
 const live=c=>c&&c.exitCode===null&&c.signalCode===null;
 for(const c of [track.child,track.driver].filter(Boolean)){
   if(live(c))await observedExit(c,c===track.driver?400:12000);
   if(live(c)){c.kill();await observedExit(c,8000);}
   assert(!live(c),'owned launcher still running after cleanup');
 }
 // Only aggregate profile/process-generation count leaves PowerShell. Never kill by name/PID list.
 const checks=Array.from(allPids,([pid,birth])=>[pid,String(birth)]);
 assert(checks.every(([p,b])=>Number.isSafeInteger(p)&&p>0&&/^[0-9]{1,20}$/.test(b)));
 assert(path.isAbsolute(profile)&&/^[a-z0-9_-]+$/i.test(path.basename(profile)));
 const command=`$p = [Environment]::GetEnvironmentVariable('BENCH_SYNTHETIC_PROFILE'); $ids = @{}; foreach ($k in @(ConvertFrom-Json -InputObject $env:BENCH_GENERATIONS)) {$ids[[uint32]$k.pid]=[int64]$k.birth}; $orphans=@(Get-CimInstance Win32_Process | Where-Object { ($_.CommandLine -and $_.CommandLine.IndexOf($p,[StringComparison]::OrdinalIgnoreCase) -ge 0) -or ($ids.ContainsKey([uint32]$_.ProcessId) -and $_.CreationDate -and [Math]::Abs(([DateTime]$_.CreationDate).ToFileTimeUtc()-$ids[[uint32]$_.ProcessId]) -le 20000) }); Write-Output $orphans.Count`;
 const vars={...process.env,BENCH_SYNTHETIC_PROFILE:profile,BENCH_GENERATIONS:JSON.stringify(checks.map(([pid,birth])=>({pid,birth})))};
 await waitFor(()=>Number(execFileSync('powershell.exe',['-NoProfile','-NoLogo','-Command',command],{env:vars,encoding:'utf8',windowsHide:true,timeout:7000}).trim())===0,'disposable profile and measured descendants fully exited',12000);
 fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250});
}
function privateByRole(sample) {
 const roleNames=['browser','renderer','gpu-process','utility','crashpad-handler','other'];
 const rows=Object.fromEntries(roleNames.map(k=>[k,{bytes:0,count:0}]));
 for(const value of sample.scopeOfGenerations.values()){
  assert(Object.hasOwn(rows,value.role),'unclassified process in role diagnostic');
  rows[value.role].bytes+=value.bytes;rows[value.role].count++;
 }
 assert.equal(rows.browser.count,1,'exactly one browser root required');
 assert.equal(Object.values(rows).reduce((total,r)=>total+r.bytes,0),sample.privateResidentBytes,'role totals must reconcile');
 return rows;
}
const selectedScenes=mode=>mode?['one-live-animated','nine-live-animated']:Object.keys(SCENES);
async function arm(kind,exe,scene,timing,roles=false){
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),'dex-native-'+kind+'-')),track={},generations=new Map();
 let site,reader;
 const r={kind,scene,valid:false};
 try{
  site=await serve(scene);
  const browser=kind==='firefox'?await openFirefox(exe,profile,track):await openChromium(kind,exe,profile,track);
  r.version=browser.version;r.driverVersion=browser.driverVersion;
  await browser.setup(site.urls);
  await waitFor(()=>site.loads.every(x=>x===1),'every matching fixture loaded exactly once',12000);
  const stamp=performance.now(),wall=Date.now();
  reader=await Collector.launch(kind,{processId:browser.root,profileDir:profile},{cpu:true,roles});
  function record(sample){for(const [pid,row] of sample.scopeOfGenerations)generations.set(pid,row.birth);}
  const rejected=r.rejectedAcquisitions=[];
  record(await collectAt(()=>reader.sample(browser.root),{target:'warmup',willFit:()=>performance.now()-stamp<timing.before-4000,
   waitBetween:()=>sleep(125),rejected})); // start/query provider BEFORE timing
  const points=[];
  await awaitNativeTime(stamp+timing.before);
  const preT=performance.now(),pre=await browser.front();
  for(const target of timing.points){
   await awaitNativeTime(stamp+target);
   const sample=await collectAt(()=>reader.sample(browser.root),{target,willFit:()=>performance.now()-stamp<target+1400,
    waitBetween:()=>sleep(125),rejected});
   const relativeMs=(sample.providerMinUtcMs+sample.providerMaxUtcMs)*.5-wall;
   record(sample);assert(Math.abs(relativeMs-target)<=2500,'provider missed prespecified checkpoint');
   points.push({sample,relativeMs});
  }
  const post=await browser.front(),postT=performance.now();
  await browser.verifyAfter(site.urls);
  assert(site.loads.every(x=>x===1),'one or more pages reloaded; no live-tab comparison');
  assert(points[0].sample.rootBirth===points[1].sample.rootBirth,'native root generation changed');
  r.front=frontProof(pre,post,scene,postT-preT);
  r.cpu=cpuSpan(points[0].sample,points[1].sample);
  r.samples=points.map(({sample:s,relativeMs})=>({privateMiB:s.privateResidentBytes/1048576,relativeMs,processCount:s.scopeOfGenerations.size,...(roles?{roles:privateByRole(s)}:{})}));
  r.valid=true;
 }catch(e){r.missing=msg(e);}
 finally{
  if(reader)await reader.close().catch(e=>{r.valid=false;r.cleanupMissing=msg(e);});
  try{await cleanup(track,profile,generations);}catch(e){r.valid=false;r.cleanupMissing=msg(e);}
  if(site)await site.close();
 }
 return r;
}
function summarize(rows,scenes=Object.keys(SCENES)) {
 const out={};
 for(const scene of scenes){
  const run=rows.filter(r=>r.scene===scene),pairs=run.filter(r=>r.pair).map(r=>r.pair);
  const stats=(a)=>a.length?{median:median(a),range:[Math.min(...a),Math.max(...a)],n:a.length}:null;
  // Preserve raw successes/errors but withhold published medians if a pair is missing (selection bias).
  out[scene]={planned:TRIALS,qualified:pairs.length,privateRamChangePct:pairs.length===TRIALS?stats(pairs.map(p=>p.privateRamChangePct)):null,
   cpuChangePct:pairs.length===TRIALS&&pairs.every(p=>Number.isFinite(p.cpuChangePct))?stats(pairs.map(p=>p.cpuChangePct)):null};
 }
 return out;
}
function benchmarkSource(platform,env,kind,fixed,extraArgs) {
 assert(platform==='win32'&&env.GITHUB_ACTIONS==='true'&&!extraArgs,'expected hosted Windows execution');
 if(env.GITHUB_REF==='refs/heads/dev-V'){
  assert(fixed===PRODUCT&&['chrome','firefox','edge'].includes(kind),'expected the historical exact-product lane');
 }else{
  assert(env.GITHUB_REF==='refs/heads/review/dec07-native-qa'&&env.ORBIT_BENCHMARK==='1','expected the opt-in performance review lane');
  assert(['chrome','edge'].includes(kind)&&/^[a-f0-9]{40}$/.test(fixed)&&fixed===env.GITHUB_SHA,'expected the exact reviewed candidate');
 }
 return fixed;
}
async function main() {
 const [kind,dex,out,fixed,...more]=process.argv.slice(2);
 const source=benchmarkSource(process.platform,process.env,kind,fixed,more.length);
 assert(path.isAbsolute(dex)&&path.isAbsolute(out)&&path.basename(dex).toLowerCase()===FILENAME.dexerion);
 assert(!Object.keys(process.env).some(k=>k.startsWith('DEX_')),'app runtime environment must be unmodified');
 const timing=process.env.GITHUB_REF==='refs/heads/review/dec07-native-qa'?ORBIT_TIMING:HISTORICAL_TIMING;
 const roles=process.env.ORBIT_PROFILE_PROCESS_ROLES==='1';
 assert(!roles||process.env.GITHUB_REF==='refs/heads/review/dec07-native-qa','diagnostic only on review');
 const measured=selectedScenes(roles);

 const comparator=installed(kind),report={schema:2,timing,mode:roles?'owned-roles':'full',sourceSha:source,harnessSha:process.env.GITHUB_SHA,kind,host:os.release(),runnerImage:process.env.ImageVersion,
  packagedExeSha256:sha(dex),asarSha256:sha(path.join(path.dirname(dex),'resources','app.asar')),comparatorExeSha256:sha(comparator),
  protocol:'Fresh synthetic profiles. Four alternating pairs per workload per comparator on its own same Windows VM. Equivalent visible fixed 480x280 CSS fixture; full window viewports reported (not forced equal). Early live tabs, no sustained idle/discard or wake-performance claim. Chrome/Edge/Dex controlled through loopback CDP, installed release Firefox through loopback GeckoDriver and its recommended automation preferences; observer idle during OS samples. Private working-set MiB over exact browser-owned tree; optional cumulative CPU counter expressed as percent of one core, no value for zero or churn. No GPU or physical-power comparison. Synthetic workloads on VMs, not ordinary-use or marketing estimates.',
  scenes:SCENES,rows:[]};
 const save=()=>{report.summary=summarize(report.rows,measured);fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n');};
 let stop=false;
 try{
  for(let round=0;round<TRIALS&&!stop;round++)for(const scene of measured){
   const sequence=order(kind,round,scene),row={scene,round:round+1,order:sequence,arms:{}};report.rows.push(row);
   for(const b of sequence){
    row.arms[b]=await arm(b,b==='dexerion'?dex:comparator,scene,timing,roles);const got=row.arms[b];
    console.log(scene,round+1,b,got.valid?'valid':got.missing,got.cleanupMissing||'');save();
    if(got.cleanupMissing){stop=true;break;}
    // A transient system-counter rejection is not proof the next scene
    // cannot run. Stop for repeated fixture/launcher failures, not rejection
    // of a noisy provider inside an otherwise live verified workload.
    if(!got.valid&&/not ready|exited before setup|native debugger/.test(got.missing)&&
      report.rows.filter(x=>x.arms[b]?.missing===got.missing).length>=2){stop=true;break;}
   }
   try{row.pair=qualifyPair(row.arms.dexerion,row.arms[kind],scene);}catch(e){row.missing=msg(e);}
   save();if(stop)break;
  }
 }finally{save();}
 report.complete=Object.values(report.summary).every(s=>s.qualified===TRIALS);
 save();if(!report.complete)process.exitCode=1;
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
module.exports={SCENES,TRIALS,PRODUCT,benchmarkSource,fixtureReady,collectAt,order,cpuSpan,frontProof,qualifyPair,summarize,serve,median,privateByRole,selectedScenes};

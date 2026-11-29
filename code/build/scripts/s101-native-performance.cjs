'use strict';

// Release-candidate observation, never a published performance claim.
// One pinned Electron binary, two exact source trees, untouched disposable
// profiles and a local workload. Report raw pairs as well as medians.
const { _electron } = require('@playwright/test');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {performance} = require('node:perf_hooks');

const baselineSha = '2f28f88dd7c63db868aae31d6512b13b4ec26f45';
const candidate = path.resolve(__dirname, '../../..');
const modules = path.resolve(__dirname, '../node_modules');
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
const git = (root,...args) => execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();

function exactSource(root, expected) {
  const sha=git(root,'rev-parse','HEAD');
  if (expected && sha!==expected) throw Error('Expected source '+expected+', got '+sha);
  if (git(root,'status','--porcelain','--untracked-files=no','--','code')) {
    throw Error('Tracked source changes make this measurement incomparable: '+root);
  }
  return sha;
}
function median(values) {
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  if (!sorted.length) return null;
  const mid=sorted.length>>1;
  return sorted.length%2 ? sorted[mid] : (sorted[mid-1]+sorted[mid])/2;
}
function compareMetrics(first,last,elapsedMs) {
  const starts=new Map(first.map(p=>[p.pid+':'+p.creationTime,p]));
  let cpu=0, matched=0;
  for(const p of last){
    const old=starts.get(p.pid+':'+p.creationTime);
    const elapsed=p.cpu.cumulativeCPUUsage-old?.cpu.cumulativeCPUUsage;
    if (Number.isFinite(elapsed) && elapsed>=0) { cpu+=elapsed; matched++; }
  }
  const working=last.map(p=>p.memory?.workingSetSize);
  const sameProcesses=last.length>0 && last.length===first.length && matched===last.length;
  const cpuSeconds=sameProcesses?cpu:null;
  return {cpuSeconds, elapsedMs, stableProcessSet:sameProcesses,
    workingSetKiB:working.length&&working.every(Number.isFinite)?working.reduce((x,y)=>x+y,0):null,
    processCount:last.length};
}
async function observe(label,root,base,tabCount) {
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'dex-s101-metrics-'));
  const since=performance.now();
  let app;
  try{
    app=await _electron.launch({
      executablePath:require('electron'),
      cwd:path.join(root,'code','build'),
      chromiumSandbox:true,
      args:['.','--user-data-dir='+profile,'--gpu=off','--disable-background-networking'],
      env:{...process.env, DEX_AI_TEST:'1', NODE_PATH:modules},
      timeout:55000,
    });
    const win=await app.firstWindow({timeout:55000});
    await win.waitForURL(u=>u.protocol==='file:'&&u.pathname.endsWith('/shell.html'));
    await win.locator('.tab.active').waitFor({timeout:12000});
    const shellReadyMs=performance.now()-since;
    const call=(channel,...args)=>win.evaluate(({channel,args})=>
      window.dexerion.invoke(channel,...args),{channel,args});
    const ids=[];
    for(let i=0;i<tabCount;i++){
      const url=base+'/page/'+i;
      ids.push(await call('dex:new-tab',url,false));
      await win.waitForFunction(async({id,url})=>{
        const tab=(await window.dexerion.invoke('dex:get-state')).tabs.find(t=>t.id===id);
        return tab?.url===url && tab.loading===false && tab.title==='Workload '+url.split('/').at(-1);
      },{id:ids[i],url},{timeout:12000});
    }
    await sleep(1500);
    const metrics=()=>app.evaluate(({app})=>app.getAppMetrics());
    const first=await metrics(), start=performance.now();
    await sleep(3500);
    const last=await metrics(), elapsed=performance.now()-start;
    const idle=compareMetrics(first,last,elapsed);
    const switchTimes=[];
    for(let i=0;i<24;i++){
      const index=(i+1)%ids.length;
      const requested=ids[index];
      const begin=performance.now();
      await call('dex:activate-tab',requested);
      await win.waitForFunction(title=>document.querySelector('.tab.active .t')?.textContent===title,
        'Workload '+index,{timeout:4000});
      switchTimes.push(performance.now()-begin);
    }
    return {label,shellReadyMs,idle,switchMedianMs:median(switchTimes),switchTimesMs:switchTimes};
  }finally{
    try { await app?.close(); } finally {
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    }
  }
}
async function main(){
  if(process.argv.length!==4) throw Error('Usage: node scripts/s101-native-performance.cjs <baseline checkout> <report.json>');
  const root=path.resolve(process.argv[2]), output=path.resolve(process.argv[3]);
  const head=exactSource(candidate);
  exactSource(root,baselineSha);
  const locks=await Promise.all([root,candidate].map(dir=>fs.readFile(path.join(dir,'code','build','package-lock.json'))));
  if(!locks[0].equals(locks[1]))throw Error('Baseline and candidate use different dependency locks');
  const tabCount=8;
  const server=http.createServer((req,res)=>{
    const match=/^\/page\/([0-7])$/.exec(req.url);
    if(!match){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    res.end('<!doctype html><title>Workload '+match[1]+'</title><main><h1>Dexerion fixture</h1>'
      +'<p>Deterministic static page used for an isolated native performance check.</p>'.repeat(200)+'</main>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const results=[];
  try{
    for(const label of ['baseline','candidate','candidate','baseline','baseline','candidate']){
      const sample=await observe(label,label==='baseline'?root:candidate,base,tabCount);
      results.push(sample);
      console.log(label+': '+JSON.stringify({...sample,switchTimesMs:undefined}));
    }
  }finally{
    await new Promise(resolve=>server.close(resolve));
  }
  const summary=Object.fromEntries(['baseline','candidate'].map(label=>{
    const subset=results.filter(x=>x.label===label);
    return [label,{
      shellReadyMs:median(subset.map(x=>x.shellReadyMs)),
      stableIdleSamples:subset.filter(x=>x.idle.stableProcessSet).length,
      cpuSecondsPerIdleSecond:median(subset.map(x=>x.idle.cpuSeconds===null?null:x.idle.cpuSeconds/x.idle.elapsedMs*1000)),
      idleWorkingSetKiB:median(subset.map(x=>x.idle.workingSetKiB)),
      switchMedianMs:median(subset.map(x=>x.switchMedianMs)),
    }];
  }));
  const payload={baseline:baselineSha,candidate:head,platform:process.platform,arch:process.arch,tabCount,
    comparability:'Same locked Electron and 8 static loopback tabs, alternating order, software compositing; process working-set sums can double-count shared pages. Shell-ready and switch numbers include automation overhead. No GPU, energy, network or cross-hardware claims.',
    summary,results};
  await fs.mkdir(path.dirname(output),{recursive:true});
  await fs.writeFile(output,JSON.stringify(payload,null,2)+'\n');
}
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1;});
module.exports={median,compareMetrics};

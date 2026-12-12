'use strict';
// One source-Electron user-path control; no Playwright or debugger.
const fs=require('node:fs');
const http=require('node:http');
const os=require('node:os');
const path=require('node:path');
const readline=require('node:readline');
const {spawn,execFile}=require('node:child_process');
const {performance}=require('node:perf_hooks');

const html='<!doctype html><title>Reading field notes</title><script>window.fixtureScriptRan=true</script>'+
  '<main><article><h1>Reading field notes</h1>'+
  '<p>The paper sample contains clear reading text, with a footpath between distant hills and a row of Victorian snow gums.</p>'+
  '<p>From the second footpath, several ridges and a lake are visible. This paragraph gives us enough readable content for the extractor.</p>'+
  '<p>Escaped text stays text: &lt;img onerror=alert(1)&gt; and all formatting from the source must stay unprivileged.</p>'+
  '</article></main>';

const positive=['source-title-visible','source-excerpt-visible','menu-open-invoked','reader-invoked',
  'reader-content-visible','reader-theme-enabled'];
const known=new Set([...positive,'reader-default-theme-observed','complete','uia-setup-unavailable','ownership-unavailable',
  'article-not-observed','menu-action-unavailable','reader-action-unavailable','reader-content-not-observed','reader-appearance-not-observed']);
function reviewPhases(output) {
  const rows=String(output??'').split(/\r?\n/).flatMap(line=>{
    try {
      const phase=JSON.parse(line)?.phase;
      return known.has(phase)?[phase]:[];
    } catch { return []; }
  });
  // An optional corroborating theme value may be absent from UIA. Required
  // phases remain exactly ordered and one genuine activation is expected.
  const plain=JSON.stringify([...positive,'complete']);
  const withTheme=JSON.stringify([...positive,'reader-default-theme-observed','complete']);
  const actual=JSON.stringify(rows);
  return { phases:rows, passed:actual===plain || actual===withTheme, defaultThemeObserved:actual===withTheme };
}

function withDeadline(work,ms,fallback) {
  let timer;
  return Promise.race([work,new Promise(resolve=>{timer=setTimeout(()=>resolve(fallback),ms);})])
    .finally(()=>clearTimeout(timer));
}
function browse({pid,executable,started,timeout}) {
  const ps=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const file=path.join(__dirname,'windows-native-reader.ps1');
  const env=Object.fromEntries(['SystemRoot','SystemDrive','WINDIR','PATH','TEMP','TMP','LOCALAPPDATA']
    .filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
  return new Promise(resolve=>execFile(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',fs.readFileSync(file,'utf8')],{
    timeout,windowsHide:true,maxBuffer:8192,env:{ ...env, DEX_READER_PID:String(pid),DEX_READER_EXE:executable,
      DEX_READER_STARTED:String(started) },
  },(error,stdout)=>{
    const evidence=reviewPhases(stdout);
    resolve({...evidence,ranToExit:!error,outcome:error?'uia-not-completed':evidence.passed?'reader-observed':'reader-witness-incomplete'});
  }));
}

async function main() {
  if(process.platform!=='win32') throw Error('Windows control only');
  const build=path.resolve(__dirname,'..'), executable=require('electron');
  const output=path.join(build,'test-results-native-startup-control');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dex-native-reader-'));
  const row={schema:1,scenario:'one-window-source-reader-no-debugger',shellReady:false,sourceRequested:false,
    ownedChildStopped:false,phases:[],outcome:'not-started'};
  let finish, child, exited, listening=false;
  const readiness=new Promise(resolve=>{finish=resolve;});
  const ready=()=>{if(row.shellReady && row.sourceRequested) finish(true);};
  const server=http.createServer((req,res)=>{
    if(req.method!=='GET'||req.url!=='/article') {res.writeHead(404).end();return;}
    row.sourceRequested=true;
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}).end(html);
    ready();
  });
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    listening=true;
    fs.writeFileSync(path.join(root,'settings.json'),JSON.stringify({
      onboardingDecision:'finished',restoreSession:true,welcomeDaily:false,theme:'dark',
    }));
    const {NODE_OPTIONS:_preload,ELECTRON_RUN_AS_NODE:_nodeMode,...env}=process.env;
    const started=Date.now(), t0=performance.now();
    child=spawn(executable,['.','--user-data-dir='+root,'--gpu=off','http://127.0.0.1:'+server.address().port+'/article'],{
      cwd:build,env:{...env,DEX_AI_TEST:'1',DEX_E2E_STARTUP_TRACE:'1'},windowsHide:false,stdio:['ignore','pipe','pipe'],
    });
    exited=new Promise(resolve=>{
      child.once('exit',()=>{finish(false);resolve(true);});
      child.once('error',()=>{finish(false);resolve(false);});
    });
    for(const stream of [child.stdout,child.stderr]) {
      readline.createInterface({input:stream,crlfDelay:Infinity}).on('line',line=>{
        if(line.trim()==='[dex-startup] first shell ready') {row.shellReady=true;ready();}
      });
    }
    if(await withDeadline(readiness,55000,false)) {
      const remaining=Math.floor(55000-(performance.now()-t0));
      if(remaining>0 && Number.isInteger(child.pid))
        Object.assign(row,await browse({pid:child.pid,executable,started,timeout:remaining}));
      else row.outcome='no-uia-budget';
    } else row.outcome='shell-or-fixture-unobserved';
  } catch { row.outcome='control-setup-unavailable'; }
  finally {
    try {
      if(child) {
        if(child.exitCode===null && child.signalCode===null && child.pid) child.kill();
        row.ownedChildStopped=await withDeadline(exited,8000,false);
        child.stdout.destroy();child.stderr.destroy();
        if(!row.ownedChildStopped) child.unref();
      }
      if(listening) {
        server.closeAllConnections();
        await new Promise(resolve=>server.close(resolve));
      }
      fs.rmSync(root,{recursive:true,force:true,maxRetries:6,retryDelay:200});
    } catch { row.cleanupIncomplete=true; }
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,'reader-control.json'),JSON.stringify(row,null,2));
    console.log('[native-reader-control] '+JSON.stringify(row));
  }
  if(row.outcome!=='reader-observed'||!row.ownedChildStopped||row.cleanupIncomplete) process.exitCode=1;
}
if(require.main===module) main().catch(()=>{console.error('[native-reader-control] could not initialize');process.exitCode=1;});
module.exports={reviewPhases};

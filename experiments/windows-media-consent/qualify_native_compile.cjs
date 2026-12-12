'use strict';
// Compile-boundary diagnosis only: no app, desktop, input, or native method call.
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {performance}=require('node:perf_hooks');

const DRIVER_BLOB='ce9f88ce46af85292a9c892a6aa53a1cf97a613c';
const DRIVER_SHA='a78340f3ce0aa44a50eb1eb998c3af248ca1dcf8bae2838ad02359d31447983f';
const HELPER_SHA_UTF16='177be1877957d97b7ff7e412daed54807712c531f760e62605cc8b1e4a6311b0';
const COMPILE_SHA='b864d6b4f1970f741eeaea3a1429197ff7792aeeda32073d32003fec38f0f43e';
const ENV_KEYS=new Set(['SYSTEMROOT','WINDIR','SYSTEMDRIVE','PATH','PATHEXT','COMSPEC','TEMP','TMP',
  'USERPROFILE','HOMEDRIVE','HOMEPATH','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMW6432',
  'PROGRAMDATA','COMMONPROGRAMFILES','LOCALAPPDATA','APPDATA','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS']);
const CATEGORIES=new Set(['compiler','language_mode','security','other']);
const TIME_MS=18000,CLEANUP_MS=1500,MAX_RECEIPT_MS=20500,OUTPUT_MAX=4096;
const PS_EXE=String.raw`System32\WindowsPowerShell\v1.0\powershell.exe`;
const SENTINEL_NAME='DexerionCompileBoundarySentinel';
const SENTINEL_CODE="Add-Type -TypeDefinition @'\npublic sealed class "+SENTINEL_NAME+" {}\n'@";
const HEADER=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
if ($PSVersionTable.PSEdition -ne 'Desktop' -or $PSVersionTable.PSVersion.Major -ne 5 -or
    $PSVersionTable.PSVersion.Minor -ne 1 -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
  Write-Output 'compile-error:other'
  exit 3
}
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
  Write-Output 'compile-error:language_mode'
  exit 3
}
if ([IntPtr]::Size -ne 8) {
  Write-Output 'compile-error:other'
  exit 3
}
function Find-CompiledType([string]$wanted) {
  foreach ($a in [AppDomain]::CurrentDomain.GetAssemblies()) {
    $t=$a.GetType($wanted,$false,$false)
    if ($null -ne $t -and $t.IsClass) { return $true }
  }
  return $false
}
`;
const FAIL_COMPILE=String.raw`
} catch {
  $fqid=$_.FullyQualifiedErrorId
  if ($fqid -eq 'SOURCE_CODE_ERROR,Microsoft.PowerShell.Commands.AddTypeCommand' -or
      $fqid -eq 'COMPILER_ERRORS,Microsoft.PowerShell.Commands.AddTypeCommand') {
    Write-Output 'compile-error:compiler'
  } elseif ($_.Exception -is [System.Management.Automation.PSSecurityException] -or
            $_.Exception -is [System.Security.SecurityException]) {
    Write-Output 'compile-error:security'
  } else {
    Write-Output 'compile-error:other'
  }
  exit 3
}
`;
function sha(hash,bytes){ return crypto.createHash(hash).update(bytes).digest('hex'); }
function trustedSource(raw){
  if(!Buffer.isBuffer(raw)||raw.length>65536||sha('sha256',raw)!==DRIVER_SHA||
     sha('sha1',Buffer.concat([Buffer.from('blob '+raw.length+'\0'),raw]))!==DRIVER_BLOB)
    throw Error('driver_identity_unverified');
  const matches=[...raw.toString('utf8').matchAll(/^const POWERSHELL=("(?:[^"\\\r\n]|\\.)*");$/gm)];
  if(matches.length!==1) throw Error('driver_identity_unverified');
  const decoded=JSON.parse(matches[0][1]);
  const compile=/^Add-Type -TypeDefinition @'\n[\s\S]*?^'@$/m.exec(decoded)?.[0];
  if(sha('sha256',Buffer.from(decoded,'utf16le'))!==HELPER_SHA_UTF16||
     !compile||sha('sha256',Buffer.from(compile,'utf8'))!==COMPILE_SHA)
    throw Error('driver_identity_unverified');
  return compile;
}
function diagnostic(type,source) {
  return HEADER+"if (Find-CompiledType '"+type+"') { Write-Output 'compile-error:other'; exit 3 }\n"+
    "try {\n"+source+"\n"+FAIL_COMPILE+
    "if (!(Find-CompiledType '"+type+"')) { Write-Output 'compile-type-absent'; exit 4 }\n"+
    "Write-Output 'compile-pass'\n";
}
function isolatedEnv(env=process.env){
  return Object.fromEntries(Object.entries(env).filter(([k])=>ENV_KEYS.has(k.toUpperCase())));
}
function args(script){
  return ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')];
}
function waitLimit(promise,ms){
  let timer;
  return Promise.race([promise,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),ms);})])
    .finally(()=>clearTimeout(timer));
}
async function invoke(exe,script,launch=spawn,now=()=>performance.now(),limit=waitLimit){
  const start=now();
  let p;
  const elapsed=()=>Math.max(0,Math.floor(now()-start));
  const empty={timedOut:false,overflow:false,stdout:'',stderr:'',code:null};
  try{
    p=launch(exe,args(script),{windowsHide:true,stdio:['ignore','pipe','pipe'],env:isolatedEnv()});
  }catch{ return {...empty,closed:true,spawnError:true,durationMs:elapsed()}; }
  let size=0,overflow=false,closed=false,created=false,spawnError=false,requestedStop=false;
  const out=[],err=[];
  function stop(){
    if(!closed&&!requestedStop){
      requestedStop=true;
      try{ p.kill(); }catch{}
    }
  }
  const read=(chunks,buffer)=>{
    size+=buffer.length;
    if(size>OUTPUT_MAX){overflow=true;stop();}
    else chunks.push(buffer);
  };
  p.once('spawn',()=>{created=true;});
  p.once('error',()=>{if(!created)spawnError=true;});
  p.stdout.on('data',b=>read(out,b));
  p.stderr.on('data',b=>read(err,b));
  const ended=new Promise(resolve=>p.once('close',code=>{
    closed=true;
    resolve({closed,code,durationMs:elapsed()});
  }));
  const done=await limit(ended,Math.max(0,TIME_MS-elapsed()));
  let final=done,timedOut=false;
  if(!done){
    timedOut=true;
    stop(); // Only the exact owned PowerShell process handle; no tree scan/kill.
    final=await limit(ended,CLEANUP_MS);
    if(!final){
      // A detached compiler could keep inherited pipes open. Release only our
      // exact Node child/pipe handles so this unverified cleanup can terminate.
      try{ p.unref(); }catch{}
      try{ p.stdout.destroy(); }catch{}
      try{ p.stderr.destroy(); }catch{}
    }
  }
  return {closed:!!final?.closed,code:final?.code??null,durationMs:final?.durationMs??elapsed(),
    timedOut,overflow,spawnError,stdout:Buffer.concat(out).toString(),stderr:Buffer.concat(err).toString()};
}
function exactOutput(raw,key){
  return raw===key+'\n'||raw===key+'\r\n';
}
function renderProbe(probe,r){
  const validTime=Number.isSafeInteger(r.durationMs)&&r.durationMs>=0;
  const value=validTime?Math.min(MAX_RECEIPT_MS,r.durationMs):0;
  let outcome,error=null;
  if(!r.closed||!validTime||r.durationMs>MAX_RECEIPT_MS) outcome='cleanup';
  else if(r.timedOut||r.durationMs>=TIME_MS) outcome='timeout';
  else if(r.spawnError) outcome='spawn';
  else if(r.overflow) outcome='output_mismatch';
  else if(r.code===0) outcome=!r.stderr&&exactOutput(r.stdout,'compile-pass')?'pass':'output_mismatch';
  else if(r.code===4&&!r.stderr&&exactOutput(r.stdout,'compile-type-absent')) outcome='type_absent';
  else{
    outcome='nonzero';
    if(r.code===3&&!r.stderr){
      const category=/^compile-error:([a-z_]+)\r?\n$/.exec(r.stdout)?.[1];
      if(CATEGORIES.has(category)) error=category;
    }
  }
  return {probe,outcome,durationMs:value,error};
}
function report(stage,probes=[]){ return {status:stage==='complete'?'PASS':'HOLD',stage,probes}; }
async function qualify(exe,exact,run=invoke){
  const probes=[];
  for(const [probe,type,source] of [['sentinel',SENTINEL_NAME,SENTINEL_CODE],['exact','P',exact]]){
    const raw=await run(exe,diagnostic(type,source));
    const row=renderProbe(probe,raw);
    probes.push(row);
    if(row.outcome==='cleanup') return report('cleanup_unverified',probes);
    if(row.outcome!=='pass') return report(probe==='sentinel'?'sentinel_unverified':'exact_compile_unverified',probes);
  }
  return report('complete',probes);
}
function admitted(env=process.env){
  return process.platform==='win32'&&process.arch==='x64'&&env.GITHUB_ACTIONS==='true'&&
    env.GITHUB_REF==='refs/heads/E-dev'&&env.ImageOS==='win25-vs2026'&&env.ImageVersion==='20261207.335.1';
}
async function main(argv){
  if(argv.length!==2||argv[0]!=='--receipt'||!path.isAbsolute(argv[1])) return 2;
  let receipt=report('unsupported_host');
  if(admitted()){
    let source,exe;
    try{ source=trustedSource(fs.readFileSync(path.join(__dirname,'run_win_media_qa.cjs'))); }
    catch{ receipt=report('driver_identity_unverified'); }
    if(source){
      try{
        if(!/^[A-Za-z]:\\[^\r\n]+$/.test(process.env.SystemRoot||'')) throw Error();
        exe=path.join(process.env.SystemRoot,PS_EXE);
        if(!fs.statSync(exe).isFile()) throw Error();
      }catch{receipt=report('powershell_launch_unverified');exe=null;}
      if(exe) receipt=await qualify(exe,source);
    }
  }
  fs.writeFileSync(argv[1],JSON.stringify(receipt)+'\n',{mode:0o600,flag:'wx'});
  return receipt.status==='PASS'?0:2;
}
async function selfTest(){
  const {EventEmitter}=require('node:events');
  const pinned=fs.readFileSync(path.join(__dirname,'run_win_media_qa.cjs'));
  const source=trustedSource(pinned);
  const exact=diagnostic('P',source);
  assert(exact.includes('\n'+source+'\n'));
  assert(!exact.includes('AssertOwned')&&!exact.includes('DEX_MEDIA_QA_ACTION')&&!exact.includes('[P]::'));
  assert(!diagnostic(SENTINEL_NAME,SENTINEL_CODE).includes('DllImport'));
  assert.equal(sha('sha256',Buffer.from(source)),COMPILE_SHA);
  assert.throws(()=>trustedSource(Buffer.concat([pinned,Buffer.from('x')])),/driver_identity_unverified/);
  assert.throws(()=>trustedSource(Buffer.from('require("untrusted")')),/driver_identity_unverified/);
  assert.deepEqual(isolatedEnv({pAtH:'allowed',GITHUB_TOKEN:'redact',DEX_MEDIA_QA_ACTION:'click',NODE_OPTIONS:'redact'}),{pAtH:'allowed'});
  assert.equal(Buffer.from(args(exact)[4],'base64').toString('utf16le'),exact);
  const ok={closed:true,code:0,timedOut:false,overflow:false,spawnError:false,stdout:'compile-pass\r\n',stderr:'',durationMs:321};
  const samples=[
    [ok,'pass',null],
    [{...ok,durationMs:17999},'pass',null],
    [{...ok,durationMs:18000},'timeout',null],
    [{...ok,code:3,stdout:'compile-error:compiler\n'},'nonzero','compiler'],
    [{...ok,code:3,stdout:'compile-error:language_mode\r\n'},'nonzero','language_mode'],
    [{...ok,code:3,stdout:'compile-error:security\n'},'nonzero','security'],
    [{...ok,code:3,stdout:'compile-error:other\n'},'nonzero','other'],
    [{...ok,code:3,stdout:'compile-error:C:\\secret\n'},'nonzero',null],
    [{...ok,code:3,stdout:'compile-error:compiler\nadditional raw'},'nonzero',null],
    [{...ok,code:3,stdout:'compile-error:compiler\n',stderr:'raw'},'nonzero',null],
    [{...ok,code:4,stdout:'compile-type-absent\n'},'type_absent',null],
    [{...ok,code:0,stdout:'compile-type-absent\n'},'output_mismatch',null],
    [{...ok,code:1,stdout:'Compile errors, raw path'},'nonzero',null],
    [{...ok,spawnError:true},'spawn',null],
    [{...ok,timedOut:true},'timeout',null],
    [{...ok,closed:false,timedOut:true},'cleanup',null],
    [{...ok,durationMs:21100},'cleanup',null],
    [{...ok,overflow:true},'output_mismatch',null],
    [{...ok,stderr:'raw'},'output_mismatch',null],
    [{...ok,stdout:'compile-pass\nextra'},'output_mismatch',null],
  ];
  for(const [data,outcome,error] of samples)
    assert.deepEqual(renderProbe('sentinel',data),{probe:'sentinel',outcome,
      durationMs:Math.min(MAX_RECEIPT_MS,data.durationMs),error});
  for(const [profile,stage] of [[[ok,ok],'complete'],[[samples[3][0]],'sentinel_unverified'],
    [[ok,samples[3][0]],'exact_compile_unverified'],[[samples[15][0]],'cleanup_unverified'],
    [[ok,samples[15][0]],'cleanup_unverified']]){
    const scripts=[];
    const got=await qualify('exact-exe',source,async(exe,script)=>{
      assert.equal(exe,'exact-exe');
      scripts.push(script);
      assert(scripts.length===1?script.includes(SENTINEL_CODE)&&!script.includes(source):script===exact);
      return profile[scripts.length-1];
    });
    assert.equal(got.stage,stage);
    assert.equal(scripts.length,profile.length);
  }
  const fakeChild=()=>{
    const p=Object.assign(new EventEmitter(),{stdout:new EventEmitter(),stderr:new EventEmitter(),kills:0,detached:[]});
    p.unref=()=>p.detached.push('process');
    p.stdout.destroy=()=>p.detached.push('stdout');
    p.stderr.destroy=()=>p.detached.push('stderr');
    return p;
  };
  {
    const p=fakeChild();
    p.kill=()=>{p.kills++;queueMicrotask(()=>p.emit('close',99));};
    let now=100;let n=0;
    const raw=await invoke('exact-exe',exact,(exe,argv,opts)=>{
      assert.equal(exe,'exact-exe');
      assert.deepEqual(argv,args(exact));
      assert(opts.windowsHide&&!Object.keys(opts.env).some(k=>k.startsWith('GITHUB')));
      queueMicrotask(()=>p.emit('spawn'));
      return p;
    },()=>now,async pending=>{if(n++===0){now+=TIME_MS;return null;}return await pending;});
    assert.equal(p.kills,1); assert(raw.closed); assert.deepEqual(p.detached,[]);
    assert.deepEqual(renderProbe('exact',raw),{probe:'exact',outcome:'timeout',durationMs:TIME_MS,error:null});
  }
  {
    const p=fakeChild(); p.kill=()=>{p.kills++;};
    let now=100; let n=0;
    const raw=await invoke('exact-exe',exact,()=>p,()=>now,async()=>{
      now+=n++===0?TIME_MS:CLEANUP_MS;return null;
    });
    assert.equal(p.kills,1); assert(!raw.closed); assert.deepEqual(p.detached,['process','stdout','stderr']);
    assert.deepEqual(renderProbe('exact',raw),{probe:'exact',outcome:'cleanup',durationMs:TIME_MS+CLEANUP_MS,error:null});
  }
  const notStarted=await invoke('exact-exe',exact,()=>{throw Error('untrusted details');},()=>100);
  assert.deepEqual(renderProbe('sentinel',notStarted),{probe:'sentinel',outcome:'spawn',durationMs:0,error:null});
  process.stdout.write('offline compile-qualifier suites passed (8 authenticity, 20 projection, 5 flow, 3 child lifecycle)\n');
}
if(require.main===module){
  const argv=process.argv.slice(2);
  (argv.length===1&&argv[0]==='--self-test'?selfTest():main(argv)).then(
    code=>{process.exitCode=code||0;},()=>{process.exitCode=2;});
}

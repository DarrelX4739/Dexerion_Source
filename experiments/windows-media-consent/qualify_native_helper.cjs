'use strict';
// Inert, check-only qualification of one pinned PowerShell helper. No app or input.
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');

const DRIVER_BLOB='ce9f88ce46af85292a9c892a6aa53a1cf97a613c';
const DRIVER_SHA='a78340f3ce0aa44a50eb1eb998c3af248ca1dcf8bae2838ad02359d31447983f';
const HELPER_SHA_UTF16='177be1877957d97b7ff7e412daed54807712c531f760e62605cc8b1e4a6311b0';
const COMPILE_SHA='b864d6b4f1970f741eeaea3a1429197ff7792aeeda32073d32003fec38f0f43e';
const CHECK_GUARDS=new Set(['dpi_context','process','image','foreground','visibility','window_dpi']);
const ENV_KEYS=new Set(['SYSTEMROOT','WINDIR','SYSTEMDRIVE','PATH','PATHEXT','COMSPEC','TEMP','TMP',
  'USERPROFILE','HOMEDRIVE','HOMEPATH','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMW6432',
  'PROGRAMDATA','COMMONPROGRAMFILES','LOCALAPPDATA','APPDATA','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS']);
const HOLD=new Set(['unsupported_host','driver_identity_unverified','powershell_launch_unverified',
  'helper_parse_unverified','helper_compile_unverified','owned_window_unverified',
  'native_check_unverified','cleanup_unverified']);
const OUT_CAP=4096;
const COMMAND_MS=6500;
const CLEANUP_MS=1500;
const ROOT=String.raw`System32\WindowsPowerShell\v1.0\powershell.exe`;
const PROLOGUE="\n$ErrorActionPreference='Stop'\n$ProgressPreference='SilentlyContinue'\n";
const HELLO=PROLOGUE+
  "if ($PSVersionTable.PSEdition -ne 'Desktop' -or $PSVersionTable.PSVersion.Major -ne 5 -or "+
  "$PSVersionTable.PSVersion.Minor -ne 1 -or [IntPtr]::Size -ne 8) { exit 1 }; [Console]::WriteLine('launch')";
const FORMS=PROLOGUE+String.raw`
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$f=New-Object Windows.Forms.Form
$f.Text='Dexerion synthetic check control'
$f.Size=New-Object Drawing.Size 340,220
$f.StartPosition=[Windows.Forms.FormStartPosition]::CenterScreen
$t=New-Object Windows.Forms.Timer
$t.Interval=12000
$t.Add_Tick({ $t.Stop(); $f.Close() })
$f.Add_Shown({
  [Console]::WriteLine(('holder:{0}:{1}' -f $PID,$f.Handle.ToInt64()))
  [Console]::Out.Flush()
  $t.Start()
})
try { [Windows.Forms.Application]::Run($f) }
finally { $t.Dispose(); $f.Dispose() }
`;

function digest(hash,bytes){ return crypto.createHash(hash).update(bytes).digest('hex'); }
function checkedHelper(raw){
  if(!Buffer.isBuffer(raw)||raw.length>65536||digest('sha256',raw)!==DRIVER_SHA||
     digest('sha1',Buffer.concat([Buffer.from('blob '+raw.length+'\0'),raw]))!==DRIVER_BLOB)
    throw Error('driver_identity_unverified');
  const source=raw.toString('utf8');
  // Consume the pinned one-line JSON language literal, not an executable JS module.
  const pins=[...source.matchAll(/^const POWERSHELL=("(?:[^"\\\r\n]|\\.)*");$/gm)];
  if(pins.length!==1) throw Error('driver_identity_unverified');
  const script=JSON.parse(pins[0][1]);
  const compile=/^Add-Type -TypeDefinition @'\n[\s\S]*?^'@$/m.exec(script)?.[0];
  if(digest('sha256',Buffer.from(script,'utf16le'))!==HELPER_SHA_UTF16||
     !compile||digest('sha256',Buffer.from(compile,'utf8'))!==COMPILE_SHA)
    throw Error('driver_identity_unverified');
  return {script,compile};
}
function parser(source){
  // Only parse the original exact command; never execute it in this phase.
  const data=Buffer.from(source,'utf16le').toString('base64');
  return PROLOGUE+"$text=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('"+data+
    "'))\n$tokens=$null; $errors=$null\n"+
    "$ast=[System.Management.Automation.Language.Parser]::ParseInput($text,[ref]$tokens,[ref]$errors)\n"+
    "if (!$ast -or $errors.Count -ne 0) { exit 1 }; [Console]::WriteLine('parse')";
}
function isolatedEnv(env=process.env){
  return Object.fromEntries(Object.entries(env).filter(([k])=>ENV_KEYS.has(k.toUpperCase())));
}
function encoded(script){
  return ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')];
}
function receipt(stage,guard=null){
  if(stage==='complete') return {status:'PASS',stage,guard:null};
  if(!HOLD.has(stage)) stage='unsupported_host';
  return {status:'HOLD',stage,guard:stage==='native_check_unverified'&&CHECK_GUARDS.has(guard)?guard:null};
}
function known(result,token){
  return result.closed&&result.code===0&&!result.timeout&&!result.bounded&&
    !result.stderr&&(result.stdout===token+'\n'||result.stdout===token+'\r\n');
}
function marker(result){
  if(!result.closed||result.code!==2||result.timeout||result.bounded||result.stderr) return null;
  const guard=/^guard ([a-z_]+)\r?\n?$/.exec(result.stdout)?.[1];
  return CHECK_GUARDS.has(guard)?guard:null;
}
function identity(data,pid){
  const m=/^holder:([1-9][0-9]{0,9}):([1-9][0-9]{0,18})\r?\n$/.exec(data);
  if(!m||!Number.isInteger(pid)||pid<=4||pid>0x7fffffff||Number(m[1])!==pid||
     BigInt(m[2])>0x7fffffffffffffffn) return null;
  return {pid,hwnd:m[2]};
}
function checkEnv(own,exe){
  return {DEX_MEDIA_QA_HWND:own.hwnd,DEX_MEDIA_QA_PID:String(own.pid),DEX_MEDIA_QA_ACTION:'check',
    DEX_MEDIA_QA_X:'0',DEX_MEDIA_QA_Y:'0',DEX_MEDIA_QA_IMAGE:exe};
}
function waitLimit(p,ms,fallback){
  let t;
  const limit=new Promise(resolve=>{ t=setTimeout(()=>resolve(fallback),ms); });
  return Promise.race([p,limit]).finally(()=>clearTimeout(t));
}
function child(exe,script,extra,spawnFn=spawn){
  const options={windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...isolatedEnv(),...extra}};
  const p=spawnFn(exe,encoded(script),options);
  const stdout=[],stderr=[];
  let closed=false,overflow=false,error=false,size=0;
  const read=(chunks,b)=>{ size+=b.length; if(size>OUT_CAP){ overflow=true; stop(); } else chunks.push(b); };
  function stop(){ if(!closed&&!p.killed){ try{ p.kill(); }catch{} } }
  const result=(code,timeout=false)=>({closed,code,timeout,bounded:overflow||error,
    stdout:Buffer.concat(stdout).toString(),stderr:Buffer.concat(stderr).toString()});
  let readyResolve;
  const ready=new Promise(resolve=>{readyResolve=resolve;});
  p.once('error',()=>{error=true; readyResolve(null);});
  p.stdout.on('data',b=>{
    read(stdout,b);
    if(b.includes(10)||overflow){
      const supplied=overflow?null:identity(Buffer.concat(stdout).toString(),p.pid);
      readyResolve(supplied);
    }
  });
  p.stderr.on('data',b=>read(stderr,b));
  const done=new Promise(resolve=>{
    p.once('close',code=>{ closed=true;readyResolve(null);resolve(result(code)); });
  });
  return {
    ready:()=>waitLimit(ready,COMMAND_MS,null),
    running:()=>!closed&&!p.killed&&!overflow&&!error,
    settle:async()=>{
      const ended=await waitLimit(done,COMMAND_MS,null);
      if(ended) return ended;
      stop();
      const after=await waitLimit(done,CLEANUP_MS,null);
      return after?{...after,timeout:true}:result(null,true);
    },
    dispose:async()=>{
      stop();
      const ended=await waitLimit(done,CLEANUP_MS,null);
      return !!ended?.closed;
    },
  };
}
async function qualify(helper,exe,start=child){
  async function simple(script,expected,stage){
    let r;
    try{ r=await start(exe,script,{}).settle(); }
    catch{ return receipt(stage); }
    return !r.closed?receipt('cleanup_unverified'):known(r,expected)?null:receipt(stage);
  }
  let failure=await simple(HELLO,'launch','powershell_launch_unverified');
  if(failure) return failure;
  failure=await simple(parser(helper.script),'parse','helper_parse_unverified');
  if(failure) return failure;
  failure=await simple(PROLOGUE+helper.compile+"\n[Console]::WriteLine('compile')",'compile','helper_compile_unverified');
  if(failure) return failure;
  let holder=null,out=receipt('owned_window_unverified');
  try{
    holder=start(exe,FORMS,{});
    const own=await holder.ready();
    if(own&&holder.running()){
      out=receipt('native_check_unverified');
      // The unchanged helper can never enter its pointer-input branch here.
      const r=await start(exe,helper.script,checkEnv(own,exe)).settle();
      if(!r.closed) out=receipt('cleanup_unverified');
      else if(r.code===0&&!r.bounded&&!r.timeout&&r.stdout.trim()==='owned'&&holder.running()) out=receipt('complete');
      else out=receipt('native_check_unverified',marker(r));
    }
  }catch{} finally{
    if(holder){
      try{ if(!await holder.dispose()) out=receipt('cleanup_unverified'); }
      catch{ out=receipt('cleanup_unverified'); }
    }
  }
  return out;
}
function host(env=process.env){
  return process.platform==='win32'&&process.arch==='x64'&&env.GITHUB_ACTIONS==='true'&&
    env.GITHUB_REF==='refs/heads/E-dev'&&env.ImageOS==='win25-vs2026'&&env.ImageVersion==='20261207.335.1';
}
async function main(argv){
  if(argv.length!==2||argv[0]!=='--receipt'||!path.isAbsolute(argv[1])) return 2;
  let r=receipt('unsupported_host');
  if(host()){
    let src=null,exe=null;
    try{ src=checkedHelper(fs.readFileSync(path.join(__dirname,'run_win_media_qa.cjs'))); }
    catch{ r=receipt('driver_identity_unverified'); }
    if(src){
      try{
        if(!/^[A-Za-z]:\\[^\r\n]+$/.test(process.env.SystemRoot||'')) throw Error();
        exe=path.join(process.env.SystemRoot,ROOT);
        if(!fs.statSync(exe).isFile()) throw Error();
      }catch{r=receipt('powershell_launch_unverified');exe=null;}
      if(exe)r=await qualify(src,exe);
    }
  }
  fs.writeFileSync(argv[1],JSON.stringify(r)+'\n',{mode:0o600,flag:'wx'});
  return r.status==='PASS'?0:2;
}
async function selfTest(){
  let checked=0;
  const pass=(s='')=>({closed:true,code:0,timeout:false,bounded:false,stdout:s+'\n',stderr:''});
  const bad={...pass(),code:1};
  const owned={pid:123,hwnd:'42700'},helper={script:'exact original',compile:'exact Add-Type source'};
  async function mocked(changes={}){
    const calls=[],control={ready:async()=>owned,running:()=>true,dispose:async()=>true,...changes.holder};
    const defaultStages=[pass('launch'),pass('parse'),pass('compile'),control,pass('owned')];
    const result=await qualify(helper,'trusted-powershell',(file,script,env)=>{
      const i=calls.length; calls.push({file,script,env});
      if(i===3) return control;
      const result=changes[i]||defaultStages[i];
      return {settle:async()=>result};
    });
    return {result,calls};
  }
  const happy=await mocked();
  assert.deepEqual(happy.result,receipt('complete')); checked++;
  assert(happy.calls[1].script.includes('Parser]::ParseInput')&&!happy.calls[1].script.includes(helper.script)); checked++;
  assert(happy.calls[2].script.includes(helper.compile)); checked++;
  assert.equal(happy.calls[3].script,FORMS); assert(!/Focus\(|Activate\(|SetCursorPos|SendInput/.test(FORMS)); checked++;
  assert.deepEqual(happy.calls[4],{file:'trusted-powershell',script:helper.script,env:checkEnv(owned,'trusted-powershell')});
  assert.equal(happy.calls[4].env.DEX_MEDIA_QA_ACTION,'check'); checked++;
  for(const [i,stage] of [[0,'powershell_launch_unverified'],[1,'helper_parse_unverified'],[2,'helper_compile_unverified']]){
    const r=await mocked({[i]:bad}); assert.deepEqual(r.result,receipt(stage)); assert.equal(r.calls.length,i+1); checked++;
  }
  assert.deepEqual((await mocked({holder:{ready:async()=>null}})).result,receipt('owned_window_unverified')); checked++;
  assert.equal((await mocked({holder:{running:()=>false}})).calls.length,4); checked++;
  assert.deepEqual((await mocked({4:{...pass('guard foreground'),code:2}})).result,receipt('native_check_unverified','foreground')); checked++;
  for(const r of [{...pass('guard cursor'),code:2},{...pass('guard image'),code:1},
    {...pass('guard image\npaths'),code:2},{...pass('guard image'),code:2,stderr:'details'},
    {...pass('guard image'),code:2,timeout:true}]){
    assert.deepEqual((await mocked({4:r})).result,receipt('native_check_unverified')); checked++;
  }
  assert.deepEqual((await mocked({holder:{dispose:async()=>false}})).result,receipt('cleanup_unverified')); checked++;
  assert.deepEqual((await mocked({4:{...bad,closed:false}})).result,receipt('cleanup_unverified')); checked++;
  assert.deepEqual((await mocked({2:{...bad,closed:false}})).result,receipt('cleanup_unverified')); checked++;
  assert.deepEqual((await mocked({4:{...pass(' owned '),stderr:'benign'}})).result,receipt('complete')); checked++;
  assert.deepEqual(identity('holder:123:42700\r\n',123),owned);
  for(const data of ['holder:122:42700\n','holder:123:0\n','holder:123:9223372036854775808\n','holder:123:42700\nraw']){
    assert.equal(identity(data,123),null); checked++;
  }
  assert.deepEqual(isolatedEnv({PATH:'test',windir:'x',GITHUB_TOKEN:'redact',DEX_MEDIA_QA_ACTION:'click'}),{PATH:'test',windir:'x'}); checked++;
  assert.deepEqual(encoded('π').slice(0,4),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand']);
  assert.equal(Buffer.from(encoded('π')[4],'base64').toString('utf16le'),'π'); checked++;
  assert.throws(()=>checkedHelper(Buffer.from('const POWERSHELL="arbitrary";')),/driver_identity_unverified/); checked++;
  const exact=fs.readFileSync(path.join(__dirname,'run_win_media_qa.cjs'));
  assert(checkedHelper(exact).script.includes("DEX_MEDIA_QA_ACTION -ne 'check'"));
  assert.throws(()=>checkedHelper(Buffer.concat([exact,Buffer.from(' ')])),/driver_identity_unverified/); checked++;
  process.stdout.write('offline qualifier checks passed: '+checked+'\n');
}
if(require.main===module){
  const argv=process.argv.slice(2);
  (argv.length===1&&argv[0]==='--self-test'?selfTest():main(argv)).then(
    code=>{process.exitCode=code||0;},()=>{process.exitCode=2;});
}

'use strict';
const expected='bad2e25648b1365c48a22dab323db22bf5147891ddc0be1ff3ca08234d28d8f9';
const isObject=o=>o!==null&&typeof o==='object'&&!Array.isArray(o);
const fields=(o,ks)=>isObject(o)&&Object.keys(o).sort().join('|')===ks.sort().join('|');
function bindStock(api, checkArchive, checkDestination, record) {
  if (typeof api.downloadElectronArtifactZip!=='function'||typeof api.extractArchive!=='function'||
      ![checkArchive,checkDestination,record].every(f=>typeof f==='function')) throw Error('archive-gate-bind');
  const download=api.downloadElectronArtifactZip, extract=api.extractArchive;
  let phase='NEW', approved;
  const want=(ok,msg)=>{if(!ok){phase='FAILED';throw Error(msg);}};
  const equals=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.sha256===b.sha256;
  api.downloadElectronArtifactZip=async function(o){
    want(phase==='NEW','archive-gate-download-count');
    phase='DOWNLOADING';
    want(fields(o,['artifactName','platformName','arch','version','electronDownload'])&&
        o.artifactName==='electron'&&o.platformName==='win32'&&o.arch==='x64'&&o.version==='44.11.6'&&
        fields(o.electronDownload,['platform','arch','version'])&&o.electronDownload.platform==='win32'&&
        o.electronDownload.arch==='x64'&&o.electronDownload.version==='44.11.6','archive-gate-download-options');
    try{
      const unmodifiedPath=await Reflect.apply(download,this,[o]);
      want(phase==='DOWNLOADING','archive-gate-download-invalidated');
      approved={path:unmodifiedPath,stat:checkArchive(unmodifiedPath)};
      want(approved.stat.sha256===expected,'archive-gate-digest');
      phase='VERIFIED_RETURN';
      return unmodifiedPath;
    }catch(e){phase='FAILED';throw e;}
  };
  api.extractArchive=async function(file,dist){
    want(phase==='VERIFIED_RETURN'&&file===approved.path,'archive-gate-extract-count-or-path');
    phase='EXTRACTING';
    try {
      checkDestination(dist);
      const before=checkArchive(file);
      want(equals(before,approved.stat),'archive-gate-replaced-before');
      const value=await Reflect.apply(extract,this,[file,dist]);
      want(phase==='EXTRACTING','archive-gate-extract-invalidated');
      const after=checkArchive(file);
      want(equals(after,approved.stat),'archive-gate-replaced-after');
      record(approved.path,after);
      phase='DONE';
      return value;
    }catch(e){phase='FAILED';throw e;}
  };
  return ()=>phase==='DONE';
}

const fs=require('node:fs'),p=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const exact={
  cli:'b61356c9f3a890e6d1e523b15c431802d3edf4833bb625c5cedf1c8405ec1886',
  downloader:'3452ca5b9a2f29dd6460f0cc9937be2dc1bbbf36809f410649a015b35a607b48',
  framework:'4c3c4657a77736c3c81f074d70ead251d2e99d4fab1f81ad23c3d96bb1daefa0',
};
const metadataCommand=String.raw`$ErrorActionPreference='Stop'
try {
  $target=$env:DEX_METADATA_TARGET
  if (![IO.Path]::IsPathFullyQualified($target)) { exit 11 }
  $a=[IO.File]::GetAttributes($target)
  if (($a -band [IO.FileAttributes]::ReparsePoint) -ne 0) { exit 12 }
  if (((($a -band [IO.FileAttributes]::Directory) -ne 0)) -ne ($env:DEX_METADATA_KIND -ceq 'DIR')) { exit 13 }
  $parent=[IO.Directory]::GetParent($target)
  while ($null -ne $parent) {
    $a=[IO.File]::GetAttributes($parent.FullName)
    if (($a -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or ($a -band [IO.FileAttributes]::Directory) -eq 0) { exit 14 }
    $parent=$parent.Parent
  }
  [Console]::Write('OK')
} catch { exit 15 }`;
function platformInit(){
  const need=(ok,msg)=>{if(!ok)throw Error(msg);};
  const ENV=process.env;
  need(process.platform==='win32'&&process.arch==='x64'&&process.version==='v24.24.0'&&
     ENV.RUNNER_ENVIRONMENT==='github-hosted'&&ENV.GITHUB_REPOSITORY==='DarrelX4739/Dexerion_Source'&&
     ENV.GITHUB_REF==='refs/heads/review/windows-signed-fixture-0b97f4a-r2','archive-gate-host');
  const root=ENV.DEX_ARCHIVE_SLOT_ROOT, build=ENV.DEX_ARCHIVE_BUILD, slot=ENV.DEX_ARCHIVE_SLOT;
  const checkout=ENV.DEX_ARCHIVE_PWSH, system=ENV.SystemRoot;
  const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
  const isLocal=(s)=>typeof s==='string'&&/^[a-z]:\\/i.test(s)&&!s.slice(2).includes(':')&&
    !/["'\r\n]/.test(s)&&same(s,p.resolve(s));
  const below=(dir,file)=>isLocal(dir)&&isLocal(file)&&file.toLowerCase().startsWith(dir.toLowerCase()+'\\');
  need((slot==='A'||slot==='B')&&[root,build,checkout,system].every(isLocal)&&
    p.basename(checkout).toLowerCase()==='pwsh.exe','archive-gate-path-input');
  function metadata(target,want){
    const z=cp.spawnSync(checkout,['-NoLogo','-NoProfile','-NonInteractive','-Command',metadataCommand],{
      cwd:root,env:{SystemRoot:system,WINDIR:system,DEX_METADATA_TARGET:target,DEX_METADATA_KIND:want},
      encoding:'utf8',windowsHide:true,timeout:10000,maxBuffer:16384,
    });
    need(!z.error&&z.status===0&&!z.signal&&z.stdout==='OK'&&z.stderr==='','archive-gate-attributes');
  }
  function assertPath(file,kind){
    need(isLocal(file)&&same(fs.realpathSync.native(file),file),'archive-gate-canonical');
    metadata(file,kind);
  }
  const local=p.join(root,'LocalAppData'), fallback=p.join(root,'electron-explicit');
  const cache=p.join(local,'electron','Cache'), temp=p.join(root,'temp');
  const receipt=p.join(root,'electron-archive-receipt.json');
  const fileName='electron-v44.11.6-win32-x64.zip';
  const cli=p.join(build,'node_modules','electron-builder','cli.js');
  const downloader=p.join(build,'node_modules','app-builder-lib','out','util','electronGet.js');
  const framework=p.join(build,'node_modules','app-builder-lib','out','electron','ElectronFramework.js');
  function checkFile(file){
    need((below(cache,file)||below(fallback,file))&&p.basename(file)===fileName,'archive-gate-cache-path');
    assertPath(file,'FILE');
    const l=fs.lstatSync(file,{bigint:true});
    need(l.isFile()&&!l.isSymbolicLink()&&l.dev>0n&&l.ino>0n&&l.nlink===1n,'archive-gate-file-type');
    const fd=fs.openSync(file,'r');
    try {
      const a=fs.fstatSync(fd,{bigint:true});
      const identity=(x,y)=>x.isFile()&&x.dev===y.dev&&x.ino===y.ino&&x.size===y.size&&
        x.mtimeNs===y.mtimeNs&&x.nlink===1n;
      need(identity(a,l)&&a.size>0n&&a.size<400000000n,'archive-gate-file-identity');
      const h=crypto.createHash('sha256'),chunk=Buffer.allocUnsafe(1024*1024);
      let consumed=0;
      for(let n=0;(n=fs.readSync(fd,chunk,0,chunk.length,null))>0;){
        consumed+=n;need(consumed<=Number(a.size),'archive-gate-file-length');
        h.update(chunk.subarray(0,n));
      }
      need(BigInt(consumed)===a.size&&identity(fs.fstatSync(fd,{bigint:true}),a)&&
        identity(fs.lstatSync(file,{bigint:true}),a),'archive-gate-file-drift');
      return {dev:a.dev,ino:a.ino,size:a.size,sha256:h.digest('hex')};
    } finally {fs.closeSync(fd);}
  }
  const asText=(s)=>({dev:String(s.dev),ino:String(s.ino),size:String(s.size),sha256:s.sha256});
  if(process.argv.length===3&&same(p.resolve(process.argv[1]),__filename)&&process.argv[2]==='verify-receipt'){
    assertPath(receipt,'FILE');
    const raw=fs.readFileSync(receipt,{encoding:'utf8',flag:'r'});
    need(raw.length<=2048,'archive-gate-receipt-length');
    const data=JSON.parse(raw);
    need(fields(data,['slot','count','archive','stat'])&&data.slot===slot&&data.count===1&&
      data.stat?.sha256===expected&&JSON.stringify(data.stat)===JSON.stringify(asText(checkFile(data.archive))),
      'archive-gate-receipt-inconsistent');
    process.stdout.write('DEX_ELECTRON_ARCHIVE_ATTESTED_'+slot+'\n');
    return;
  }
  // Non-builder processes inherit the preload in the bounded packaging
  // invocation but do not get hooks and never load the fixture's package API.
  if(!process.argv[1]||!same(p.resolve(process.argv[1]),cli))return;
  need(same(ENV.LOCALAPPDATA||'',local)&&same(ENV.electron_config_cache||'',fallback)&&
    same(ENV.TEMP||'',temp)&&same(ENV.TMP||'',temp),'archive-gate-env');
  for(const d of [root,local,fallback,temp])assertPath(d,'DIR');
  for(const [name,file] of [['cli',cli],['downloader',downloader],['framework',framework]]){
    assertPath(file,'FILE');
    need(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')===exact[name],'archive-gate-tool-bytes');
  }
  const api=require(downloader);
  let pending;
  const admitted=bindStock(api,checkFile,(dist)=>{
    need(below(temp,dist)&&p.basename(dist)==='win-unpacked','archive-gate-output');
    assertPath(fs.existsSync(dist)?dist:p.dirname(dist),'DIR');
  },(archive,stat)=>{pending={slot,count:1,archive,stat:asText(stat)};});
  process.once('exit',code=>{
    if(code!==0||!pending||!admitted()) { process.exitCode=1; return; }
    try {
      fs.writeFileSync(receipt,JSON.stringify(pending),{encoding:'utf8',flag:'wx',mode:0o600});
    } catch {process.exitCode=1;}
  });
}
try{platformInit();}
catch{console.error('DEX_ELECTRON_ARCHIVE_ATTESTATION_HOLD');process.exitCode=1;throw Error('owned archive preflight failed');}

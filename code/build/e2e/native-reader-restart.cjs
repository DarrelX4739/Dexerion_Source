'use strict';

// Windows UI Automation for the exact prepared, disposable Reader fixture.
// No debugger, synthetic clicks, shell injection, public site or user data.
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { setTimeout: sleep } = require('node:timers/promises');

const markers = ['Reading field notes normal restore', 'Reading field notes separate restore'];
const UIA = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$p=[Diagnostics.Process]::GetProcessById([int]$env:DEX_FIXTURE_PID)
$started=([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()
if ($p.MainModule.FileName -ine $env:DEX_FIXTURE_EXE -or [Math]::Abs($started-[long]$env:DEX_FIXTURE_STARTED) -gt 5000) { exit 2 }
$el=[System.Windows.Automation.AutomationElement]
$scope=[System.Windows.Automation.TreeScope]::Descendants
$owner=[System.Windows.Automation.PropertyCondition]::new($el::ProcessIdProperty,$p.Id)
$docs=[System.Windows.Automation.PropertyCondition]::new($el::ControlTypeProperty,[System.Windows.Automation.ControlType]::Document)
$roots=$el::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,$owner)
function HasMarker($doc,$bounds,[string]$name) {
  $filter=[System.Windows.Automation.PropertyCondition]::new($el::NameProperty,$name)
  foreach ($node in $doc.FindAll($scope,$filter)) {
    $c=$node.Current
    if (!$c.IsOffscreen -and $c.BoundingRectangle.Width -gt 0 -and $c.BoundingRectangle.Height -gt 0 -and
        $bounds.IntersectsWith($c.BoundingRectangle)) { return $true }
  }
  return $false
}
$visible=0; $normal=0; $other=0; $both=0
foreach ($w in $roots) {
  $c=$w.Current
  if ($c.ClassName -ne 'Chrome_WidgetWin_1' -or $c.IsOffscreen -or
      $c.BoundingRectangle.Width -lt 100 -or $c.BoundingRectangle.Height -lt 100) { continue }
  $visible++
  $a=$false; $b=$false
  foreach ($doc in $w.FindAll($scope,$docs)) {
    if ($doc.Current.IsOffscreen) { continue }
    if (HasMarker $doc $c.BoundingRectangle 'Reading field notes normal restore') { $a=$true }
    if (HasMarker $doc $c.BoundingRectangle 'Reading field notes separate restore') { $b=$true }
  }
  if ($a) { $normal++ }
  if ($b) { $other++ }
  if ($a -and $b) { $both++ }
}
@{visible=$visible;normal=$normal;other=$other;both=$both} | ConvertTo-Json -Compress
`;

function observeWindows({pid, executable, started, timeout}) {
  const shell=path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  return new Promise(resolve=>execFile(shell,['-NoLogo','-NoProfile','-NonInteractive','-Command',UIA],{
    timeout,windowsHide:true,maxBuffer:4096,
    env:{...process.env,DEX_FIXTURE_PID:String(pid),DEX_FIXTURE_EXE:executable,DEX_FIXTURE_STARTED:String(started)},
  },(error,stdout)=>{
    if(error) return resolve(null);
    try {
      const data=JSON.parse(stdout);
      const keys=['visible','normal','other','both'];
      if(!keys.every(key=>Number.isInteger(data[key]) && data[key]>=0 && data[key]<=16)) return resolve(null);
      resolve(Object.fromEntries(keys.map(key=>[key,data[key]])));
    } catch { resolve(null); }
  }));
}

function prepareReaderReceipt(profile, accountId, base, appearances) {
  if(!/^[\w-]+$/.test(accountId)||accountId==='default') throw new Error('Expected separate disposable account');
  const paths=['tabs.json',...['default',accountId].map(id=>path.join('Accounts',id,'reader-appearance.json'))];
  const read=()=>paths.map(file=>fs.readFileSync(path.join(profile,file)));
  const files=read();
  const {windows}=JSON.parse(files[0]);
  const selected=(id,route)=>Array.isArray(windows) && windows.some(row=>row.accountId===id &&
    row.tabs?.[row.activeIndex]?.url===base+route);
  const keys=['theme','size','spacing','width'];
  const matching=(at)=>{const actual=JSON.parse(files[at+1]);return keys.every(key=>actual[key]===appearances[at][key]);};
  const fixture={rowCount:Array.isArray(windows)?windows.length:null,
    normal:selected('default','/article'),other:selected(accountId,'/separate'),
    normalAppearance:matching(0),otherAppearance:matching(1)};
  return {fixture,unchanged:()=>read().every((file,i)=>file.equals(files[i]))};
}

function witnessReady(w) {
  return w?.visible===2 && w.normal===1 && w.other===1 && w.both===0;
}

async function nativeReaderRestart({executable, build, profile, deadlineMs=55000, observe=observeWindows}) {
  if(!path.isAbsolute(executable)||!path.isAbsolute(profile)||!path.isAbsolute(build)) throw Error('Expected owned fixture paths');
  const started=Date.now(), start=performance.now();
  const {NODE_OPTIONS:_preload,ELECTRON_RUN_AS_NODE:_node,...env}=process.env;
  const nodePath=[path.join(build,'node_modules'),env.NODE_PATH].filter(Boolean).join(path.delimiter);
  const child=spawn(executable,['.','--user-data-dir='+profile,'--gpu=off'],{
    cwd:build,env:{...env,NODE_PATH:nodePath,DEX_AI_TEST:'1'},stdio:'ignore',windowsHide:false,
  });
  let stopped=false;
  const done=new Promise(resolve=>{
    child.once('exit',()=>{stopped=true;resolve(true);});
    child.once('error',()=>{stopped=true;resolve(false);});
  });
  const row={outcome:'unobserved',proofMs:null,windows:null,observations:0,unavailable:0,ownedChildStopped:false};
  const score=w=>w.visible+w.normal+w.other;
  try{
    while(!stopped && performance.now()-start<deadlineMs){
      await sleep(250);
      const pending=Math.floor(deadlineMs-(performance.now()-start));
      if(stopped||pending<=0) break;
      const w=await observe({pid:child.pid,executable,started,timeout:Math.min(pending,6500)});
      if(!w){row.unavailable++;continue;}
      row.observations++;
      if(!row.windows||score(w)>score(row.windows))row.windows=w;
      if(witnessReady(w)){
        row.outcome='ready';row.proofMs=Math.round(performance.now()-start);row.windows=w;break;
      }
    }
    if(row.outcome!=='ready')row.outcome=stopped?'exit-before-proof':row.observations?'content-inconclusive':'observer-unavailable';
  }finally{
    if(!stopped&&child.pid)child.kill();
    const timer=new AbortController();
    try{row.ownedChildStopped=await Promise.race([done,sleep(8000,false,{signal:timer.signal})]);}
    finally{timer.abort();}
    if(!row.ownedChildStopped)child.unref();
  }
  return row;
}

module.exports={markers,prepareReaderReceipt,nativeReaderRestart,witnessReady};

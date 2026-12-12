'use strict';

// Windows UI Automation for exact prepared, disposable restart fixtures.
// No debugger, synthetic clicks, shell injection, public site or user data.
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { setTimeout: sleep } = require('node:timers/promises');

const markers = ['Reading field notes normal restore', 'Reading field notes separate restore'];
const searchMarker = 'Address keyword session restored';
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
$search=$env:DEX_FIXTURE_SEARCH -eq '1'
$primaryName=if ($search) {'Address keyword session restored'} else {'Reading field notes normal restore'}
$visible=0; $normal=0; $other=0; $both=0; $focused=0
foreach ($w in $roots) {
  $c=$w.Current
  if ($c.ClassName -ne 'Chrome_WidgetWin_1' -or $c.IsOffscreen -or
      $c.BoundingRectangle.Width -lt 100 -or $c.BoundingRectangle.Height -lt 100) { continue }
  $visible++
  $a=$false; $b=$false; $hasFocus=$false
  foreach ($doc in $w.FindAll($scope,$docs)) {
    if ($doc.Current.IsOffscreen) { continue }
    if (HasMarker $doc $c.BoundingRectangle $primaryName) {
      $a=$true
      if ($search -and !$hasFocus) {
        $keyboard=[System.Windows.Automation.PropertyCondition]::new($el::HasKeyboardFocusProperty,$true)
        $hasFocus=$doc.Current.HasKeyboardFocus -or ($null -ne $doc.FindFirst($scope,$keyboard))
      }
    }
    if (!$search -and (HasMarker $doc $c.BoundingRectangle 'Reading field notes separate restore')) { $b=$true }
  }
  if ($a) { $normal++ }
  if ($hasFocus) { $focused++ }
  if ($b) { $other++ }
  if ($a -and $b) { $both++ }
}
$result=@{visible=$visible;normal=$normal;other=$other;both=$both}
if ($search) { $result.focused=$focused }
$result | ConvertTo-Json -Compress
`;

function observeWindows({pid, executable, started, timeout, search}) {
  const shell=path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  return new Promise(resolve=>execFile(shell,['-NoLogo','-NoProfile','-NonInteractive','-Command',UIA],{
    timeout,windowsHide:true,maxBuffer:4096,
    env:{...process.env,DEX_FIXTURE_PID:String(pid),DEX_FIXTURE_EXE:executable,DEX_FIXTURE_STARTED:String(started),DEX_FIXTURE_SEARCH:search?'1':'0'},
  },(error,stdout)=>{
    if(error) return resolve(null);
    try {
      const data=JSON.parse(stdout);
      const keys=search?['visible','normal','other','both','focused']:['visible','normal','other','both'];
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

// Only the exact already-selected loopback response is eligible. Never
// substitute a new URL or write the frozen browser-owned input files.
function prepareSearchReceipt(profile, selectedURL, ruleTargets) {
  const files=['tabs.json',path.join('Accounts','default','search-keywords.json')];
  const read=()=>files.map(file=>fs.readFileSync(path.join(profile,file)));
  const snapshot=read();
  const {windows}=JSON.parse(snapshot[0]);
  const rules=JSON.parse(snapshot[1]);
  const count=Array.isArray(windows)?windows.length:null;
  const selected=row=>row.tabs?.[row.activeIndex]?.url===selectedURL;
  const expectedMarkers=Array.isArray(windows)?windows.filter(selected).length:0;
  const normalSelected=Array.isArray(windows)&&windows.filter(row=>row.accountId==='default'&&selected(row)).length===1;
  const selectedURLIsLocal=/^http:\/\/127\.0\.0\.1:\d+\/fallback\?/.test(selectedURL);
  const matchingRules=Array.isArray(rules)&&rules.length===2&&
    Object.entries(ruleTargets).every(([keyword,target])=>rules.some(rule=>rule.keyword===keyword&&rule.target===target));
  const fixture={rowCount:count,expectedMarkers,normalSelected,selectedURLIsLocal,matchingRules};
  // If a secondary row is saved, require the same marker there as well
  // rather than accepting one anonymous checked window as the default.
  const matched=normalSelected&&selectedURLIsLocal&&matchingRules&&(count===1||count===2)&&expectedMarkers===count;
  return {fixture,matched,unchanged:()=>read().every((file,i)=>file.equals(snapshot[i]))};
}

function searchWitnessReady(w, count) {
  return (count===1||count===2) && w?.visible===count && w.normal===count && w.other===0 && w.both===0;
}

function witnessReady(w) {
  return w?.visible===2 && w.normal===1 && w.other===1 && w.both===0;
}

async function nativeRestart({executable, build, profile, deadlineMs=55000, observe=observeWindows}, ready, search) {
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
      const w=await observe({pid:child.pid,executable,started,timeout:Math.min(pending,6500),search});
      if(!w){row.unavailable++;continue;}
      row.observations++;
      if(!row.windows||score(w)>score(row.windows))row.windows=w;
      if(ready(w)){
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

const nativeReaderRestart=options=>nativeRestart(options,witnessReady,false);
const nativeSearchRestart=(options,count)=>nativeRestart(options,w=>searchWitnessReady(w,count),true);
module.exports={markers,prepareReaderReceipt,nativeReaderRestart,witnessReady,
  searchMarker,prepareSearchReceipt,nativeSearchRestart,searchWitnessReady};

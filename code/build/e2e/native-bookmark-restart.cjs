'use strict';

// Windows-only observer for an owned, disposable Electron source process.
// No Playwright attach, browser debugger, injected page code or global input.
const { spawn, execFile } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');
const path = require('node:path');
const fs = require('node:fs');
const readline = require('node:readline');
const { shouldTryAssistedReveal, observeAssistedReveal } = require('./native-bookmark-assisted.cjs');

function inspectPersistedFixture(profile, accountId, urls, { singleWindow = false } = {}) {
  const result = { filesReadable:false, rowCount:null, expectedRowCount:singleWindow?1:2,
    defaultLibrary:false, secondLibrary:false, nestedFixture:false, isolated:false, ok:false };
  if (!/^[\w-]+$/.test(accountId) || accountId === 'default') return result;
  const json = (...parts) => JSON.parse(fs.readFileSync(path.join(profile,...parts),'utf8'));
  let windows, main, isolated;
  try {
    ({ windows } = json('tabs.json'));
    main = json('Accounts','default','bookmarks.json');
    // An unused account may omit the file by design.
    try { isolated = json('Accounts',accountId,'bookmarks.json'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  } catch (error) {
    // A read before the app's debounced/atomic write is an unmet preflight,
    // not permission to seed or repair the profile outside the application.
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return result;
    throw error;
  }
  result.filesReadable=true;
  result.rowCount=Array.isArray(windows)?windows.length:null;
  const hasLibrary=id=>Array.isArray(windows) && windows.some(w=>w.accountId===id &&
    /^dexerion:\/\/bookmarks(?:[/?#]|$)/.test(w.tabs?.[w.activeIndex]?.url));
  result.defaultLibrary=hasLibrary('default');
  result.secondLibrary=hasLibrary(accountId);
  const folders=main.tabFolders || [];
  const travel=folders.find(f=>f.name==='Travel' && !f.parentId);
  const research=folders.find(f=>f.name==='Research' && f.parentId===travel?.id);
  const reports=folders.find(f=>f.name==='Reports' && f.parentId===research?.id);
  result.nestedFixture=Boolean(travel && research && reports &&
    main.roots?.bar?.some(x=>x.title==='Pinned link' && x.url===urls.pinned) &&
    main.roots?.other?.some(x=>x.title==='Alpha' && x.url===urls.alpha && x.tabFolderId===reports.id));
  result.isolated=!isolated?.tabFolders?.length && !isolated?.roots?.bar?.length && !isolated?.roots?.other?.length;
  result.ok=result.rowCount===result.expectedRowCount && result.defaultLibrary &&
    (singleWindow ? !result.secondLibrary : result.secondLibrary) && result.nestedFixture && result.isolated;
  return result;
}

function readPersistedFixture(profile, accountId, urls, options) {
  return inspectPersistedFixture(profile,accountId,urls,options).ok;
}

// One coherent reading from one owned shell, never the union of several
// windows, snapshots or potential links. Do not serialize UIA names or IDs.
const nestedKeys=['namedRegion','hasEdit','uniqueRegion','regionOnscreen','regionIntersects',
  'editVisible','moveVisible','descendantNamed','descendantButton','buttonOnscreen','buttonHasArea','buttonIntersects'];

function nestedEvidence(value) {
  if (!value || !nestedKeys.every(key=>typeof value[key]==='boolean')) return null;
  return Object.fromEntries(nestedKeys.map(key=>[key,value[key]]));
}
function nestedProven(value) {
  return Boolean(value && nestedKeys.every(key=>value[key]===true));
}

const NESTED_OBSERVER = String.raw`
function ReadNestedBookmark($window) {
  $ev=@{namedRegion=$false;hasEdit=$false;uniqueRegion=$false;regionOnscreen=$false;regionIntersects=$false;
    editVisible=$false;moveVisible=$false;descendantNamed=$false;descendantButton=$false;
    buttonOnscreen=$false;buttonHasArea=$false;buttonIntersects=$false}
  $bounds=$window.Current.BoundingRectangle
  $regionCount=0
  foreach($candidate in (Get-NamedChildren $window 'Reports')) {
    $ev.namedRegion=$true
    # The folder and summary text can share a name. Identify the body
    # by its own edit action; duplicate qualifying subtrees are ambiguous.
    $edit=@(Get-NamedChildren $candidate 'Edit folder Reports')
    if ($edit.Count -eq 0) { continue }
    $regionCount++
    if ($regionCount -gt 1) { $ev.uniqueRegion=$false; return $ev }
    $ev.hasEdit=$true; $ev.uniqueRegion=$true; $region=$candidate
    foreach($e in $edit) { if (!$e.Current.IsOffscreen) { $ev.editVisible=$true; break } }
  }
  if (!$ev.uniqueRegion) { return $ev }
  $ev.regionOnscreen=!$region.Current.IsOffscreen
  $ev.regionIntersects=$bounds.IntersectsWith($region.Current.BoundingRectangle)
  foreach($action in (Get-NamedChildren $region 'Move bookmark Alpha')) {
    if (!$action.Current.IsOffscreen) { $ev.moveVisible=$true; break }
  }
  $best=-1
  foreach($name in @('Alpha bookmarks.example','Alpha')) {
    foreach($link in (Get-NamedChildren $region $name)) {
      $ev.descendantNamed=$true
      $l=$link.Current
      # The bookmark's button contains similarly named static text. That
      # text, a sibling, or the action menu is not the bookmark button.
      if ($l.ControlType.ProgrammaticName -cne 'ControlType.Button') { continue }
      $ev.descendantButton=$true
      $on=!$l.IsOffscreen
      $area=$l.BoundingRectangle.Width -gt 0 -and $l.BoundingRectangle.Height -gt 0
      $intersects=$bounds.IntersectsWith($l.BoundingRectangle)
      $score=4*[int]$on + 2*[int]$area + [int]$intersects
      if ($score -gt $best) {
        $best=$score; $ev.buttonOnscreen=$on; $ev.buttonHasArea=$area; $ev.buttonIntersects=$intersects
      }
    }
  }
  return $ev
}
`;

const UIA = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$p=[Diagnostics.Process]::GetProcessById([int]$env:DEX_FIXTURE_PID)
$started=([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()
if ($p.MainModule.FileName -ine $env:DEX_FIXTURE_EXE -or [Math]::Abs($started-[long]$env:DEX_FIXTURE_STARTED) -gt 5000) { exit 2 }
$pidMatch=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty,$p.Id)
$roots=[System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,$pidMatch)
$requireNested=$env:DEX_FIXTURE_BOOKMARK_REQUIRE_NESTED -eq '1'
$expectedWindows=if ($env:DEX_FIXTURE_BOOKMARK_SINGLE -eq '1') { 1 } else { 2 }
function HasMarker($window,[string]$name) {
  $cond=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$name)
  foreach($found in $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,$cond)) {
    if (!$found.Current.IsOffscreen) { return $true }
  }
  return $false
}
$windows=@(foreach($w in $roots) {
  $c=$w.Current
  if ($c.ClassName -eq 'Chrome_WidgetWin_1' -and !$c.IsOffscreen -and
      $c.BoundingRectangle.Width -ge 100 -and $c.BoundingRectangle.Height -ge 100) { $w }
})
@{ phase='windows'; visible=$windows.Count } | ConvertTo-Json -Compress
function Get-NamedChildren($root,[string]$name) {
  $cond=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$name)
  foreach($node in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$cond)) { $node }
}
${NESTED_OBSERVER}
$nestedState=$null
$main=0; $other=0; $libraries=0; $nested=0
foreach($w in $windows) {
  $heading=HasMarker $w 'Bookmarks'
  $pinned=HasMarker $w 'Pinned link'
  $folder=HasMarker $w 'Travel'
  $empty=HasMarker $w 'Nothing pinned yet'
  if ($heading) { $libraries++ }
  if ($heading -and $pinned -and $folder -and !$empty) {
    $main++
    if ($requireNested -and $windows.Count -eq $expectedWindows) {
      $snapshot=ReadNestedBookmark $w
      if ($main -eq 1) { $nestedState=$snapshot } else { $nestedState=$null }
      if ($snapshot.Values -notcontains $false) { $nested++ }
    }
  }
  if ($heading -and $empty -and !$pinned -and !$folder) { $other++ }
}
$receipt=@{ phase='content'; visible=$windows.Count; libraries=$libraries; main=$main; isolated=$other }
if ($requireNested) { $receipt.nested=$nested; $receipt.nestedEvidence=$nestedState }
$receipt | ConvertTo-Json -Compress
`;

function observeOwnedWindows({ pid, executable, launchedAt, timeout, singleWindow, requireNested }) {
  if (process.platform!=='win32' || !Number.isInteger(pid)) return Promise.resolve(null);
  const ps=path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  return new Promise(resolve=>{
    execFile(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',UIA],{
      timeout, windowsHide:true, maxBuffer:8192,
      env:{...process.env,DEX_FIXTURE_PID:String(pid),DEX_FIXTURE_EXE:executable,
        DEX_FIXTURE_STARTED:String(launchedAt),DEX_FIXTURE_BOOKMARK_SINGLE:singleWindow?'1':'0',
        DEX_FIXTURE_BOOKMARK_REQUIRE_NESTED:requireNested?'1':'0'},
    },(error,stdout)=>{
      // A stalled accessibility subtree should not erase an already observed
      // process-owned window count. These are our fixed keys, not UI strings.
      const rows=String(stdout || '').split(/\r?\n/).flatMap(line=>{
        try { return [JSON.parse(line)]; } catch { return []; }
      });
      const isCount=n=>Number.isInteger(n)&&n>=0&&n<=16;
      const windows=rows.find(r=>r?.phase==='windows' && isCount(r.visible));
      const keys=['visible','libraries','main','isolated'];
      if (requireNested) keys.push('nested');
      const content=!error && rows.find(r=>r?.phase==='content' && keys.every(k=>isCount(r[k])));
      if(content && windows?.visible===content.visible) {
        const sample=Object.fromEntries(keys.map(k=>[k,content[k]]));
        if (requireNested) sample.nestedEvidence=nestedEvidence(content.nestedEvidence);
        return resolve(sample);
      }
      resolve(windows ? {visible:windows.visible,libraries:null,main:null,isolated:null,
        ...(requireNested?{nested:null}:{})} : null);
    });
  });
}

function bookmarkContentReady(counts, { singleWindow=false, requireNested=singleWindow } = {}) {
  const expected=singleWindow?1:2;
  return Boolean(counts && counts.visible===expected && counts.libraries===expected && counts.main===1 &&
    counts.isolated===expected-1 && (!requireNested || (counts.nested===1 && nestedProven(counts.nestedEvidence))));
}

async function nativeBookmarkRestart({ executable, profile, build, deadlineMs, singleWindow=false,
  requireNested=singleWindow, observe=observeOwnedWindows, assistedReveal=false }) {
  if(!path.isAbsolute(executable) || !path.isAbsolute(profile)) throw Error('Expected owned source executable and fixture path');
  const { NODE_OPTIONS: _preload, ELECTRON_RUN_AS_NODE: _node, ...env }=process.env;
  const start=performance.now(), launchedAt=Date.now();
  const child=spawn(executable,['.','--user-data-dir='+profile,'--gpu=off'],{
    cwd:build,env:{...env,DEX_AI_TEST:'1',DEX_E2E_STARTUP_TRACE:'1'},
    stdio:['ignore','pipe','pipe'],windowsHide:false,
  });
  const row={ outcome:'unobserved',firstShellMs:null,visibleWindowMs:null,proofMs:null,
    windows:null,observations:0,unavailableObservations:0,ownedChildStopped:false };
  let stopped=false;
  const completion=new Promise(resolve=>{
    child.once('exit',()=>{stopped=true;resolve(true);});
    child.once('error',()=>{stopped=true;resolve(false);});
  });
  for(const stream of [child.stdout,child.stderr]){
    readline.createInterface({input:stream,crlfDelay:Infinity}).on('line',line=>{
      if(row.firstShellMs===null && line.trim()==='[dex-startup] first shell ready')
        row.firstShellMs=Math.round(performance.now()-start);
    });
  }
  try{
    while(!stopped && performance.now()-start<deadlineMs){
      await sleep(245);
      if(stopped || row.firstShellMs===null) continue;
      const remaining=Math.floor(deadlineMs-(performance.now()-start));
      if(remaining<=0) break;
      const counts=await observe({pid:child.pid,executable,launchedAt,timeout:Math.min(remaining,6500),singleWindow,requireNested});
      if(!counts){row.unavailableObservations++;continue;}
      row.observations++;
      // Save the most informative completed observation, not raw UI names or handles.
      const score=sample=>sample.visible+sample.libraries+sample.main+sample.isolated+(sample.nested||0);
      const signal=sample=>Object.values(sample.nestedEvidence || {}).filter(v=>v===true).length;
      if (!row.windows || score(counts)>score(row.windows) ||
          (score(counts)===score(row.windows) && signal(counts)>signal(row.windows))) row.windows=counts;
      const expected=singleWindow?1:2;
      if(counts.visible===expected && row.visibleWindowMs===null) row.visibleWindowMs=Math.round(performance.now()-start);
      if(bookmarkContentReady(counts,{singleWindow,requireNested})){
        row.windows=counts; // the very observation that satisfied every requirement
        row.outcome='ready';
        row.proofMs=Math.round(performance.now()-start);
        break;
      }
    }
    if(row.outcome!=='ready'){
      row.outcome=stopped?'exit-before-proof':row.firstShellMs===null?'shell-timeout':
        row.observations===0?'native-observer-unavailable':'native-content-or-visibility-inconclusive';
    }
    // The passive assessment and its time budget are already complete.
    // This separate, one-shot witness can never replace the passive outcome.
    if (assistedReveal) row.assistedReveal=!stopped && shouldTryAssistedReveal(row)
      ? await observeAssistedReveal({pid:child.pid,executable,launchedAt})
      : {outcome:'not-applicable'};
  } finally {
    // Cleanup only, after the observation. The original app-written fixture
    // was already closed by app.quit() before this process was launched.
    if(!stopped && child.pid) child.kill();
    const timer=new AbortController();
    try { row.ownedChildStopped=await Promise.race([completion,sleep(8000,false,{signal:timer.signal})]); }
    finally { timer.abort(); }
    child.stdout.destroy(); child.stderr.destroy();
    if(!row.ownedChildStopped) child.unref();
  }
  return row;
}

module.exports={inspectPersistedFixture,readPersistedFixture,nativeBookmarkRestart,bookmarkContentReady,nestedEvidence,NESTED_OBSERVER};

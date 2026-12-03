'use strict';

// Opt-in diagnostic for the owned, independently seeded Windows fixture
// only. The passive observer and its gate never consume this receipt.
const path = require('node:path');
const { execFile } = require('node:child_process');
const TIMEOUT_MS = 4500;
const fields=['scrollAttempted','sameTarget','ancestry','onScreen','hasArea','inDocumentViewport','inWindow','inFolder','commonVisibleArea'];
const reportedOutcomes=new Set(['owned-target-unavailable','already-visible','unsupported','scroll-rejected',
  'target-changed','not-visible-at-recheck','visible-after-scroll']);

function shouldTryAssistedReveal(row) {
  const sample=row.windows, n=sample?.nestedEvidence;
  return row.outcome==='native-content-or-visibility-inconclusive' &&
    sample?.visible===2 && sample.libraries===2 && sample.main===1 && sample.isolated===1 && sample.nested===0 &&
    n?.namedRegion===true && n.hasEdit===true && n.uniqueRegion===true &&
    n.descendantNamed===true && n.descendantButton===true && n.buttonOnscreen===false;
}

function parseAssistedReveal(value) {
  if (value?.phase!=='assisted-bookmark' || !reportedOutcomes.has(value.outcome) ||
      !fields.every(k=>typeof value[k]==='boolean')) return null;
  if (value.outcome==='visible-after-scroll' && !fields.every(k=>value[k])) return null;
  return {outcome:value.outcome,...Object.fromEntries(fields.map(k=>[k,value[k]]))};
}

const ASSISTED_SEQUENCE = String.raw`
function Test-PositiveOverlap($boxes) {
  $left=$boxes[0].Left; $right=$boxes[0].Right
  $top=$boxes[0].Top; $bottom=$boxes[0].Bottom
  foreach($box in $boxes) {
    $left=[Math]::Max($left,$box.Left); $right=[Math]::Min($right,$box.Right)
    $top=[Math]::Max($top,$box.Top); $bottom=[Math]::Min($bottom,$box.Bottom)
  }
  return $right -gt $left -and $bottom -gt $top
}
function ObserveAssistedBookmark {
  $r=@{phase='assisted-bookmark';outcome='owned-target-unavailable';scrollAttempted=$false;
    sameTarget=$false;ancestry=$false;onScreen=$false;hasArea=$false;inDocumentViewport=$false;
    inWindow=$false;inFolder=$false;commonVisibleArea=$false}
  $before=Find-OwnedBookmarkTarget
  if ($null -eq $before) { return $r }
  if (!$before.button.Current.IsOffscreen) { $r.outcome='already-visible'; return $r }
  $pattern=Get-BookmarkScrollItem $before.button
  if ($null -eq $pattern) { $r.outcome='unsupported'; return $r }
  $r.scrollAttempted=$true
  try { Invoke-BookmarkScroll $pattern }
  catch { $r.outcome='scroll-rejected'; return $r }

  # One bounded recheck after the UIA provider can update layout; this is
  # neither a retry of the scroll operation nor a passive readiness measure.
  Wait-ForBookmarkLayout
  # Fresh ownership and ancestry, not the pre-scroll element's cached state.
  $after=Find-OwnedBookmarkTarget
  if ($null -eq $after -or !(Same-UiItem $before.window $after.window) -or
      !(Same-UiItem $before.region $after.region) -or !(Same-UiItem $before.button $after.button)) {
    $r.outcome='target-changed'
    return $r
  }
  $r.sameTarget=$true
  $viewport=Find-BookmarkViewport $after
  $r.ancestry=$null -ne $viewport
  $b=$after.button.Current
  $r.onScreen=!$b.IsOffscreen
  $r.hasArea=$b.BoundingRectangle.Width -gt 0 -and $b.BoundingRectangle.Height -gt 0
  $w=$after.window.Current.BoundingRectangle
  $region=$after.region.Current
  $r.inWindow=Test-PositiveOverlap @($w,$b.BoundingRectangle)
  $r.inFolder=!$region.IsOffscreen -and (Test-PositiveOverlap @($region.BoundingRectangle,$b.BoundingRectangle))
  if ($null -ne $viewport) {
    $v=$viewport.Current
    $r.inDocumentViewport=!$v.IsOffscreen -and (Test-PositiveOverlap @($v.BoundingRectangle,$b.BoundingRectangle))
    $r.commonVisibleArea=$r.inWindow -and $r.inFolder -and $r.inDocumentViewport -and
      (Test-PositiveOverlap @($w,$region.BoundingRectangle,$v.BoundingRectangle,$b.BoundingRectangle))
  }
  $r.outcome=if ($r.ancestry -and $r.onScreen -and $r.hasArea -and $r.commonVisibleArea) {
    'visible-after-scroll'
  } else { 'not-visible-at-recheck' }
  return $r
}
`;

const UIA = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
function Get-NamedItems($root,[string]$name) {
  $key=[System.Windows.Automation.AutomationElement]::NameProperty
  $condition=[System.Windows.Automation.PropertyCondition]::new($key,$name)
  foreach($item in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)) { $item }
}
function Has-OwnedItem($root,[string]$name,[int]$ownerId) {
  foreach($item in (Get-NamedItems $root $name)) {
    if ($item.Current.ProcessId -eq $ownerId) { return $true }
  }
  return $false
}
function Test-Button($item) {
  return $item.Current.ControlType.ProgrammaticName -ceq 'ControlType.Button'
}
function Find-OwnedBookmarkTarget {
  $p=[Diagnostics.Process]::GetProcessById([int]$env:DEX_FIXTURE_PID)
  $started=([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()
  if ($p.MainModule.FileName -ine $env:DEX_FIXTURE_EXE -or
      [Math]::Abs($started-[long]$env:DEX_FIXTURE_STARTED) -gt 5000) { return }
  $key=[System.Windows.Automation.AutomationElement]::ProcessIdProperty
  $condition=[System.Windows.Automation.PropertyCondition]::new($key,$p.Id)
  $roots=[System.Windows.Automation.AutomationElement]::RootElement.FindAll(
    [System.Windows.Automation.TreeScope]::Children,$condition)
  $windows=@(foreach($window in $roots) {
    $w=$window.Current
    if ($w.ClassName -eq 'Chrome_WidgetWin_1' -and !$w.IsOffscreen -and
        $w.BoundingRectangle.Width -ge 100 -and $w.BoundingRectangle.Height -ge 100) { $window }
  })
  if ($windows.Count -ne 2) { return }
  $primary=@(); $isolated=0
  foreach($window in $windows) {
    # ScrollIntoView may shift the top-of-Library cues out of the viewport.
    # They identify the document subtree; they don't prove on-screen content.
    if (!(Has-OwnedItem $window 'Bookmarks' $p.Id)) { continue }
    $pinned=Has-OwnedItem $window 'Pinned link' $p.Id
    $folder=Has-OwnedItem $window 'Travel' $p.Id
    $empty=Has-OwnedItem $window 'Nothing pinned yet' $p.Id
    if ($pinned -and $folder -and !$empty) { $primary+=@($window) }
    if (!$pinned -and !$folder -and $empty) { $isolated++ }
  }
  if ($primary.Count -ne 1 -or $isolated -ne 1) { return }
  $window=$primary[0]
  $regions=@(foreach($region in (Get-NamedItems $window 'Reports')) {
    if ($region.Current.ProcessId -ne $p.Id) { continue }
    $edits=@(Get-NamedItems $region 'Edit folder Reports' | Where-Object { Test-Button $_ })
    if ($edits.Count -eq 1) { $region }
  })
  if ($regions.Count -ne 1) { return }
  $region=$regions[0]
  $moves=@(Get-NamedItems $region 'Move bookmark Alpha' | Where-Object { Test-Button $_ })
  if ($moves.Count -ne 1) { return }
  $buttons=@(foreach($name in @('Alpha bookmarks.example','Alpha')) {
    foreach($item in (Get-NamedItems $region $name)) {
      if ($item.Current.ProcessId -eq $p.Id -and (Test-Button $item)) { $item }
    }
  })
  if ($buttons.Count -ne 1) { return }
  $target=@{window=$window;region=$region;button=$buttons[0]}
  # Check there is a real document ancestry before permitting any write.
  if ($null -eq (Find-BookmarkViewport $target)) { return }
  return $target
}
function Same-UiItem($a,$b) {
  return [System.Windows.Automation.Automation]::Compare($a,$b)
}
function Find-BookmarkViewport($target) {
  $walker=[System.Windows.Automation.TreeWalker]::RawViewWalker
  $node=$target.button
  $inRegion=$false; $doc=$null
  for ($i=0; $i -lt 32; $i++) {
    $node=$walker.GetParent($node)
    if ($null -eq $node) { return }
    if (Same-UiItem $node $target.region) { $inRegion=$true }
    if (Same-UiItem $node $target.window) {
      if ($inRegion) { return $doc }
      return
    }
    if ($inRegion -and $null -eq $doc -and $node.Current.ControlType.ProgrammaticName -ceq 'ControlType.Document') {
      $doc=$node
    }
  }
}
function Get-BookmarkScrollItem($button) {
  $pattern=$null
  if ($button.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern,[ref]$pattern)) {
    return $pattern
  }
}
function Invoke-BookmarkScroll($pattern) {
  # No InvokePattern, SetFocus, keyboard input or activation.
  $pattern.ScrollIntoView()
}
function Wait-ForBookmarkLayout { Start-Sleep -Milliseconds 120 }
${ASSISTED_SEQUENCE}
ObserveAssistedBookmark | ConvertTo-Json -Compress
`;

function observeAssistedReveal({ pid, executable, launchedAt }) {
  if (process.platform!=='win32' || !Number.isInteger(pid)) return Promise.resolve({outcome:'observer-unavailable'});
  const ps=path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  return new Promise(resolve=>{
    execFile(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',UIA],{
      timeout:TIMEOUT_MS, windowsHide:true, maxBuffer:4096,
      env:{...process.env,DEX_FIXTURE_PID:String(pid),DEX_FIXTURE_EXE:executable,DEX_FIXTURE_STARTED:String(launchedAt)},
    },(error,stdout)=>{
      if (error) return resolve({outcome:error.killed ? 'observer-timeout' : 'observer-unavailable'});
      try {
        resolve(parseAssistedReveal(JSON.parse(stdout)) || {outcome:'observer-unavailable'});
      } catch { resolve({outcome:'observer-unavailable'}); }
    });
  });
}

module.exports={shouldTryAssistedReveal,parseAssistedReveal,observeAssistedReveal,ASSISTED_SEQUENCE};

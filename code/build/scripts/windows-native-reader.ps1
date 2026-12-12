# Disposable source-Electron UI Automation control. No global input or screen capture.
$ErrorActionPreference = 'Stop'
$stage = 'uia-setup-unavailable'
function Signal([string]$name) {
  @{ phase=$name } | ConvertTo-Json -Compress
}
try {
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
  $stage = 'ownership-unavailable'
  $targetProcess = [Diagnostics.Process]::GetProcessById([int]$env:DEX_READER_PID)
  $null = $targetProcess.Handle
  function Owned {
    !$targetProcess.HasExited -and $targetProcess.MainModule.FileName -ieq $env:DEX_READER_EXE -and
      [Math]::Abs(([DateTimeOffset]$targetProcess.StartTime).ToUnixTimeMilliseconds()-[long]$env:DEX_READER_STARTED) -le 5000
  }
  if (!(Owned)) { Signal 'ownership-unavailable'; return }
  $pidMatch=[System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::ProcessIdProperty,$targetProcess.Id)
  $budget=[Diagnostics.Stopwatch]::StartNew()
  function Find-VisibleWindow {
    if (!(Owned)) { return $null }
    $found=[System.Windows.Automation.AutomationElement]::RootElement.FindAll(
      [System.Windows.Automation.TreeScope]::Children,$pidMatch)
    $visible=@(foreach ($item in $found) {
      $c=$item.Current
      if ($c.ClassName -eq 'Chrome_WidgetWin_1' -and !$c.IsOffscreen -and
          $c.BoundingRectangle.Width -ge 100 -and $c.BoundingRectangle.Height -ge 100) { $item }
    })
    if ($visible.Count -eq 1) { return $visible[0] }
    return $null
  }
  function Visible-Named($root,[string[]]$names,[string]$kind='') {
    if ($null -eq $root) { return $null }
    foreach ($name in $names) {
      $condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$name)
      foreach($match in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)) {
        $p=$match.Current
        if ($p.IsOffscreen -or $p.BoundingRectangle.Width -le 0 -or $p.BoundingRectangle.Height -le 0) { continue }
        if ($kind -ne '' -and $p.ControlType.ProgrammaticName -ne ('ControlType.'+$kind)) { continue }
        return $match
      }
    }
    return $null
  }
  function Wait-Visible([string[]]$names,[string]$kind='') {
    while ($budget.ElapsedMilliseconds -lt 28000) {
      $entry=Visible-Named (Find-VisibleWindow) $names $kind
      if ($null -ne $entry) { return $entry }
      Start-Sleep -Milliseconds 180
    }
    return $null
  }
  function Invoke-Scoped($entry) {
    if ($null -eq $entry -or !(Owned) -or $entry.Current.IsOffscreen -or !$entry.Current.IsEnabled) { return $false }
    $action=$null
    if (!$entry.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$action)) { return $false }
    # The matched element came from the exact process-owned window subtree.
    $action.Invoke()
    return $true
  }
  $stage='article-not-observed'
  $title=Wait-Visible @('Reading field notes')
  if ($null -eq $title) { Signal $stage; return }
  Signal 'source-title-visible'
  $articleText='The paper sample contains clear reading text, with a footpath between distant hills and a row of Victorian snow gums.'
  if ($null -eq (Wait-Visible @($articleText))) { Signal $stage; return }
  Signal 'source-excerpt-visible'
  $stage='menu-action-unavailable'
  $menu=Wait-Visible @('Open menu') 'Button'
  if (!(Invoke-Scoped $menu)) { Signal $stage; return }
  Signal 'menu-open-invoked'
  $stage='reader-action-unavailable'
  $reader=Wait-Visible @('Reader view','Reader view F9') 'MenuItem'
  if (!(Invoke-Scoped $reader)) { Signal $stage; return }
  Signal 'reader-invoked'
  $stage='reader-content-not-observed'
  if ($null -eq (Wait-Visible @('Open original article') 'Hyperlink') -or
      $null -eq (Wait-Visible @('Reading field notes')) -or $null -eq (Wait-Visible @($articleText))) { Signal $stage; return }
  Signal 'reader-content-visible'
  $stage='reader-appearance-not-observed'
  $theme=Wait-Visible @('Theme') 'ComboBox'
  if ($null -eq $theme -or !$theme.Current.IsEnabled) { Signal $stage; return }
  Signal 'reader-theme-enabled'
  try {
    $selected=$null; $value=$null
    $defaultObserved=$false
    if ($theme.TryGetCurrentPattern([System.Windows.Automation.SelectionPattern]::Pattern,[ref]$selected)) {
      $names=@($selected.Current.GetSelection() | ForEach-Object { $_.Current.Name })
      $defaultObserved=$names -contains 'System at launch'
    }
    if (!$defaultObserved -and $theme.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$value)) {
      $defaultObserved=$value.Current.Value -eq 'System at launch'
    }
    if ($defaultObserved) { Signal 'reader-default-theme-observed' }
  } catch { } # Optional witness; not all Windows UIA providers publish it.
  Signal 'complete'
} catch { Signal $stage }
finally {
  if ($null -ne $targetProcess) { $targetProcess.Dispose() }
}

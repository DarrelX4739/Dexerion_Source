[CmdletBinding()]
param(
  [ValidateSet('Supervisor','Sentinel','Probe','ReceiptSelfTest')] [string]$Mode = 'Supervisor',
  [ValidatePattern('^[a-f0-9]{32}$')] [string]$Nonce,
  [ValidateRange(1,2147483647)] [int]$SentinelPid
)
$ErrorActionPreference = 'Stop'
$pass = 'DEX_WIN_HOST_PREFLIGHT PASS'
$allowedHolds = @(
  'host','desktop','uia','witness','timeout','cleanup','worker','worker-temp',
  'spawn-sentinel','spawn-probe','worker-handle','worker-wait','stdout-read',
  'stdout-empty','stdout-size','stdout-shape','worker-exit-missing','worker-exit-mismatch',
  'worker-exit-other','child-arguments','child-apartment','witness-register',
  'witness-child','witness-event','uia-root','uia-button','uia-invoke','uia-ack'
)
$allowedPhases = @(
  'probe-entry','probe-host-ok','probe-desktop-ok','probe-sta-ok',
  'witness-register','witness-child','witness-event','witness-ok',
  'uia-root','uia-button','uia-invoke','uia-ack','probe-complete','no-marker','marker-cap'
)
function Mark([string]$stage) {
  if ($Mode -eq 'Probe' -and $allowedPhases -ccontains $stage) {
    [Console]::Error.WriteLine('DEX_WIN_HOST_STAGE ' + $stage)
  }
}
function Receipt-Reason($code, [string]$line) {
  if ($null -eq $code) { return 'worker-exit-missing' }
  $line = $line.Trim()
  if (!$line) { return 'stdout-empty' }
  if ($line -ceq $pass) {
    if ($code -eq 0) { return '' }
    return 'worker-exit-mismatch'
  }
  if ($line -cmatch '^DEX_WIN_HOST_PREFLIGHT HOLD ([a-z-]+)$' -and $allowedHolds -ccontains $Matches[1]) {
    if ($code -eq 2) { return $Matches[1] }
    return 'worker-exit-mismatch'
  }
  if ($code -ne 0 -and $code -ne 2) { return 'worker-exit-other' }
  return 'stdout-shape'
}
function Marker-Phase([string]$text) {
  $last = 'no-marker'
  foreach ($line in $text -split '\r?\n') {
    if ($line -cmatch '^DEX_WIN_HOST_STAGE ([a-z-]+)$' -and $allowedPhases -ccontains $Matches[1] -and
        $Matches[1] -cnotin @('no-marker','marker-cap')) { $last = $Matches[1] }
  }
  return $last
}
function Result([string]$reason, [string]$phase) {
  if (!$reason) { [Console]::WriteLine($pass); exit 0 }
  if ($allowedHolds -cnotcontains $reason) { $reason = 'worker' }
  $suffix = if ($Mode -eq 'Supervisor' -and $allowedPhases -ccontains $phase) { ' phase=' + $phase } else { '' }
  [Console]::WriteLine("DEX_WIN_HOST_PREFLIGHT HOLD ${reason}${suffix}"); exit 2
}
function Host-IsEligible {
  return $env:GITHUB_ACTIONS -ceq 'true' -and $env:RUNNER_ENVIRONMENT -ceq 'github-hosted' -and
    $env:RUNNER_OS -ceq 'Windows' -and $env:RUNNER_ARCH -ceq 'X64' -and
    $env:ImageOS -cin @('win25','win25-vs2026') -and [Environment]::Is64BitProcess
}
function Desktop-IsEligible {
  if (![Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -le 0) { return $false }
  if (!('DexFinishDesktop' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class DexFinishDesktop {
  [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
  [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint id);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="GetUserObjectInformationW")]
  static extern bool GetUserObjectInformation(IntPtr h, int idx, StringBuilder output, uint bytes, out uint needed);
  [DllImport("wtsapi32.dll", CharSet=CharSet.Unicode, EntryPoint="WTSQuerySessionInformationW")]
  static extern bool WTSQuerySessionInformation(IntPtr server, int session, int kind, out IntPtr buf, out int length);
  [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr memory);
  static bool Named(IntPtr h, string name) {
    var output = new StringBuilder(64); uint needed;
    return h != IntPtr.Zero && GetUserObjectInformation(h, 2, output, 128, out needed) &&
      String.Equals(output.ToString(), name, StringComparison.OrdinalIgnoreCase);
  }
  public static bool Qualified(int session) {
    IntPtr state = IntPtr.Zero;
    try {
      int bytes;
      if (!WTSQuerySessionInformation(IntPtr.Zero, session, 8, out state, out bytes) ||
          state == IntPtr.Zero || bytes < 4 || Marshal.ReadInt32(state) != 0) return false;
    } finally { if (state != IntPtr.Zero) WTSFreeMemory(state); }
    if (!Named(GetProcessWindowStation(), "WinSta0") || !Named(GetThreadDesktop(GetCurrentThreadId()), "Default")) return false;
    IntPtr input = OpenInputDesktop(0, false, 1);
    if (input == IntPtr.Zero) return false;
    try { return Named(input, "Default"); } finally { CloseDesktop(input); }
  }
}
'@
  }
  return [DexFinishDesktop]::Qualified([Diagnostics.Process]::GetCurrentProcess().SessionId)
}
function Stop-OwnedProcess($owned) {
  if ($null -ne $owned -and !$owned.HasExited) { $owned.Kill(); if (!$owned.WaitForExit(3000)) { throw 'cleanup' } }
}

if ($Mode -eq 'ReceiptSelfTest') {
  $cases = @(
    @{ code=0; line=$pass; expected='' },
    @{ code=2; line='DEX_WIN_HOST_PREFLIGHT HOLD witness-event'; expected='witness-event' },
    @{ code=1; line=$pass; expected='worker-exit-mismatch' },
    @{ code=0; line='DEX_WIN_HOST_PREFLIGHT HOLD uia-ack'; expected='worker-exit-mismatch' },
    @{ code=$null; line=$pass; expected='worker-exit-missing' },
    @{ code=2; line=''; expected='stdout-empty' },
    @{ code=2; line='arbitrary text'; expected='stdout-shape' },
    @{ code=3; line='arbitrary text'; expected='worker-exit-other' }
  )
  foreach ($case in $cases) {
    if ((Receipt-Reason $case.code $case.line) -cne $case.expected) { exit 2 }
  }
  if ((Marker-Phase "arbitrary text") -cne 'no-marker') { exit 2 }
  $nl = [Environment]::NewLine
  $fixture = 'DEX_WIN_HOST_STAGE probe-entry' + $nl + 'DEX_WIN_HOST_STAGE witness-event' + $nl + 'DEX_WIN_HOST_STAGE not-allowed' + $nl + 'untrusted content'
  if ((Marker-Phase $fixture) -cne 'witness-event') { exit 2 }
  [Console]::WriteLine('DEX_WIN_HOST_PREFLIGHT_RECEIPT_SELFTEST PASS'); exit 0
}

Mark 'probe-entry'
if (!(Host-IsEligible)) { Result 'host' }
Mark 'probe-host-ok'
try { if (!(Desktop-IsEligible)) { Result 'desktop' } } catch { Result 'desktop' }
Mark 'probe-desktop-ok'

if ($Mode -ne 'Supervisor') {
  if (!$Nonce -or ($Mode -eq 'Probe' -and !$SentinelPid)) { Result 'child-arguments' }
  if ([Threading.Thread]::CurrentThread.GetApartmentState() -ne [Threading.ApartmentState]::STA) { Result 'child-apartment' }
}
Mark 'probe-sta-ok'

if ($Mode -eq 'Sentinel') {
  try {
    Add-Type -AssemblyName PresentationFramework
    $window = [Windows.Window]::new()
    $window.Title = 'Dex CI preflight ' + $Nonce
    $window.Width = 320; $window.Height = 120
    $button = [Windows.Controls.Button]::new()
    $button.Content = 'Acknowledge preflight'
    [Windows.Automation.AutomationProperties]::SetAutomationId($button, 'DexCiPreflightProbeButton')
    $button.Add_Click({ $window.Title = 'Dex CI preflight ack ' + $Nonce })
    $window.Content = $button
    $timer = [Windows.Threading.DispatcherTimer]::new()
    $timer.Interval = [TimeSpan]::FromSeconds(22)
    $timer.Add_Tick({ $timer.Stop(); $window.Close() })
    try { $timer.Start(); [void]$window.ShowDialog() } finally { $timer.Stop() }
    exit 0
  } catch { Result 'uia' }
}

if ($Mode -eq 'Probe') {
  $reason = 'witness-register'
  $watch = 'DexCiProbe-' + $Nonce
  $child = $null
  try {
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    $query = "SELECT * FROM Win32_ProcessStartTrace WHERE ProcessName = 'cmd.exe' AND ParentProcessID = $PID AND SessionID = $session"
    Mark 'witness-register'
    Register-CimIndicationEvent -Namespace root/cimv2 -Query $query -SourceIdentifier $watch | Out-Null
    $reason = 'witness-child'; Mark 'witness-child'
    $child = Start-Process -PassThru -WindowStyle Hidden -FilePath (Join-Path $env:WINDIR 'System32\cmd.exe') -ArgumentList '/d /c exit 0'
    [void]$child.Handle
    if (!$child.WaitForExit(2500) -or $child.ExitCode -ne 0) { throw 'witness' }
    $reason = 'witness-event'; Mark 'witness-event'
    $event = Wait-Event -SourceIdentifier $watch -Timeout 5
    $start = if ($null -ne $event) { $event.SourceEventArgs.NewEvent }
    if ($null -eq $start -or $start.ProcessID -ne $child.Id -or
        $start.ParentProcessID -ne $PID -or $start.SessionID -ne $session) { throw 'witness' }

    Mark 'witness-ok'
    $reason = 'desktop'
    if (!(Desktop-IsEligible)) { throw 'desktop' }
    $reason = 'uia-root'; Mark 'uia-root'
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    $target = [Diagnostics.Process]::GetProcessById($SentinelPid)
    if ($target.SessionId -ne $session) { throw 'uia' }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $handle = [IntPtr]::Zero
    while ($clock.ElapsedMilliseconds -lt 5500) {
      $target.Refresh()
      if ($target.HasExited) { throw 'uia' }
      $handle = $target.MainWindowHandle
      if ($handle -ne [IntPtr]::Zero) { break }
      Start-Sleep -Milliseconds 100
    }
    if ($handle -eq [IntPtr]::Zero) { throw 'uia' }
    $root = [Windows.Automation.AutomationElement]::FromHandle($handle)
    if ($root.Current.ProcessId -ne $SentinelPid -or
        $root.Current.Name -cne ('Dex CI preflight ' + $Nonce)) { throw 'uia' }
    $reason = 'uia-button'; Mark 'uia-button'
    $condition = [Windows.Automation.PropertyCondition]::new(
      [Windows.Automation.AutomationElement]::AutomationIdProperty, 'DexCiPreflightProbeButton')
    $matches = $root.FindAll([Windows.Automation.TreeScope]::Descendants, $condition)
    if ($matches.Count -ne 1 -or $matches[0].Current.ProcessId -ne $SentinelPid -or
        !$matches[0].Current.IsEnabled -or
        $matches[0].Current.ControlType -ne [Windows.Automation.ControlType]::Button) { throw 'uia' }
    $invoke = $matches[0].GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
    $reason = 'uia-invoke'; Mark 'uia-invoke'
    $invoke.Invoke()
    $reason = 'uia-ack'; Mark 'uia-ack'
    $clock.Restart()
    while ($clock.ElapsedMilliseconds -lt 2000 -and
           $root.Current.Name -cne ('Dex CI preflight ack ' + $Nonce)) { Start-Sleep -Milliseconds 50 }
    $target.Refresh()
    if ($target.HasExited -or $target.MainWindowHandle -ne $handle -or
        $root.Current.ProcessId -ne $SentinelPid -or
        $root.Current.Name -cne ('Dex CI preflight ack ' + $Nonce)) { throw 'uia' }
    Mark 'probe-complete'
    $reason = $null
  } catch {
    # Keep only the current stage; provider errors may include local details.
  } finally {
    try {
      Unregister-Event -SourceIdentifier $watch -ErrorAction SilentlyContinue
      Remove-Event -SourceIdentifier $watch -ErrorAction SilentlyContinue
      Stop-OwnedProcess $child
    } catch { $reason = 'cleanup' }
  }
  Result $reason
}

$reason = 'worker-temp'
$phase = 'no-marker'
$ownedWindow = $null; $ownedWorker = $null; $madeDir = $false
$dir = $null; $logs = @()
try {
  $id = [Guid]::NewGuid().ToString('N')
  $dir = Join-Path $env:RUNNER_TEMP ('dex-ci-preflight-' + $id)
  New-Item -Path $dir -ItemType Directory | Out-Null
  $madeDir = $true
  $logs = @('window-out','window-err','worker-out','worker-err' | ForEach-Object { Join-Path $dir $_ })
  $shell = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $quotedScript = '"' + $PSCommandPath + '"'
  $argsBase = '-NoLogo -NoProfile -NonInteractive -Sta -File ' + $quotedScript + ' -Nonce ' + $id
  $reason = 'spawn-sentinel'
  $ownedWindow = Start-Process $shell -PassThru -ArgumentList ($argsBase + ' -Mode Sentinel') -RedirectStandardOutput $logs[0] -RedirectStandardError $logs[1]
  $reason = 'spawn-probe'
  $ownedWorker = Start-Process $shell -PassThru -ArgumentList ($argsBase + ' -Mode Probe -SentinelPid ' + $ownedWindow.Id) -RedirectStandardOutput $logs[2] -RedirectStandardError $logs[3]
  $reason = 'worker-handle'
  [void]$ownedWorker.Handle
  $reason = 'worker-wait'
  if (!$ownedWorker.WaitForExit(26000)) { $reason = 'timeout' }
  else {
    $reason = 'worker-exit-missing'
    $exitCode = $ownedWorker.ExitCode
    $reason = 'stdout-read'
    if ((Get-Item -LiteralPath $logs[2]).Length -gt 256) { $reason = 'stdout-size' }
    else { $reason = Receipt-Reason $exitCode ([IO.File]::ReadAllText($logs[2])) }
  }
} catch {
  # Never pass or display raw subprocess output on a fixture fault.
} finally {
  foreach ($owned in @($ownedWorker,$ownedWindow)) {
    try { Stop-OwnedProcess $owned; if ($null -ne $owned) { $owned.Dispose() } } catch { $reason = 'cleanup' }
  }
  if ($madeDir) {
    try {
      if ($logs.Count -eq 4 -and [IO.File]::Exists($logs[3])) {
        if ((Get-Item -LiteralPath $logs[3]).Length -le 4096) { $phase = Marker-Phase ([IO.File]::ReadAllText($logs[3])) }
        else { $phase = 'marker-cap' }
      }
    } catch { $phase = 'no-marker' }
    try {
      foreach ($file in $logs) { if ([IO.File]::Exists($file)) { [IO.File]::Delete($file) } }
      [IO.Directory]::Delete($dir, $false)
    } catch { $reason = 'cleanup' }
  }
}
Result $reason $phase

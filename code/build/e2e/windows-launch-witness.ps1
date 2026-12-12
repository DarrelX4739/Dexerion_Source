# Passive diagnostic for an Electron process launched by this test worker.
$ErrorActionPreference = 'Stop'
function Mark-WitnessPhase([string]$name) {
  if ($env:DEX_WITNESS_PHASES -eq '1') { [Console]::Error.WriteLine('dex-witness-phase:' + $name) }
}
Mark-WitnessPhase 'script-begin'
try {
  $stage = 'lookup'
  $parent = [int]$env:DEX_WITNESS_PARENT
  $started = [long]$env:DEX_WITNESS_START
  $exe = $env:DEX_WITNESS_EXE
  $profile = $env:DEX_WITNESS_PROFILE
  $switch = [regex]::Escape('--user-data-dir=' + $profile)
  $value = [regex]::Escape($profile)
  $pattern = '(?:^|\s)(?:"' + $switch + '"|' + $switch + '|--user-data-dir="' + $value + '")(?=\s|$)'
  function Find-ScopedElectron([int]$parentId, [bool]$allowShell) {
    $childFilter = if ($allowShell) { "(Name='electron.exe' OR Name='cmd.exe')" } else { "Name='electron.exe'" }
    $direct = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$parentId AND $childFilter" -OperationTimeoutSec 3 |
      Where-Object { $_.CommandLine -match $pattern -and $_.CreationDate -and
        ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() -ge $started })
    foreach ($child in $direct) {
      if ($child.ExecutablePath -ieq $exe -and $child.CommandLine -notmatch '(?:^|\s)"?--type(?:=|\s)') {
        $child
      } elseif ($allowShell -and $child.ExecutablePath -ieq $env:DEX_WITNESS_CMD -and
          $child.CommandLine.IndexOf($exe,[StringComparison]::OrdinalIgnoreCase) -ge 0) {
        # Locked Playwright on Windows uses cmd.exe to launch Electron. Allow
        # exactly that one verified intermediate, never arbitrary descendants.
        Find-ScopedElectron ([int]$child.ProcessId) $false
      }
    }
  }
  Mark-WitnessPhase 'lookup-begin'
  $items = @(Find-ScopedElectron $parent $true)
  Mark-WitnessPhase 'lookup-end'
  if ($items.Count -ne 1) {
    @{ outcome = $(if ($items.Count -eq 0) { 'child-not-observed' } else { 'child-ambiguous' }) } | ConvertTo-Json -Compress
    return
  }
  $stage = 'ownership'
  $owned = [Diagnostics.Process]::GetProcessById([int]$items[0].ProcessId)
  try {
    $null = $owned.Handle # Hold this process object through enumeration.
    if ($owned.HasExited -or $owned.MainModule.FileName -ine $exe -or
        ([DateTimeOffset]$owned.StartTime).ToUnixTimeMilliseconds() -lt $started) {
      '{"outcome":"child-changed"}'
      return
    }
    $stage = 'interop'
    Mark-WitnessPhase 'interop-begin'
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class DexLaunchWitness {
  private delegate bool Visit(IntPtr hwnd, IntPtr unused);
  [StructLayout(LayoutKind.Sequential)]
  private struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] private static extern bool EnumWindows(Visit cb, IntPtr unused);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr hwnd, uint command);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder buf, int size);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
  public static int[] Count(uint expectedPid) {
    int[] counts = new int[5]; // roots, visible style, minimized, nonempty rect, all three display predicates
    bool enumerated = EnumWindows((hwnd, unused) => {
      uint pid;
      if (GetWindowThreadProcessId(hwnd, out pid)==0 || pid!=expectedPid || GetWindow(hwnd, 4)!=IntPtr.Zero) return true;
      var cls = new StringBuilder(64);
      if (GetClassName(hwnd, cls, cls.Capacity)==0 || cls.ToString()!="Chrome_WidgetWin_1") return true;
      counts[0]++;
      bool visible=IsWindowVisible(hwnd), minimized=IsIconic(hwnd);
      Rect rect;
      bool nonempty=GetWindowRect(hwnd, out rect) && rect.Left<rect.Right && rect.Top<rect.Bottom;
      if (visible) counts[1]++;
      if (minimized) counts[2]++;
      if (nonempty) counts[3]++;
      if (visible && !minimized && nonempty) counts[4]++;
      return true;
    }, IntPtr.Zero);
    return enumerated ? counts : null;
  }
}
'@
    Mark-WitnessPhase 'interop-end'
    if ($owned.HasExited) { '{"outcome":"child-changed"}'; return }
    $stage = 'enumeration'
    $counts = [DexLaunchWitness]::Count([uint32]$owned.Id)
    Mark-WitnessPhase 'enumeration-end'
    $sampled = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $started
    if ($owned.HasExited) { '{"outcome":"child-changed"}'; return }
    if ($null -eq $counts) { '{"outcome":"enum-unavailable"}'; return }
    @{ outcome='sampled'; sampledMs=$sampled; roots=$counts[0]; visible=$counts[1]; minimized=$counts[2];
      nonempty=$counts[3]; displayCandidates=$counts[4] } | ConvertTo-Json -Compress
  } finally { $owned.Dispose() }
} catch { @{ outcome='script-failure'; stage=$stage } | ConvertTo-Json -Compress }

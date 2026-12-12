param([int]$X, [int]$Y)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DexerionTaskbarReadback {
  [StructLayout(LayoutKind.Sequential)]
  public struct Point { public int X; public int Y; }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)]
  public static extern IntPtr FindWindow(string className,string windowName);
  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")]
  public static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")]
  public static extern IntPtr GetAncestor(IntPtr window,uint flags);
}
'@
$t = [DexerionTaskbarReadback]::FindWindow('Shell_TrayWnd', $null)
if ($t -eq [IntPtr]::Zero -or ![DexerionTaskbarReadback]::IsWindowVisible($t)) { exit 2 }
$p = New-Object 'DexerionTaskbarReadback+Point'
$p.X = $X; $p.Y = $Y
$h = [DexerionTaskbarReadback]::WindowFromPoint($p)
$root = [DexerionTaskbarReadback]::GetAncestor($h, 2)
if ($h -eq $t -or $root -eq $t) { Write-Output 'TASKBAR_HIT'; exit 0 }
Write-Output 'TASKBAR_NOT_HIT'
exit 1

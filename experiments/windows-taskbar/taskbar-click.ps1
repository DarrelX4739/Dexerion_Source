$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class P {
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct Mouse {
    public int x,y; public uint data,flags,time; public UIntPtr extra;
  }
  [StructLayout(LayoutKind.Sequential)] public struct Input { public uint type; public Mouse mouse; }
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr n);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr w);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr w,out uint p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr w);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr w);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr w,out Rect r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr w,ref Point p);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr w,uint flag);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] static extern uint SendInput(uint n,Input[] v,int size);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr w,uint key,out uint v,uint sz);
  public static bool SendClick() {
    var d=new Input[2]; d[0].mouse.flags=2; d[1].mouse.flags=4;
    return IntPtr.Size==8 && Marshal.SizeOf(typeof(Input))==40 && SendInput(2,d,40)==2;
  }
}
'@
$w=[IntPtr]::new([long]$env:DEX_TASKBAR_CLICK_HWND)
$wanted=[uint32]$env:DEX_TASKBAR_CLICK_PID
function Owned {
  [uint32]$owner=0
  [uint32]$cloak=1
  $tid=[P]::GetWindowThreadProcessId($w,[ref]$owner)
  return ($tid -gt 0 -and $owner -eq $wanted -and [P]::GetForegroundWindow() -eq $w -and
    [P]::IsWindowVisible($w) -and ![P]::IsIconic($w) -and [P]::GetDpiForWindow($w) -eq 96 -and
    [P]::DwmGetWindowAttribute($w,14,[ref]$cloak,4) -eq 0 -and $cloak -eq 0)
}
$prior=[P]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
if ($prior -eq [IntPtr]::Zero) { exit 2 }
try {
  $process=[Diagnostics.Process]::GetProcessById([int]$wanted)
  try {
    $null=$process.Handle
    if ($process.HasExited -or ![StringComparer]::OrdinalIgnoreCase.Equals(
       $process.MainModule.FileName,$env:DEX_TASKBAR_CLICK_IMAGE) -or !(Owned)) { exit 2 }
    if ($env:DEX_TASKBAR_CLICK_ACTION -ne 'check') {
      $r=[P+Rect]::new();$xy=[P+Point]::new()
      $xy.X=[int]$env:DEX_TASKBAR_CLICK_X;$xy.Y=[int]$env:DEX_TASKBAR_CLICK_Y
      if (![P]::GetClientRect($w,[ref]$r) -or $xy.X -lt 0 -or $xy.Y -lt 0 -or
           $xy.X -ge $r.R -or $xy.Y -ge $r.B -or ![P]::ClientToScreen($w,[ref]$xy) -or
           [P]::GetAncestor([P]::WindowFromPoint($xy),2) -ne $w -or
           ![P]::SetCursorPos($xy.X,$xy.Y) -or !(Owned) -or
           [P]::GetAncestor([P]::WindowFromPoint($xy),2) -ne $w -or ![P]::SendClick()) { exit 2 }
    }
    [Console]::WriteLine('owned')
  } finally { $process.Dispose() }
} finally { $null=[P]::SetThreadDpiAwarenessContext($prior) }

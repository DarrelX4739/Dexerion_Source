'use strict';

// Exactly one harmless test key in a verified disposable desktop window.
// No refocus, renderer-selected dispatch, clipboard or workflow dependency.
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const notObserved = reason => ({ status: 'NOT_OBSERVED', reason });
const windowsSource = String.raw`
$ErrorActionPreference = 'Stop'
try {
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DexOwnedForeground {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint id);
}
"@
Add-Type -AssemblyName System.Windows.Forms
} catch { [Console]::Write('NOT_OBSERVED: Windows foreground witness prerequisites unavailable'); exit }
function Verify-Owner {
  $hwnd = [DexOwnedForeground]::GetForegroundWindow()
  [uint32] $owner = 0
  if ($hwnd -eq [IntPtr]::Zero -or $hwnd.ToInt64().ToString() -ne 'DEX_EXPECTED_HANDLE') { return $false }
  [void][DexOwnedForeground]::GetWindowThreadProcessId($hwnd, [ref]$owner)
  return $owner -eq DEX_EXPECTED_PID -and [DexOwnedForeground]::GetForegroundWindow() -eq $hwnd
}
if (-not (Verify-Owner)) { [Console]::Write('NOT_OBSERVED: foreground HWND or PID did not match'); exit }
[System.Windows.Forms.SendKeys]::SendWait('z')
if (-not (Verify-Owner)) { throw 'foreground changed after the attempted letter; witness inconclusive' }
[Console]::Write('SENT')
`;
const linuxSource = String.raw`
import ctypes as c
import os, re, subprocess, sys
expected_window, expected_pid = map(int, sys.argv[1:3])
def skip(reason):
    print('NOT_OBSERVED: '+reason); sys.exit(0)
if not os.environ.get('DISPLAY'): skip('no X11 display')
def xprop(*a):
    try: return subprocess.check_output(['xprop',*a],text=True,stderr=subprocess.DEVNULL,timeout=1).strip()
    except (FileNotFoundError,subprocess.SubprocessError): return ''
def matches():
    root = xprop('-root','_NET_ACTIVE_WINDOW')
    found = re.search(r'window id # (0x[0-9a-fA-F]+)$',root)
    if not found or int(found[1],16)!=expected_window: return False
    owner = xprop('-id',found[1],'_NET_WM_PID')
    return bool(re.fullmatch(r'_NET_WM_PID\(CARDINAL\) = '+str(expected_pid),owner))
if not matches(): skip('foreground XID/PID could not be verified with xprop')
try:
    x11, xt = c.CDLL('libX11.so.6'), c.CDLL('libXtst.so.6')
except OSError: skip('preinstalled X11/XTEST libraries unavailable')
ptr,intp = c.c_void_p,c.POINTER(c.c_int)
def bind(lib,name,r,*args):
    fn=getattr(lib,name); fn.restype=r; fn.argtypes=args; return fn
open_display=bind(x11,'XOpenDisplay',ptr,c.c_char_p)
close_display=bind(x11,'XCloseDisplay',c.c_int,ptr)
keycode=bind(x11,'XKeysymToKeycode',c.c_ubyte,ptr,c.c_ulong)
sync=bind(x11,'XSync',c.c_int,ptr,c.c_int)
query=bind(xt,'XTestQueryExtension',c.c_int,ptr,intp,intp,intp,intp)
fake_key=bind(xt,'XTestFakeKeyEvent',c.c_int,ptr,c.c_uint,c.c_int,c.c_ulong)
d=open_display(None)
if not d: skip('X11 display could not be opened')
try:
    values=[c.c_int() for _ in range(4)]
    if not query(d,*(c.byref(v) for v in values)): skip('XTEST unavailable on this display')
    z=keycode(d,ord('z'))
    if not z or not matches(): skip('fixture foreground changed before input or letter unavailable')
    down=fake_key(d,z,1,0)
    up=fake_key(d,z,0,0)
    sync(d,0)
    if not down or not up or not matches():
        raise RuntimeError('foreground changed or XTEST failed after the key was attempted')
finally:
    close_display(d)
print('SENT')
`;

async function sendOwnedForegroundLetter({ pid, handleBytes }) {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted')
    return notObserved('not a disposable GitHub-hosted runner');
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Array.isArray(handleBytes))
    return notObserved('owned process or native handle missing');
  const bytes = Buffer.from(handleBytes);
  if (bytes.length !== 4 && bytes.length !== 8) return notObserved('unsupported native handle size');
  const handle = bytes.length === 8 ? bytes.readBigUInt64LE() : BigInt(bytes.readUInt32LE());
  if (handle === 0n) return notObserved('empty native handle');
  let command, params;
  if (process.platform === 'win32') {
    command = 'powershell.exe';
    const script = windowsSource.replace('DEX_EXPECTED_HANDLE', String(handle)).replace('DEX_EXPECTED_PID', String(pid));
    params = ['-NoProfile', '-STA', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
  } else if (process.platform === 'linux') {
    command = 'python3';
    params = ['-c', linuxSource, String(handle), String(pid)];
  } else return notObserved('no native foreground key fixture for this OS');
  try {
    const result = (await run(command, params, { encoding: 'utf8', timeout: 8000, maxBuffer: 8192, windowsHide: true })).stdout.trim();
    if (result === 'SENT') return { status: 'SENT', key: 'z' };
    if (result.startsWith('NOT_OBSERVED: ')) return notObserved(result.slice(14));
    throw new Error('No guarded foreground-letter acknowledgement');
  } catch (error) {
    if (error.code === 'ENOENT') return notObserved('preinstalled OS keyboard witness is unavailable');
    // Do not retry after a key might already have gone out.
    throw new Error('Guarded foreground-letter result is uncertain; do not certify native keyboard ownership', { cause: error });
  }
}

// Run only after the original witness refused ownership without sending.
// This is a separate, passive snapshot, never an alternate sending path.
const windowsPassiveSource = String.raw`
$ErrorActionPreference = 'Stop'
try {
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class DexPassiveForeground {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint owner);
  [DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(uint thread);
  [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="GetUserObjectInformationW", ExactSpelling=true)]
  private static extern bool GetUserObjectInformation(IntPtr desktop, int item, StringBuilder outText,
    uint byteLength, out uint needed);
  public static string DesktopName(IntPtr desktop) {
    if (desktop == IntPtr.Zero) return null;
    StringBuilder name = new StringBuilder(256);
    uint needed;
    return GetUserObjectInformation(desktop, 2, name, 512, out needed) ? name.ToString() : null;
  }
}
"@
  $expected = [IntPtr]([long]'DEX_PASSIVE_EXPECTED_HANDLE')
  $first = [DexPassiveForeground]::GetForegroundWindow()
  [uint32] $pidOfExpected = 0
  $thread = [DexPassiveForeground]::GetWindowThreadProcessId($expected,[ref]$pidOfExpected)
  $checks = [ordered]@{
    expectedWindow = 'INVALID_OR_UNAVAILABLE'
    expectedOwner = 'NOT_CHECKED'
    foreground = 'NONE'
    desktop = 'NOT_CHECKED'
  }
  if ($first -eq $expected) { $checks.foreground = 'MATCH' }
  elseif ($first -ne [IntPtr]::Zero) { $checks.foreground = 'OTHER' }
  if ($thread -ne 0) {
    $checks.expectedWindow = 'PRESENT'
    $checks.expectedOwner = 'MISMATCH'
    if ($pidOfExpected -eq DEX_PASSIVE_EXPECTED_PID) {
      $checks.expectedOwner = 'MATCH'
      # Read-only desktop access; compare only internally. A borrowed desktop
      # returned by GetThreadDesktop is not closed or switched.
      $target = [DexPassiveForeground]::DesktopName([DexPassiveForeground]::GetThreadDesktop($thread))
      if (-not $target) { $checks.desktop = 'TARGET_UNAVAILABLE' }
      else {
        $inputDesktop = [DexPassiveForeground]::OpenInputDesktop(0,$false,1)
        try {
          $inputName = [DexPassiveForeground]::DesktopName($inputDesktop)
          if (-not $inputName) { $checks.desktop = 'INPUT_UNAVAILABLE' }
          elseif ($target -ceq $inputName) { $checks.desktop = 'NAME_MATCH' }
          else { $checks.desktop = 'NAME_DIFFERENT' }
        } finally {
          if ($inputDesktop -ne [IntPtr]::Zero) { [void][DexPassiveForeground]::CloseDesktop($inputDesktop) }
        }
      }
    }
  }
  if ($first -ne [DexPassiveForeground]::GetForegroundWindow()) { $checks.foreground = 'CHANGED' }
  [Console]::Write(($checks | ConvertTo-Json -Compress))
} catch { [Console]::Write('{"availability":"OS_CHECK_UNAVAILABLE"}') }
`;

const linuxPassiveSource = String.raw`
import ctypes as c
import json, os, re, subprocess, sys

def xprop(*args):
    try:
        return 'AVAILABLE', subprocess.check_output(['xprop',*args],text=True,
            encoding='utf-8',errors='replace',stderr=subprocess.DEVNULL,timeout=0.8).strip()
    except FileNotFoundError: return 'MISSING', ''
    except subprocess.TimeoutExpired: return 'TIMEOUT', ''
    except (OSError,subprocess.SubprocessError): return 'FAILED', ''

def input_focus(expected):
    # Only opened after this isolated display's active XID and expected PID
    # match. No XTEST, input symbols or focus-changing calls.
    try:
        x11=c.CDLL('libX11.so.6')
        ul, ptr = c.c_ulong, c.c_void_p
        def bind(name,ret,*args):
            fn=getattr(x11,name); fn.restype=ret; fn.argtypes=args; return fn
        connect=bind('XOpenDisplay',ptr,c.c_char_p)
        close=bind('XCloseDisplay',c.c_int,ptr)
        root_of=bind('XDefaultRootWindow',ul,ptr)
        focus_of=bind('XGetInputFocus',c.c_int,ptr,c.POINTER(ul),c.POINTER(c.c_int))
        tree=bind('XQueryTree',c.c_int,ptr,ul,c.POINTER(ul),c.POINTER(ul),
                 c.POINTER(c.POINTER(ul)),c.POINTER(c.c_uint))
        free=bind('XFree',c.c_int,ptr)
    except (OSError,AttributeError): return 'X11_UNAVAILABLE'
    d=connect(None)
    if not d: return 'X11_UNAVAILABLE'
    try:
        focus, revert = ul(), c.c_int()
        if not focus_of(d,c.byref(focus),c.byref(revert)): return 'ANCESTRY_UNKNOWN'
        root, here = root_of(d), focus.value
        if here==expected: return 'EXACT_WINDOW'
        if here==0: return 'NONE'
        if here==1: return 'POINTER_ROOT'
        if here==root: return 'ROOT'
        seen=set()
        for _ in range(12):
            if here in seen: return 'ANCESTRY_UNKNOWN'
            seen.add(here)
            top, parent, count, children = ul(), ul(), c.c_uint(), c.POINTER(ul)()
            ok=tree(d,here,c.byref(top),c.byref(parent),c.byref(children),c.byref(count))
            if children: free(c.cast(children,ptr))
            if not ok: return 'ANCESTRY_UNKNOWN'
            if parent.value==expected: return 'OWNED_DESCENDANT'
            if parent.value in (0,1,root,top.value): return 'OTHER'
            here=parent.value
        return 'ANCESTRY_UNKNOWN'
    finally: close(d)

def observe(expected, pid, display, read_prop=xprop, read_focus=input_focus):
    result=dict(display='MISSING', xprop='NOT_CHECKED', active='NOT_CHECKED',
        expectedOwner='NOT_CHECKED', inputFocus='NOT_CHECKED')
    if not display: return result
    if not re.fullmatch(r':[0-9]+(?:\.[0-9]+)?',display):
        result['display']='NOT_LOCAL_FIXTURE'
        return result
    result['display']='LOCAL_FIXTURE'
    status, value=read_prop('-root','_NET_ACTIVE_WINDOW')
    result['xprop']=status
    if status!='AVAILABLE': return result
    win=re.fullmatch(r'_NET_ACTIVE_WINDOW\(WINDOW\):\s*window id # (0[xX][0-9A-Fa-f]+)',value)
    if not win:
        result['active']='MISSING' if 'not found' in value or 'no such atom' in value else 'MALFORMED'
        return result
    xid=int(win[1],16)
    result['active']='NONE' if xid==0 else 'MATCH' if xid==expected else 'OTHER'
    if xid!=expected: return result
    status, value=read_prop('-id',hex(expected),'_NET_WM_PID')
    result['xprop']=status
    if status!='AVAILABLE': return result
    owner=re.fullmatch(r'_NET_WM_PID\(CARDINAL\)\s*=\s*([0-9]+)',value)
    if not owner:
        result['expectedOwner']='MISSING' if 'not found' in value or 'no such atom' in value else 'MALFORMED'
        return result
    result['expectedOwner']='MATCH' if int(owner[1])==pid else 'MISMATCH'
    if result['expectedOwner']=='MATCH':
        result['inputFocus']=read_focus(expected)
    return result

if __name__=='__main__':
    try:
        expected,pid=map(int,sys.argv[1:3])
        print(json.dumps(observe(expected,pid,os.environ.get('DISPLAY'))))
    except Exception:
        print('{"availability":"OS_CHECK_UNAVAILABLE"}')
`;

const passiveChecks = {
  win32: {
    expectedWindow: ['PRESENT','INVALID_OR_UNAVAILABLE'],
    expectedOwner: ['MATCH','MISMATCH','NOT_CHECKED'],
    foreground: ['MATCH','OTHER','NONE','CHANGED'],
    desktop: ['NAME_MATCH','NAME_DIFFERENT','INPUT_UNAVAILABLE','TARGET_UNAVAILABLE','NOT_CHECKED'],
  },
  linux: {
    display: ['MISSING','NOT_LOCAL_FIXTURE','LOCAL_FIXTURE'],
    xprop: ['AVAILABLE','MISSING','TIMEOUT','FAILED','NOT_CHECKED'],
    active: ['MATCH','OTHER','NONE','MISSING','MALFORMED','NOT_CHECKED'],
    expectedOwner: ['MATCH','MISMATCH','MISSING','MALFORMED','NOT_CHECKED'],
    inputFocus: ['EXACT_WINDOW','OWNED_DESCENDANT','OTHER','POINTER_ROOT','NONE','ROOT','ANCESTRY_UNKNOWN','X11_UNAVAILABLE','NOT_CHECKED'],
  },
};

async function describeUnobservedForeground({ outcome, before, readCurrent, launchedPid },
  { env=process.env, platform=process.platform, execute=run }={}) {
  if (outcome?.status !== 'NOT_OBSERVED') return null;
  const reasons = {
    win32: 'foreground HWND or PID did not match',
    linux: 'foreground XID/PID could not be verified with xprop',
  };
  if (!Object.hasOwn(reasons,platform) || outcome.reason!==reasons[platform]) return null;
  const receipt = code => ({stage:'POST_REFUSAL_ASYNC_ZERO_INPUT',status:'NOT_OBSERVED',physicalCertified:false,code});
  if (env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted') return receipt('OUTSIDE_HOSTED_FIXTURE');
  // Sample only after the exact pre-send refusal and hosted-fixture checks.
  // The caller deliberately does not await this during address behavior.
  // These later reads may see the next edit or Escape, not the refusal instant.
  let timer;
  const current = await Promise.race([
    new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1500);}),
    Promise.resolve().then(()=>readCurrent()).catch(()=>null),
  ]).finally(()=>clearTimeout(timer));
  const positive = n => Number.isSafeInteger(n) && n>0;
  const validBytes = bytes => Array.isArray(bytes) && [4,8].includes(bytes.length) &&
    [...bytes].every(n=>Number.isInteger(n)&&n>=0&&n<=255);
  if (!positive(before?.id) || current?.id!==before.id || current?.visibleOwnedChild!==true ||
      !validBytes(before.handleBytes) || !validBytes(current.handleBytes) ||
      !Buffer.from(before.handleBytes).equals(Buffer.from(current.handleBytes)))
    return receipt('OWNED_WINDOW_CHANGED_OR_UNAVAILABLE');
  const owned = code => ({...receipt(code),ownedWindowMatched:true});
  if (!positive(launchedPid) || !positive(current.mainPid)) return owned('APP_PROCESS_UNAVAILABLE');
  if (launchedPid!==current.mainPid || current.mainPid>0x7fffffff) return owned('APP_PROCESS_NOT_MATCHED');
  const report = code => ({...owned(code),appProcessMatched:true});
  const bytes = Buffer.from(before.handleBytes);
  const handle = bytes.length===8 ? bytes.readBigUInt64LE() : BigInt(bytes.readUInt32LE());
  if (handle===0n || handle>(platform==='linux'?0xffffffffn:0x7fffffffffffffffn))
    return report('UNSUPPORTED_EXPECTED_HANDLE');
  try {
    const command = platform==='win32' ? 'powershell.exe' : 'python3';
    const args = platform==='win32' ? ['-NoProfile','-NonInteractive','-EncodedCommand',
      Buffer.from(windowsPassiveSource.replace('DEX_PASSIVE_EXPECTED_HANDLE',String(handle))
        .replace('DEX_PASSIVE_EXPECTED_PID',String(current.mainPid)),'utf16le').toString('base64')]
      : ['-c',linuxPassiveSource,String(handle),String(current.mainPid)];
    const raw = JSON.parse((await execute(command,args,{
      encoding:'utf8',timeout:6000,maxBuffer:4096,windowsHide:true,
    })).stdout.trim());
    const accepted = passiveChecks[platform];
    if (!raw || typeof raw!=='object' || !Object.keys(accepted).every(k=>accepted[k].includes(raw[k])))
      return report('OS_CHECK_UNAVAILABLE');
    // Explicit allowlist: never propagate identifiers, native diagnostics, or
    // arbitrary subprocess fields, even if an adapter printed more.
    return {...report('SNAPSHOT'),checks:Object.fromEntries(Object.keys(accepted).map(k=>[k,raw[k]]))};
  } catch(error) {
    return report(error?.code==='ENOENT'?'INSPECTOR_UNAVAILABLE':
      error?.killed===true?'INSPECTOR_TIMEOUT':'OS_CHECK_UNAVAILABLE');
  }
}

// This function is serialized into the disposable app's main process.
async function armForegroundLetterWitness({ BrowserWindow, webContents }, ownerId) {
  const owner = BrowserWindow.fromId(ownerId);
  const shell = owner?.webContents;
  const child = owner?.contentView.children.find(view => view.getVisible?.() &&
    view.webContents?.getURL().endsWith('/suggest.html'))?.webContents;
  if (!owner || !shell || !child) throw new Error('Visible fixture shell or suggestion child unavailable');
  const beforeInput = [];
  const bindings = [[shell, 'shell'], [child, 'suggestion']].map(([wc, label]) => {
    const listener = (_event, input) => {
      if (input.type === 'keyDown' && input.key?.toLowerCase() === 'z') beforeInput.push(label);
    };
    wc.on('before-input-event', listener);
    return [wc, listener];
  });
  const setup = `(() => {
    const controller = new AbortController(), events = [];
    window.__dexForegroundLetter = { controller, events };
    document.addEventListener('keydown', event => {
      if (event.key?.toLowerCase() === 'z') events.push([event.key, event.isTrusted, event.target.id || event.target.tagName]);
    }, { capture: true, signal: controller.signal });
  })()`;
  const read = `(() => ({
    hasFocus:document.hasFocus(), id:document.activeElement?.id || '', tag:document.activeElement?.tagName || '',
    events:window.__dexForegroundLetter?.events || []
  }))()`;
  await Promise.all(bindings.map(([wc]) => wc.executeJavaScript(setup)));
  return {
    passiveOwner() {
      if (owner.isDestroyed() || shell.isDestroyed() || child.isDestroyed()) return null;
      return {
        id:owner.id, mainPid:process.pid, handleBytes:[...owner.getNativeWindowHandle()],
        visibleOwnedChild:owner.isVisible() && !owner.isMinimized() && owner.webContents===shell &&
          owner.contentView.children.some(view=>view.getVisible?.() && view.webContents===child) &&
          child.getURL().endsWith('/suggest.html'),
      };
    },
    async sample() {
      const active = webContents.getFocusedWebContents();
      const windowFocused = owner.isFocused();
      const shellNative = shell.isFocused(), childNative = !child.isDestroyed() && child.isFocused();
      const [shellDom, childDom] = await Promise.all([shell, child].map(async wc => {
        try { return wc.isDestroyed() ? null : await wc.executeJavaScript(read); } catch { return null; }
      }));
      return {
        windowFocused, globalFocusedId:active?.id ?? null, beforeInput:[...beforeInput],
        shell:{ id:shell.id, nativeFocused:shellNative, dom:shellDom },
        suggestion:{ id:child.id, nativeFocused:childNative, dom:childDom },
      };
    },
    async cleanup() {
      for (const [wc, listener] of bindings) {
        if (wc.isDestroyed()) continue;
        wc.removeListener('before-input-event', listener);
        await wc.executeJavaScript('window.__dexForegroundLetter?.controller.abort(); delete window.__dexForegroundLetter;').catch(() => {});
      }
    },
  };
}

module.exports = { armForegroundLetterWitness, sendOwnedForegroundLetter, describeUnobservedForeground };

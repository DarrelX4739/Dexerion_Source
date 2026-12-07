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

module.exports = { armForegroundLetterWitness, sendOwnedForegroundLetter };

"""Bounded Win32 check-only qualification of one owned inert desktop window."""
from __future__ import annotations

import ctypes as C
import hashlib
import json
import ntpath
import os
from pathlib import Path
import sys
import time

PEER_GIT = "f7d7692bc0e1b425817a7d5bcecfb0c32ff4a43b"
PEER_SHA = "1614d85e0b31cb27d4092cf4311a6bc8160667e69598747419936eb4e5ee6753"
H, I, U, S, L = C.c_void_p, C.c_int32, C.c_uint32, C.c_size_t, C.c_ssize_t
P = C.POINTER
PMV2 = H(-4)
QUERY_SYNC = 0x101000
WAIT_LIVE = 258
GA_ROOT = 2
DWMWA_CLOAKED = 14
TOKEN = "DexerionInertCheckWindow"
GUARDS = {"dpi_context","process","image","foreground","visibility","window_dpi","hit_test"}
STAGES = {"complete","unsupported_host","peer_identity_unverified","native_bind_unverified",
          "own_window_unverified","read_check_unverified","cleanup_unverified"}


class Point(C.Structure):
    _fields_ = [("x", I), ("y", I)]


class Rect(C.Structure):
    _fields_ = [(name, I) for name in ("left", "top", "right", "bottom")]


class FileTime(C.Structure):
    _fields_ = [("low", U), ("high", U)]


class Msg(C.Structure):
    _fields_ = [("hwnd", H), ("message", U), ("wparam", S), ("lparam", L),
                ("time", U), ("point", Point), ("private", U)]


class WndClass(C.Structure):
    _fields_ = [("size", U), ("style", U), ("proc", H), ("class_extra", I),
                ("window_extra", I), ("instance", H), ("icon", H), ("cursor", H),
                ("background", H), ("menu", C.c_wchar_p), ("name", C.c_wchar_p), ("small_icon", H)]


class Hold(RuntimeError):
    def __init__(self, stage, guard=None):
        super().__init__(stage)
        self.stage, self.guard = stage, guard


def need(condition, stage, guard=None):
    if not condition:
        raise Hold(stage, guard)
    return condition


def checked(condition, guard):
    return need(condition, "read_check_unverified", guard)


def receipt(stage, guard=None):
    if stage not in STAGES:
        stage = "native_bind_unverified"
    return {"status": "PASS" if stage == "complete" else "HOLD", "stage": stage,
            "guard": guard if stage == "read_check_unverified" and guard in GUARDS else None}


def verify_peer(raw):
    # The deployed benchmark module is a version/ABI provenance witness only.
    # Never import it, since its broader desktop/input API is not needed here.
    return (len(raw) <= 65536 and hashlib.sha256(raw).hexdigest() == PEER_SHA and
            hashlib.sha1(b"blob "+str(len(raw)).encode("ascii")+b"\0"+raw,
                         usedforsecurity=False).hexdigest() == PEER_GIT)


def bind(api, dll, signatures):
    lib = C.WinDLL(dll, use_last_error=True)
    for name, (result, *params) in signatures.items():
        fn = getattr(lib, name)
        fn.restype, fn.argtypes = result, params
        setattr(api, name, fn)


def image_key(value):
    # The process API returns a Win32 full image path. No basename, prefix or
    # other-image fallback; only ordinal-like Windows case/slash equivalence.
    need(isinstance(value,str) and "\0" not in value and ntpath.isabs(value)
         and len(ntpath.splitdrive(value)[0]) == 2, "read_check_unverified", "image")
    return value.replace("/", "\\")


class Native:
    def __init__(self):
        need(os.name == "nt" and C.sizeof(H) == 8 and C.sizeof(Msg) == 48 and
             C.sizeof(WndClass) == 80 and C.sizeof(Point) == 8, "native_bind_unverified")
        W = C.c_wchar_p
        bind(self,"kernel32.dll",{
            "GetCurrentProcessId":(U,), "GetCurrentThreadId":(U,), "GetModuleHandleW":(H,W),
            "CompareStringOrdinal":(I,W,I,W,I,I),
            "ProcessIdToSessionId":(I,U,P(U)), "OpenProcess":(H,U,I,U),
            "WaitForSingleObject":(U,H,U), "GetProcessId":(U,H),
            "GetProcessTimes":(I,H,P(FileTime),P(FileTime),P(FileTime),P(FileTime)),
            "QueryFullProcessImageNameW":(I,H,U,P(C.c_wchar),P(U)), "CloseHandle":(I,H),
        })
        bind(self,"user32.dll",{
            "GetProcessWindowStation":(H,), "GetThreadDesktop":(H,U),
            "OpenInputDesktop":(H,U,I,U), "CloseDesktop":(I,H),
            "GetUserObjectInformationW":(I,H,I,H,U,P(U)),
            "SetThreadDpiAwarenessContext":(H,H), "GetThreadDpiAwarenessContext":(H,),
            "AreDpiAwarenessContextsEqual":(I,H,H),
            "RegisterClassExW":(C.c_uint16,P(WndClass)), "UnregisterClassW":(I,W,H),
            "DefWindowProcW":(L,H,U,S,L), "CreateWindowExW":(H,U,W,W,U,I,I,I,I,H,H,H,H),
            "IsWindow":(I,H), "DestroyWindow":(I,H),
            "PeekMessageW":(I,P(Msg),H,U,U,U),
            "DispatchMessageW":(L,P(Msg)),
            "GetWindowThreadProcessId":(U,H,P(U)), "GetForegroundWindow":(H,),
            "IsWindowVisible":(I,H), "IsIconic":(I,H), "GetDpiForWindow":(U,H),
            "GetWindowDpiAwarenessContext":(H,H),
            "GetClientRect":(I,H,P(Rect)), "ClientToScreen":(I,H,P(Point)),
            "WindowFromPoint":(H,Point), "GetAncestor":(H,H,U),
        })
        bind(self,"dwmapi.dll",{"DwmGetWindowAttribute":(I,H,U,P(U),U)})

    def _desktop_name(self, handle):
        label, size = C.create_unicode_buffer(64), U()
        need(handle and self.GetUserObjectInformationW(handle,2,label,C.sizeof(label),C.byref(size)),
             "own_window_unverified")
        return label.value.casefold()

    def desktop(self):
        session = U()
        need(self.ProcessIdToSessionId(self.GetCurrentProcessId(),C.byref(session))
             and session.value > 0, "own_window_unverified")
        need(self._desktop_name(self.GetProcessWindowStation()) == "winsta0" and
             self._desktop_name(self.GetThreadDesktop(self.GetCurrentThreadId())) == "default",
             "own_window_unverified")
        inp = need(self.OpenInputDesktop(0,False,1),"own_window_unverified")
        try:
            need(self._desktop_name(inp) == "default","own_window_unverified")
        finally:
            need(self.CloseDesktop(inp),"cleanup_unverified")

    def enter_pm(self):
        return checked(self.SetThreadDpiAwarenessContext(PMV2),"dpi_context")

    def current_pm(self):
        return bool(self.AreDpiAwarenessContextsEqual(self.GetThreadDpiAwarenessContext(),PMV2))

    def restore_pm(self, prior):
        return bool(self.SetThreadDpiAwarenessContext(prior)
                    and self.AreDpiAwarenessContextsEqual(self.GetThreadDpiAwarenessContext(),prior))

    def register(self):
        instance = need(self.GetModuleHandleW(None),"own_window_unverified")
        attr = WndClass(size=C.sizeof(WndClass),proc=C.cast(self.DefWindowProcW,H).value,
                        instance=instance,background=6,name=TOKEN)
        need(self.RegisterClassExW(C.byref(attr)),"own_window_unverified")
        return instance

    def create(self, instance):
        # Ordinary WS_VISIBLE | WS_OVERLAPPEDWINDOW, not topmost and no forced
        # activation, positioning or foreground attach. Windows supplies placement.
        default = -2147483648
        return need(self.CreateWindowExW(0,TOKEN,"Dexerion synthetic ownership check",
                    0x10CF0000,default,default,320,220,None,None,instance,None),
                    "own_window_unverified")

    def ready(self, window):
        # Pump only this inert window's messages, with no synthesized messages.
        end = time.monotonic() + 1.2
        while time.monotonic() < end:
            msg = Msg()
            for _ in range(24):
                if not self.PeekMessageW(C.byref(msg),window,0x000F,0x000F,1):
                    break
                self.DispatchMessageW(C.byref(msg))
            if self.GetForegroundWindow() == window:
                return
            if not self.IsWindow(window):
                break
            time.sleep(.015)

    def window_owner(self, window):
        found = U()
        tid = self.GetWindowThreadProcessId(window,C.byref(found))
        return found.value,tid

    def process_still(self, handle, pid):
        return self.WaitForSingleObject(handle,0) == WAIT_LIVE and self.GetProcessId(handle) == pid

    def generation(self, handle):
        start, old, kernel, user = FileTime(),FileTime(),FileTime(),FileTime()
        checked(self.GetProcessTimes(handle,C.byref(start),C.byref(old),C.byref(kernel),C.byref(user)),"process")
        generation = (start.high << 32) | start.low
        return checked(generation,"process")  # Never infer liveness from undefined live exit time.

    def process_image(self, handle):
        data = C.create_unicode_buffer(32768)
        length = U(len(data))
        checked(self.QueryFullProcessImageNameW(handle,0,data,C.byref(length))
                and 0 < length.value < len(data) and len(data.value) == length.value,"image")
        return data.value

    def window_pm(self, window):
        return bool(self.AreDpiAwarenessContextsEqual(self.GetWindowDpiAwarenessContext(window),PMV2))

    def visible(self, window):
        cloak = U(1)
        return (self.IsWindowVisible(window) and not self.IsIconic(window) and
                self.DwmGetWindowAttribute(window,DWMWA_CLOAKED,C.byref(cloak),C.sizeof(cloak)) == 0
                and cloak.value == 0)

    def read_hit(self, window):
        rect,point=Rect(),Point(24,24)
        if (not self.GetClientRect(window,C.byref(rect)) or
            not (rect.left <= point.x < rect.right and rect.top <= point.y < rect.bottom) or
            not self.ClientToScreen(window,C.byref(point))):
            return None
        hit = self.WindowFromPoint(point)  # A geometric query, not the real cursor.
        if not hit or self.GetAncestor(hit,GA_ROOT) != window:
            return None
        return (rect.left,rect.top,rect.right,rect.bottom,point.x,point.y)

    def destroy(self, window, pid, tid):
        if not self.IsWindow(window):
            return True
        return bool(self.window_owner(window) == (pid,tid) and self.DestroyWindow(window)
                    and not self.IsWindow(window))


def read_check(api, window, pid, tid, handle, expected):
    target=image_key(expected)
    generation=api.generation(handle)

    def owned():
        checked(api.current_pm(),"dpi_context")
        checked(api.process_still(handle,pid) and api.generation(handle) == generation,"process")
        checked(api.CompareStringOrdinal(image_key(api.process_image(handle)),-1,target,-1,True) == 2,"image")
        checked(api.window_owner(window) == (pid,tid),"process")
        checked(api.GetForegroundWindow() == window,"foreground")
        checked(api.visible(window),"visibility")
        checked(api.window_pm(window) and api.GetDpiForWindow(window) == 96,"window_dpi")

    # Same exact own process/document-free window and image both sides of the
    # read-only hit proof. Never move the actual cursor or send a message to it.
    owned()
    first=checked(api.read_hit(window),"hit_test")
    owned()
    checked(api.read_hit(window) == first,"hit_test")  # No moving target or resized client.
    owned()


def perform(api, executable):
    prior=window=handle=instance=None
    original_pid=original_tid=None
    result=receipt("own_window_unverified")
    try:
        api.desktop()
        prior=api.enter_pm()
        checked(api.current_pm(),"dpi_context")
        original_pid=need(api.GetCurrentProcessId(),"own_window_unverified")
        original_tid=need(api.GetCurrentThreadId(),"own_window_unverified")
        instance=api.register()
        window=api.create(instance)
        api.ready(window)
        handle=checked(api.OpenProcess(QUERY_SYNC,False,original_pid),"process")
        read_check(api,window,original_pid,original_tid,handle,executable)
        result=receipt("complete")
    except Hold as exc:
        result=receipt(exc.stage,exc.guard)
    except Exception:
        result=receipt("native_bind_unverified")
    finally:
        closures=(
            (window,lambda:api.destroy(window,original_pid,original_tid)),
            (instance,lambda:api.UnregisterClassW(TOKEN,instance)),
            (handle,lambda:api.CloseHandle(handle)),
            (prior,lambda:api.restore_pm(prior)),
        )
        for resource, close in closures:
            if resource:
                try:
                    if not close():
                        result=receipt("cleanup_unverified")
                except Exception:
                    result=receipt("cleanup_unverified")
    return result


def admitted(env=None):
    env=os.environ if env is None else env
    return (sys.platform == "win32" and C.sizeof(H) == 8 and env.get("PROCESSOR_ARCHITECTURE") == "AMD64"
            and env.get("GITHUB_ACTIONS") == "true" and env.get("GITHUB_REF") == "refs/heads/E-dev"
            and env.get("ImageOS") == "win25-vs2026" and env.get("ImageVersion") == "20261207.335.1")


def load_peer():
    with Path(__file__).with_name("win32_native.py").open("rb") as file:
        return file.read(65537)


def run(argv):
    if argv == ["--self-test"]:
        return self_test()
    if len(argv) != 2 or argv[0] != "--receipt" or not Path(argv[1]).is_absolute():
        return 2
    out=receipt("unsupported_host")
    if admitted():
        try:
            verify=verify_peer(load_peer())
        except (ValueError,OSError):
            verify=False
        if not verify:
            out=receipt("peer_identity_unverified")
        else:
            try:
                out=perform(Native(),sys.executable)
            except Exception:
                out=receipt("native_bind_unverified")
    path=Path(argv[1])
    with path.open("x",encoding="utf-8",newline="\n") as file:
        file.write(json.dumps(out,separators=(",",":"))+"\n")
    return 0 if out["status"] == "PASS" else 2


def self_test():
    raw=load_peer()
    assert verify_peer(raw)
    assert not verify_peer(raw+b"\n")
    assert not verify_peer(b"raise RuntimeError('run was not approved')")
    assert C.sizeof(Msg)==48 and C.sizeof(WndClass)==80 and C.sizeof(Point)==8
    assert Point.y.offset==4 and Msg.wparam.offset==16 and WndClass.proc.offset==8
    expected=r"C:\Tool\python.exe"

    class Fake:
        def __init__(self, **changes):
            self.log=[]
            self.owner=(345,844)
            self.foreground=299
            self.image=expected.upper()
            self.gens=iter((231,231,231,231))
            self.reads=iter(((0,0,60,75,501,601),(0,0,60,75,501,601)))
            self.cleanup=True
            self.visibility=True
            self.dpi=96
            self.target_pm=True
            self.live=True
            self.pm=True
            self.__dict__.update(changes)
        def desktop(self): pass
        def enter_pm(self): return 777
        def current_pm(self): return self.pm
        def restore_pm(self, prior):
            assert prior==777; self.log.append("dpi"); return self.cleanup
        def GetCurrentProcessId(self): return 345
        def GetCurrentThreadId(self): return 844
        def register(self): return 42
        def create(self, instance): assert instance==42; return 299
        def ready(self, window): assert window==299
        def OpenProcess(self,mask,inherit,pid):
            assert mask==0x101000 and not inherit and pid==345; return 122
        def generation(self, handle):
            assert handle==122; self.log.append("generation"); return next(self.gens)
        def process_still(self, handle, pid):
            assert handle==122 and pid==345; return self.live
        def process_image(self, handle): assert handle==122; return self.image
        def CompareStringOrdinal(self, left, ln, right, rn, ignore_case):
            assert (ln,rn,ignore_case)==(-1,-1,True)
            return 2 if left.lower()==right.lower() else 1
        def window_owner(self, window): assert window==299; return self.owner
        def GetForegroundWindow(self):
            return self.foreground if isinstance(self.foreground,int) else next(self.foreground)
        def visible(self, window): assert window==299; return self.visibility
        def window_pm(self, window): assert window==299; return self.target_pm
        def GetDpiForWindow(self, window): assert window==299; return self.dpi
        def read_hit(self, window): assert window==299; self.log.append("hit"); return next(self.reads)
        def destroy(self, window, pid, tid):
            assert (window,pid,tid)==(299,345,844); self.log.append("window"); return True
        def UnregisterClassW(self, name, instance):
            assert (name,instance)==(TOKEN,42); self.log.append("class"); return True
        def CloseHandle(self, handle): assert handle==122; self.log.append("handle"); return True

    good=Fake()
    assert perform(good,expected)==receipt("complete")
    assert good.log==["generation","generation","hit","generation","hit","generation","window","class","handle","dpi"]
    negative=(
        ("dpi_context",{"pm":False}),("process",{"owner":(123,844)}),
        ("process",{"owner":(345,123)}),("process",{"live":False}),
        ("process",{"gens":iter((231,231,999))}),
        ("image",{"image":r"C:\Other\python.exe"}),
        ("image",{"image":"python.exe"}),
        ("foreground",{"foreground":700}),("foreground",{"foreground":iter((299,900))}),
        ("visibility",{"visibility":False}),("window_dpi",{"dpi":120}),("window_dpi",{"target_pm":False}),
        ("hit_test",{"reads":iter((None,))}),
        ("hit_test",{"reads":iter(((0,0,60,75,501,601),None))}),
        ("hit_test",{"reads":iter(((0,0,60,75,501,601),(0,0,60,75,502,601)))}),
        ("hit_test",{"reads":iter(((0,0,60,75,501,601),(0,0,61,75,501,601)))}),
    )
    for guard,changes in negative:
        assert perform(Fake(**changes),expected)==receipt("read_check_unverified",guard)
    incomplete=Fake(foreground=700,cleanup=False)
    assert perform(incomplete,expected)==receipt("cleanup_unverified")
    assert incomplete.log[-4:]==["window","class","handle","dpi"]
    assert receipt("complete","secret")["guard"] is None
    assert receipt("read_check_unverified","secret")["guard"] is None

    class Hit:
        def GetClientRect(self, window, out):
            out._obj.right,out._obj.bottom=60,75
            return self.rect
        def ClientToScreen(self, window, out):
            assert (out._obj.x,out._obj.y)==(24,24)
            out._obj.x,out._obj.y=501,601
            return self.translate
        def WindowFromPoint(self, point):
            assert (point.x,point.y)==(501,601); return self.hit
        def GetAncestor(self, window, flag): assert window==self.hit and flag==2; return self.parent

    for setting,wanted in (((True,True,55,299),(0,0,60,75,501,601)),((False,True,55,299),None),
                           ((True,False,55,299),None),((True,True,0,299),None),
                           ((True,True,55,662),None)):
        h=Hit();h.rect,h.translate,h.hit,h.parent=setting
        assert Native.read_hit(h,299)==wanted
    print("offline Win32 check-only suites passed (5 pins/ABI, 2 bracket, 16 guard, 4 cleanup/schema, 5 hit)")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(run(sys.argv[1:]))
    except Exception:
        sys.exit(2)

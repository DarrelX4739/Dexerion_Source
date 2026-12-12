"""Private synthetic consent test binding. Not a general Windows input API."""
from __future__ import annotations

import ctypes as C
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import re
import sys
import types

V3_GIT="ef25020e72e8b04cce6350660b38e706b5db592e"
V3_SHA="a0767cb5b4f65ca4ce47c07f615e2c194bc3a92c6163d578d24cd0f25e639d75"
H,I,U,S=C.c_void_p,C.c_int32,C.c_uint32,C.c_size_t
P=C.POINTER
MAX_LINE=384
MAX_FRAMES=14
GUARDS={"bad_argument","native_helper","dpi_context","process","image","foreground","visibility",
        "window_dpi","hit_test","cursor","input_abi","sendinput"}


class Guard(Exception):
    pass


def need(result, tag):
    if not result:
        raise Guard(tag)
    return result


def exact_peer():
    here=Path(__file__).parent
    with (here/"qualify_win32_check.py").open("rb") as file:
        raw=file.read(65537)
    need(len(raw)<=65536 and hashlib.sha256(raw).hexdigest()==V3_SHA and
         hashlib.sha1(b"blob "+str(len(raw)).encode("ascii")+b"\0"+raw,
                      usedforsecurity=False).hexdigest()==V3_GIT,"native_helper")
    trusted=types.ModuleType("_pinned_dex_check_only")
    trusted.__file__=str(here/"qualify_win32_check.py")
    # Decode the independently qualified exact bytes in memory, never arbitrary imports.
    exec(compile(raw,trusted.__file__,"exec"),trusted.__dict__)
    need(trusted.verify_peer(trusted.load_peer()),"native_helper")
    return trusted


class Basic(C.Structure):
    _fields_=[("status",I),("peb",H),("affinity",S),("priority",I),("pid",S),("parent",S)]


class Mouse(C.Structure):
    _fields_=[("x",I),("y",I),("data",U),("flags",U),("stamp",U),("extra",S)]


class Key(C.Structure):
    _fields_=[("virtual",C.c_uint16),("scan",C.c_uint16),("flags",U),("stamp",U),("extra",S)]


class Hardware(C.Structure):
    _fields_=[("message",U),("low",C.c_uint16),("high",C.c_uint16)]


class Body(C.Union):
    _fields_=[("mouse",Mouse),("key",Key),("hardware",Hardware)]


class Input(C.Structure):
    _fields_=[("kind",U),("body",Body)]


def input_abi():
    return (C.sizeof(H),C.sizeof(Basic),C.sizeof(Input),Input.body.offset,
            C.sizeof(Mouse),Mouse.flags.offset,Mouse.extra.offset)==(8,48,40,8,32,12,24)


def packet():
    values=(Input*2)()
    values[0].body.mouse.flags=0x0002
    values[1].body.mouse.flags=0x0004
    return values


def image(api, actual, expected, checked):
    # Preserve the V3 full-drive check and exact native ordinal comparison.
    return api.CompareStringOrdinal(checked.image_key(actual),-1,checked.image_key(expected),-1,True)==2


def pidval(x):
    return type(x) is int and 4<x<=0x7fffffff


def number(x,lo,hi):
    return type(x) is int and lo<=x<=hi


def hwndval(x):
    need(isinstance(x,str) and re.fullmatch(r"[1-9][0-9]{0,18}",x),"bad_argument")
    v=int(x)
    return need(v<=0x7fffffffffffffff,"bad_argument") and v


def unique(items):
    out={}
    for k,v in items:
        need(k not in out,"bad_argument")
        out[k]=v
    return out


def frame(stream):
    raw=stream.readline(MAX_LINE+1)
    if not raw:
        return None
    need(len(raw)<=MAX_LINE and raw.endswith(b"\n"),"bad_argument")
    try:
        obj=json.loads(raw.decode("ascii"),object_pairs_hook=unique)
    except (ValueError,RecursionError):
        raise Guard("bad_argument")
    need(type(obj) is dict,"bad_argument")
    return obj


def target(obj):
    need(set(obj)=={"op","kind","parent","hwnd","x","y","w","h"} and
         obj["op"] in ("check","click") and obj["kind"] in ("fixture","modal") and
         number(obj["w"],1,8192) and number(obj["h"],1,8192) and
         number(obj["x"],0,obj["w"]-1) and number(obj["y"],0,obj["h"]-1),"bad_argument")
    return (obj["kind"],hwndval(obj["parent"]),hwndval(obj["hwnd"]),obj["x"],obj["y"],obj["w"],obj["h"])


def installed(env, checked):
    # Only the Windows source QA's exact stock-installed Electron runtime can be a target.
    app=checked.image_key(env["DEX_MEDIA_QA_IMAGE"])
    node=checked.image_key(env["DEX_MEDIA_QA_NODE_IMAGE"])
    cmd=checked.image_key(str(Path(env["SystemRoot"])/"System32"/"cmd.exe"))
    need(app.lower().endswith("\\code\\build\\node_modules\\electron\\dist\\electron.exe")
         and node.lower().endswith("\\node.exe"),"image")
    return app,node,cmd


def parent_of(api, handle, pid):
    data, length=Basic(),U()
    status=api.NtQueryInformationProcess(handle,0,C.byref(data),C.sizeof(data),C.byref(length))
    need(status==0 and length.value==C.sizeof(data) and data.pid==pid and pidval(data.parent),"process")
    return data.parent


class Wire:
    def __init__(self, api, checked, images, nodepid):
        self.api,self.checked,self.images,self.nodepid=api,checked,images,nodepid
        self.handles=[]
        self.main=None
        self.pid=self.generation=self.parent=None
        self.proof=None
        self.clicked=set()
        self.disarmed=False

    def get(self,pid,expected):
        api,c=self.api,self.checked
        handle=need(api.OpenProcess(c.QUERY_SYNC,False,pid),"process")
        self.handles.append(handle)
        need(api.process_still(handle,pid),"process")
        birth=api.generation(handle)
        need(image(api,api.process_image(handle),expected,c),"image")
        return handle,birth

    def bind(self,obj):
        need(set(obj)=={"op","pid","wrapper"} and obj["op"]=="bind" and
             pidval(obj["pid"]) and pidval(obj["wrapper"]) and pidval(self.nodepid),"bad_argument")
        app,node,cmd=self.images
        _,parent_birth=self.get(self.nodepid,node)
        self.pid=obj["pid"]
        self.main,self.generation=self.get(self.pid,app)
        origin=parent_of(self.api,self.main,self.pid)
        if obj["wrapper"]==self.pid:
            need(origin==self.nodepid and parent_birth<=self.generation,"process")
        else:
            wrap,birth=self.get(obj["wrapper"],cmd)  # Known Playwright Windows shell child only.
            need(origin==obj["wrapper"] and parent_of(self.api,wrap,obj["wrapper"])==self.nodepid
                 and parent_birth<=birth<=self.generation,"process")
        self.api.desktop()

    def prove(self,t):
        api,c=self.api,self.checked
        kind,parent,hwnd,x,y,w,h=t
        need(api.current_pm(),"dpi_context")
        need(api.process_still(self.main,self.pid) and api.generation(self.main)==self.generation,"process")
        need(image(api,api.process_image(self.main),self.images[0],c),"image")
        pp,pt=api.window_owner(parent)
        wp,wt=api.window_owner(hwnd)
        need(pp==self.pid==wp and pt>0 and pt==wt,"process")
        genuine=(hwnd==parent and api.GetWindow(parent,4) is None) if kind=="fixture" else (
            hwnd!=parent and api.GetWindow(hwnd,4)==parent)
        need(genuine and api.GetAncestor(parent,c.GA_ROOT)==parent,"process")
        need(api.GetForegroundWindow()==hwnd,"foreground")
        need(api.visible(hwnd) and api.IsWindowVisible(parent),"visibility")
        need(api.window_pm(hwnd) and api.GetDpiForWindow(hwnd)==96,"window_dpi")
        r,p=c.Rect(),c.Point(x,y)
        need(api.GetClientRect(hwnd,C.byref(r)) and (r.left,r.top,r.right,r.bottom)==(0,0,w,h)
             and api.ClientToScreen(hwnd,C.byref(p)),"hit_test")
        hit=api.WindowFromPoint(p)
        need(hit and api.GetAncestor(hit,c.GA_ROOT)==hwnd,"hit_test")
        return (wt,w,h,p.x,p.y)

    def act(self,obj):
        need(not self.disarmed and self.main,"native_helper")
        t=target(obj)
        kind,parent,hwnd,*_=t
        if self.parent is None:
            need(obj["op"]=="check" and kind=="fixture","bad_argument")
            self.parent=parent
        need(self.parent==parent and hwnd not in self.clicked and
             (kind=="fixture" or self.parent in self.clicked),"bad_argument")
        c,a=self.checked,self.api
        try:
            prior=a.enter_pm()
        except Exception:
            raise Guard("dpi_context")
        try:
            before=self.prove(t)
            need(self.prove(t)==before,"hit_test")
            if obj["op"]=="check":
                self.proof=(t,before)
                return
            need(self.proof==(t,before) and len(self.clicked)<3,"hit_test")
            need(input_abi(),"input_abi")
            self.proof=None # A single exact CHECK authorizes just this one click.
            self.clicked.add(hwnd)
            x,y=before[-2:]
            need(a.SetCursorPos(x,y),"cursor")
            after=c.Point()
            need(a.GetCursorPos(C.byref(after)) and (after.x,after.y)==(x,y),"cursor")
            need(self.prove(t)==before,"hit_test")
            need(a.GetCursorPos(C.byref(after)) and (after.x,after.y)==(x,y),"cursor")
            clicks=packet()
            need(a.SendInput(2,clicks,C.sizeof(Input))==2,"sendinput")
        finally:
            need(a.restore_pm(prior),"dpi_context")

    def drain(self):
        # Use the same held process identity, not a newly looked-up stale PID.
        return (self.main is not None and
                self.api.WaitForSingleObject(self.main,2800)==0)

    def close(self):
        good=True
        for handle in reversed(self.handles):
            try:
                good=bool(self.api.CloseHandle(handle)) and good
            except Exception:
                good=False
        self.handles.clear()
        return good


def send(out,line):
    out.write(line.encode("ascii")+b"\n")
    out.flush()


def guard(exc):
    return exc.args[0] if isinstance(exc,Guard) and exc.args and exc.args[0] in GUARDS else "native_helper"


def session(stream,out,wire):
    try:
        wire.bind(frame(stream))
    except Exception as exc:
        send(out,"guard "+guard(exc))
        return 2 if wire.close() else 3
    send(out,"bound")
    try:
        # Protocol is finite and private. No fallback, arbitrary actions or retry.
        for _ in range(MAX_FRAMES):
            try:
                obj=frame(stream)
                if obj is None:
                    break
                if obj=={"op":"finish"}:
                    done=wire.drain()
                    released=wire.close()
                    send(out,"closed" if done and released else "cleanup")
                    return 0 if done and released else 2
                wire.act(obj)
                send(out,"owned")
            except Exception as exc:
                wire.disarmed=True
                send(out,"guard "+guard(exc))
    finally:
        wire.close()
    return 2


def native(stream,out):
    checked=exact_peer()
    need(checked.admitted() and not sys.stdin.isatty() and input_abi(),"native_helper")
    api=checked.Native()
    checked.bind(api,"ntdll.dll",{"NtQueryInformationProcess":(I,H,U,H,U,P(U))})
    checked.bind(api,"user32.dll",{"GetWindow":(H,H,U),"GetCursorPos":(I,P(checked.Point)),
         "SetCursorPos":(I,I,I),"SendInput":(U,U,P(Input),I)})
    return session(stream,out,Wire(api,checked,installed(os.environ,checked),os.getppid()))


def self_test():
    c=exact_peer()
    assert input_abi()
    assert [p.body.mouse.flags for p in packet()]==[2,4]
    assert target({"op":"check","kind":"fixture","parent":"18","hwnd":"18","x":5,"y":7,"w":20,"h":20})==(
        "fixture",18,18,5,7,20,20)
    for raw in (b'{"op":"click","op":"check"}\n',b'e\n',b'[]\n',b'x'*385+b'\n',b'{"op":"finish"}'):
        try: frame(BytesIO(raw))
        except Guard as exc: assert guard(exc)=="bad_argument"
        else: raise AssertionError("accepted malformed private frame")
    class Fake:
        visible_ok=True
        foreground=18
        cursor=(25,27)
        hit=18
        drift=False
        stop=False
        events=None
        def enter_pm(self): return 77
        def restore_pm(self,prior): assert prior==77; return True
        def current_pm(self): return True
        def process_still(self, handle, pid): return handle==29 and pid==500
        def generation(self,handle): return 100
        def process_image(self,handle): return r"C:\Build\electron.exe"
        def CompareStringOrdinal(self,*args): return 2
        def window_owner(self, hwnd): return (500,222)
        def GetWindow(self, hwnd, code): assert code==4; return None if hwnd==18 else 18
        def GetAncestor(self, hwnd, code): assert code==2; return hwnd
        def GetForegroundWindow(self): return self.foreground
        def visible(self, hwnd): return self.visible_ok
        def IsWindowVisible(self, hwnd): return self.visible_ok
        def window_pm(self, hwnd): return True
        def GetDpiForWindow(self, hwnd): return 96
        def GetClientRect(self, hwnd, rect):
            rect._obj.right=20; rect._obj.bottom=20; return True
        def ClientToScreen(self, hwnd, pt):
            pt._obj.x+=20+int(self.drift); pt._obj.y+=20; return True
        def WindowFromPoint(self,pt): return self.hit
        def SetCursorPos(self,x,y): self.events.append("move"); return True
        def GetCursorPos(self,pt): pt._obj.x,pt._obj.y=self.cursor; return True
        def SendInput(self,n,events,size):
            assert n==2 and size==40 and [p.body.mouse.flags for p in events]==[2,4]
            self.events.append("send")
            return 1 if self.stop else 2
    def fresh():
        a=Fake()
        a.events=[]
        w=Wire(a,c,(r"C:\Build\electron.exe","",""),741)
        w.main,w.pid,w.generation=29,500,100
        return a,w
    obj={"op":"check","kind":"fixture","parent":"18","hwnd":"18","x":5,"y":7,"w":20,"h":20}
    click={**obj,"op":"click"}
    a,w=fresh()
    w.act(obj); assert a.events==[]
    w.act(click); assert a.events==["move","send"]
    cases=(("foreground",{"foreground":99},[]),("hit_test",{"hit":99},[]),
        ("hit_test",{"drift":True},[]),("visibility",{"visible_ok":False},[]),
        ("cursor",{"cursor":(0,0)},["move"]),("sendinput",{"stop":True},["move","send"]))
    for why, patch, events in cases:
        a,w=fresh(); w.act(obj); a.__dict__.update(patch)
        try: w.act(click)
        except Guard as exc: assert guard(exc)==why and a.events==events
        else: raise AssertionError("unsafe native dispatch")
    a,w=fresh(); w.parent=18
    try: w.act(click)
    except Guard as e: assert guard(e)=="hit_test" and a.events==[]
    else: raise AssertionError("missing check")
    class Transcript:
        disarmed=False
        def bind(self, obj): assert obj=={"op":"bind"}
        def act(self,obj): assert not self.disarmed; raise Guard("hit_test")
        def drain(self): return True
        def close(self): return True
    out=BytesIO()
    assert session(BytesIO(b'{"op":"bind"}\n{"op":"check"}\n{"op":"finish"}\n'),out,Transcript())==0
    assert out.getvalue()==b"bound\nguard hit_test\nclosed\n"
    print("offline pointer checks passed (ABI, framed requests, no-input negatives, process drain)")
    return 0


if __name__=="__main__":
    try:
        if sys.argv[1:]==["--self-test"]:
            sys.exit(self_test())
        if sys.argv[1:]:
            sys.exit(2)
        sys.exit(native(sys.stdin.buffer,sys.stdout.buffer))
    except Exception:
        sys.exit(2)

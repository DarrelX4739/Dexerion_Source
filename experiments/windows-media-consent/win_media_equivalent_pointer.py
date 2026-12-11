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
import time
import types

V3_GIT="ef25020e72e8b04cce6350660b38e706b5db592e"
V3_SHA="a0767cb5b4f65ca4ce47c07f615e2c194bc3a92c6163d578d24cd0f25e639d75"
DPI_GIT="48d7120c922a0c69074bd933662050acee90ed5c"
DPI_SHA="d29ff73859e9ba6b7c1f8134bc178c93b4f9e3346e61dcf307867ea8e493a032"
PRESS_WAIT_NS=3_000_000_000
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


def peer(name,blob,sha):
    here=Path(__file__).parent
    with (here/name).open("rb") as file:
        raw=file.read(65537)
    need(len(raw)<=65536 and hashlib.sha256(raw).hexdigest()==sha and
         hashlib.sha1(b"blob "+str(len(raw)).encode("ascii")+b"\0"+raw,
                      usedforsecurity=False).hexdigest()==blob,"native_helper")
    trusted=types.ModuleType("_pinned_dex_"+name.removesuffix(".py"))
    trusted.__file__=str(here/name)
    # Decode the independently qualified exact bytes in memory, never arbitrary imports.
    exec(compile(raw,trusted.__file__,"exec"),trusted.__dict__)
    return trusted


def exact_peers():
    checked=peer("qualify_win32_check.py",V3_GIT,V3_SHA)
    need(checked.verify_peer(checked.load_peer()),"native_helper")
    return checked,peer("win_media_dpi_observer.py",DPI_GIT,DPI_SHA)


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
    need(set(obj)=={"op","kind","parent","hwnd","x","y","w","h","points"} and
         obj["op"] in ("check","position","press") and obj["kind"] in ("fixture","modal") and
         number(obj["w"],1,8192) and number(obj["h"],1,8192) and
         number(obj["x"],0,obj["w"]-1) and number(obj["y"],0,obj["h"]-1),"bad_argument")
    points=obj["points"]
    need(type(points) is list and len(points)==3 and
         all(type(p) is list and len(p)==2 and number(p[0],0,obj["w"]-1) and number(p[1],0,obj["h"]-1) for p in points)
         and points[0]==[obj["x"],obj["y"]],"bad_argument")
    a,b,c=points
    need((b[0]-a[0])*(c[1]-a[1])!=(b[1]-a[1])*(c[0]-a[0]),"bad_argument")
    return (obj["kind"],hwndval(obj["parent"]),hwndval(obj["hwnd"]),obj["x"],obj["y"],
            obj["w"],obj["h"],tuple(map(tuple,points)))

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
    def __init__(self, api, checked, dpi, images, nodepid, clock=time.monotonic_ns):
        self.api,self.checked,self.dpi,self.images,self.nodepid,self.clock=api,checked,dpi,images,nodepid,clock
        self.handles=[]
        self.main=None
        self.pid=self.generation=self.parent=None
        self.proof=None
        self.clicked=set()
        self.positioned=set()
        self.arm=None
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
        kind,parent,hwnd,x,y,w,h,pts=t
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
        # The observer PMv2 thread and target HWND are distinct. Only exact
        # target PMv2 or PMv1 at 96 with proven equivalent coordinates may proceed.
        raw=self.dpi.sample(api,c,hwnd,w,h,pts,
            getattr(C,"set_last_error",None),getattr(C,"get_last_error",None))
        data,private_geometry=raw
        need(data["targetContext"] in ("pm_v2","pm_v1") and data["nativeDpi"]==96,"window_dpi")
        need(data["observerPmV2"] is True and data["sameForeground"] is True and
             all(data[key] is True for key in self.dpi.BITS),"hit_test")
        need(api.GetForegroundWindow()==hwnd and api.window_owner(hwnd)==(self.pid,wt) and
             api.process_still(self.main,self.pid) and api.generation(self.main)==self.generation,"foreground")
        return wt,private_geometry

    @staticmethod
    def cursor_point(proof):
        # Reviewed fingerprint element 5 is the set of screen points calculated
        # by ClientToScreen; element 0 of the set is the exact DOM button center.
        x,y=proof[1][5][0]
        return x,y

    def cursor_is(self, expected):
        move=self.checked.Point()
        return self.api.GetCursorPos(C.byref(move)) and (move.x,move.y)==expected

    def act(self,obj):
        need(not self.disarmed and self.main,"native_helper")
        t=target(obj)
        kind,parent,hwnd,*_=t
        op=obj["op"]
        if self.parent is None:
            need(op=="check" and kind=="fixture","bad_argument")
            self.parent=parent
        need(self.parent==parent and hwnd not in self.clicked and
             (kind=="fixture" or self.parent in self.clicked),"bad_argument")
        a=self.api
        try:
            prior=a.enter_pm()
        except Exception:
            raise Guard("dpi_context")
        try:
            before=self.prove(t)
            need(self.prove(t)==before,"hit_test")
            if op=="check":
                need(self.arm is None and hwnd not in self.positioned,"bad_argument")
                self.proof=(t,before)
                return
            need(self.proof==(t,before) and len(self.clicked)<3,"hit_test")
            screen=self.cursor_point(before)
            if op=="position":
                need(self.arm is None and hwnd not in self.positioned,"bad_argument")
                self.positioned.add(hwnd)
                need(a.SetCursorPos(*screen),"cursor")
                need(self.cursor_is(screen),"cursor")
                need(self.prove(t)==before,"hit_test")
                need(self.cursor_is(screen),"cursor")
                self.arm=(t,before,self.clock()+PRESS_WAIT_NS)
                return
            need(self.arm is not None and self.arm[:2]==(t,before) and self.clock()<=self.arm[2],"hit_test")
            # No new movement in PRESS. Only the one position acknowledgment followed
            # by Node's refreshed owned DOM challenge can result in this exact pair.
            deadline=self.arm[2]
            self.arm=None
            self.proof=None
            self.clicked.add(hwnd)
            need(input_abi(),"input_abi")
            need(self.cursor_is(screen),"cursor")
            need(self.prove(t)==before,"hit_test")
            need(self.clock()<=deadline,"hit_test")
            need(self.cursor_is(screen),"cursor")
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
    checked,dpi=exact_peers()
    need(checked.admitted() and not sys.stdin.isatty() and input_abi(),"native_helper")
    api=checked.Native()
    checked.bind(api,"ntdll.dll",{"NtQueryInformationProcess":(I,H,U,H,U,P(U))})
    need(C.sizeof(dpi.WindowInfo)==60,"native_helper")
    checked.bind(api,"user32.dll",{"GetWindow":(H,H,U),"GetCursorPos":(I,P(checked.Point)),
         "SetCursorPos":(I,I,I),"SendInput":(U,U,P(Input),I),
         "GetWindowInfo":(I,H,P(dpi.WindowInfo)),"MapWindowPoints":(I,H,H,P(checked.Point),U),
         "ScreenToClient":(I,H,P(checked.Point)),
         "PhysicalToLogicalPointForPerMonitorDPI":(I,H,P(checked.Point)),
         "LogicalToPhysicalPointForPerMonitorDPI":(I,H,P(checked.Point))})
    return session(stream,out,Wire(api,checked,dpi,installed(os.environ,checked),os.getppid()))


def self_test():
    c,dpi=exact_peers()
    assert input_abi()
    assert [p.body.mouse.flags for p in packet()]==[2,4]
    obj={"op":"check","kind":"fixture","parent":"18","hwnd":"18","x":5,"y":7,"w":20,"h":20,
         "points":[[5,7],[6,7],[5,8]]}
    assert target(obj)==("fixture",18,18,5,7,20,20,((5,7),(6,7),(5,8)))
    for pts in ([[5,7],[5,7],[5,8]],[[5,7],[6,8],[7,9]],[[6,7],[7,7],[6,8]],[[5,7],[22,7],[5,8]]):
        try: target({**obj,"points":pts})
        except Guard as e: assert guard(e)=="bad_argument"
        else: raise AssertionError("bad fixture points")
    for raw in (b'{"op":"press","op":"check"}\n',b'e\n',b'[]\n',b'x'*385+b'\n',b'{"op":"finish"}'):
        try: frame(BytesIO(raw))
        except Guard as e: assert guard(e)=="bad_argument"
        else: raise AssertionError("accepted malformed private frame")
    class Fake:
        visible_ok=True
        foreground=18
        cursor=(25,27)
        hit=18
        drift=0
        stop=False
        target_ctx="pm_v1"
        dpi=96
        changed=False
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
        def SetCursorPos(self,x,y): self.events.append("move"); return True
        def GetCursorPos(self,pt): pt._obj.x,pt._obj.y=self.cursor; return True
        def SendInput(self,n,events,size):
            assert n==2 and size==40 and [p.body.mouse.flags for p in events]==[2,4]
            self.events.append("send")
            return 1 if self.stop else 2
    class Diag:
        BITS=dpi.BITS
        def sample(self,a,c,hwnd,w,h,pts,*_):
            assert pts==((5,7),(6,7),(5,8))
            data={"targetContext":a.target_ctx,"nativeDpi":a.dpi,"observerPmV2":True,
                  "sameForeground":True,**{k:True for k in self.BITS}}
            data["logicalIdentity"]=not a.changed
            data["ownHit"]=(a.hit==hwnd)
            return data,(a.target_ctx,a.dpi,(),(),(),tuple((x+20+a.drift,y+20) for x,y in pts))
    def fresh():
        a=Fake()
        a.events=[]
        clock=[100]
        w=Wire(a,c,Diag(),(r"C:\Build\electron.exe","",""),741,lambda:clock[0])
        w.main,w.pid,w.generation=29,500,100
        return a,w,clock
    move={**obj,"op":"position"}
    press={**obj,"op":"press"}
    for ctx in ("pm_v1","pm_v2"):
        a,w,_=fresh(); a.target_ctx=ctx
        w.act(obj); assert a.events==[]
        w.act(move); assert a.events==["move"]
        w.act(press); assert a.events==["move","send"]
        try: w.act(press)
        except Guard as e: assert guard(e)=="bad_argument" and a.events==["move","send"]
        else: raise AssertionError("duplicate press")
    cases=(("foreground",{"foreground":99},[]),("hit_test",{"hit":99},[]),
        ("hit_test",{"drift":1},[]),("visibility",{"visible_ok":False},[]),
        ("cursor",{"cursor":(0,0)},["move"]),("window_dpi",{"dpi":120},[]),
        ("window_dpi",{"target_ctx":"unaware"},[]),("hit_test",{"changed":True},[]))
    for why, patch, events in cases:
        a,w,_=fresh(); w.act(obj); a.__dict__.update(patch)
        try: w.act(move)
        except Guard as e: assert guard(e)==why and a.events==events
        else: raise AssertionError("unsafe position")
    for why,patch,expired in [("hit_test",{"drift":1},False),("foreground",{"foreground":99},False),
                             ("cursor",{"cursor":(0,0)},False),("hit_test",{},True)]:
        a,w,clock=fresh(); w.act(obj);w.act(move);a.__dict__.update(patch)
        if expired: clock[0]+=PRESS_WAIT_NS+1
        try: w.act(press)
        except Guard as e: assert guard(e)==why and a.events==["move"]
        else: raise AssertionError("unsafe press")
    a,w,_=fresh(); w.act(obj)
    try: w.act(press)
    except Guard as e: assert guard(e)=="hit_test" and a.events==[]
    else: raise AssertionError("missing position")
    a,w,_=fresh();w.act(obj);w.act(move);a.stop=True
    try: w.act(press)
    except Guard as e: assert guard(e)=="sendinput" and a.events==["move","send"]
    else: raise AssertionError("paired input count")
    class Transcript:
        disarmed=False
        def bind(self, obj): assert obj=={"op":"bind"}
        def act(self,obj): assert not self.disarmed; raise Guard("hit_test")
        def drain(self): return True
        def close(self): return True
    out=BytesIO()
    assert session(BytesIO(b'{"op":"bind"}\n{"op":"check"}\n{"op":"finish"}\n'),out,Transcript())==0
    assert out.getvalue()==b"bound\nguard hit_test\nclosed\n"
    print("Offline equivalent-pointer checks passed: exact peers, separate CHECK/POSITION/PRESS, 96 dpi equivalence, expiry/no-retry.")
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

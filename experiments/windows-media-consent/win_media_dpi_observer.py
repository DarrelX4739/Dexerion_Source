"""Read-only coordinate and DPI diagnosis for one exact synthetic stock app."""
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

H,I,U,S=C.c_void_p,C.c_int32,C.c_uint32,C.c_size_t
P=C.POINTER
AWARENESS=(("pm_v2",-4),("pm_v1",-3),("system",-2),("unaware_gdi_scaled",-5),("unaware",-1))
BITS=("clientGeometry","mapMatches","inverseMatches","logicalRoundTrip","logicalIdentity","ownHit")


V3_GIT="ef25020e72e8b04cce6350660b38e706b5db592e"
V3_SHA="a0767cb5b4f65ca4ce47c07f615e2c194bc3a92c6163d578d24cd0f25e639d75"

class Guard(Exception):
    pass


def need(value,tag):
    if not value:
        raise Guard(tag)
    return value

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

def image(api, actual, expected, checked):
    # Preserve the V3 full-drive check and exact native ordinal comparison.
    return api.CompareStringOrdinal(checked.image_key(actual),-1,checked.image_key(expected),-1,True)==2

def pidval(x):
    return type(x) is int and 4<x<=0x7fffffff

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

class Irect(C.Structure):
    _fields_=[(k,I) for k in ("left","top","right","bottom")]


class WindowInfo(C.Structure):
    _fields_=[("size",U),("outer",Irect),("client",Irect)]+[(k,U) for k in
        ("style","ex_style","status","border_x","border_y")]+[("atom",C.c_uint16),("creator_version",C.c_uint16)]


def input_frame(stream):
    data=stream.readline(513)
    if not data:
        return None
    need(len(data)<=512 and data.endswith(b"\n"),"bad_argument")
    try:
        value=json.loads(data.decode("ascii"),object_pairs_hook=unique)
    except (ValueError,RecursionError):
        raise Guard("bad_argument")
    return need(type(value) is dict,"bad_argument") and value


def integer(n,lo,hi): return type(n) is int and lo<=n<=hi


def request(obj):
    need(type(obj) is dict and set(obj)=={"op","pid","wrapper","hwnd","w","h","points"} and
         obj["op"]=="begin" and pidval(obj["pid"]) and pidval(obj["wrapper"]) and
         integer(obj["w"],1,8192) and integer(obj["h"],1,8192),"bad_argument")
    pts=obj["points"]
    need(type(pts) is list and len(pts)==3 and all(type(p) is list and len(p)==2 and
         integer(p[0],0,obj["w"]-1) and integer(p[1],0,obj["h"]-1) for p in pts),"bad_argument")
    a,b,c=pts
    need((b[0]-a[0])*(c[1]-a[1])!=(b[1]-a[1])*(c[0]-a[0]),"bad_argument")
    return obj["pid"],obj["wrapper"],hwndval(obj["hwnd"]),obj["w"],obj["h"],tuple(map(tuple,pts))


def dims(rect): return (rect.left,rect.top,rect.right,rect.bottom)


def xy(point): return (point.x,point.y)


def map_points(api, Point, hwnd, pts, clear, last):
    values=(Point*3)(*(Point(x,y) for x,y in pts))
    clear(0)
    amount=api.MapWindowPoints(hwnd,None,values,3)
    # A successful map may have zero translation. Zero + nonzero error is failure.
    return tuple(map(xy,values)) if amount!=0 or last()==0 else None


def awareness(api,handle):
    matches=[label for label,n in AWARENESS if api.AreDpiAwarenessContextsEqual(handle,H(n))]
    return matches[0] if len(matches)==1 else "unknown"


def sample(api,c,hwnd,w,h,pts,clear,last):
    ctx=need(api.GetWindowDpiAwarenessContext(hwnd),"window_dpi")
    dpi=api.GetDpiForWindow(hwnd)
    need(integer(dpi,48,960),"window_dpi")
    old,rect=WindowInfo(),c.Rect()
    old.size=C.sizeof(old)
    need(api.GetClientRect(hwnd,C.byref(rect)) and api.GetWindowInfo(hwnd,C.byref(old)),"hit_test")
    x0,y0,x1,y1=dims(old.client)
    expected=tuple((x0+x,y0+y) for x,y in pts)
    actual=[]
    for (x,y) in pts:
        p=c.Point(x,y)
        actual.append(xy(p) if api.ClientToScreen(hwnd,C.byref(p)) else None)
    actual=tuple(actual)
    mapped=map_points(api,c.Point,hwnd,pts,clear,last)
    inv=[]; logical=[]; roundtrip=[]; hits=[]
    for value in actual:
        if value is None:
            inv.append(None);logical.append(None);roundtrip.append(None);hits.append(False)
            continue
        p=c.Point(*value)
        inv.append(xy(p) if api.ScreenToClient(hwnd,C.byref(p)) else None)
        p=c.Point(*value)
        lg=xy(p) if api.PhysicalToLogicalPointForPerMonitorDPI(hwnd,C.byref(p)) else None
        logical.append(lg)
        roundtrip.append(xy(p) if lg is not None and api.LogicalToPhysicalPointForPerMonitorDPI(hwnd,C.byref(p)) else None)
        hit=api.WindowFromPoint(c.Point(*value))
        hits.append(bool(hit and api.GetAncestor(hit,c.GA_ROOT)==hwnd))
    record={"targetContext":awareness(api,ctx),"nativeDpi":dpi,"observerPmV2":True,
        "sameForeground":True,"clientGeometry":dims(rect)==(0,0,w,h) and
        (x1-x0,y1-y0)==(w,h) and actual==expected,
        "mapMatches":mapped is not None and mapped==actual,
        "inverseMatches":tuple(inv)==pts,
        "logicalRoundTrip":all(a is not None and a==b for a,b in zip(actual,roundtrip)),
        "logicalIdentity":all(a is not None and a==b for a,b in zip(actual,logical)),
        "ownHit":all(hits)}
    fingerprint=(record["targetContext"],dpi,dims(rect),dims(old.client),dims(old.outer),
                 actual,mapped,tuple(inv),tuple(logical),tuple(roundtrip),tuple(hits))
    return record,fingerprint


def observation(first,second):
    left,fp=first
    right,fp2=second
    need((left["targetContext"],left["nativeDpi"])==(right["targetContext"],right["nativeDpi"]),"window_dpi")
    return {**right,**{key:bool(left[key] and right[key]) for key in BITS},"stableGeometry":fp==fp2}


class Owned:
    def __init__(self,api,c,images,nodepid):
        self.api,self.c,self.images,self.nodepid=api,c,images,nodepid
        self.handles=[]
        self.main=self.pid=self.hwnd=self.birth=self.tid=None
    def get(self,pid,expected):
        api,c=self.api,self.c
        handle=need(api.OpenProcess(c.QUERY_SYNC,False,pid),"process")
        self.handles.append(handle)
        need(api.process_still(handle,pid),"process")
        birth=api.generation(handle)
        need(image(api,api.process_image(handle),expected,c),"image")
        return handle,birth
    def bind(self,obj):
        self.pid,wrapper,self.hwnd,self.w,self.h,self.pts=request(obj)
        app,node,cmd=self.images
        _,n_birth=self.get(self.nodepid,node)
        self.main,self.birth=self.get(self.pid,app)
        p=parent_of(self.api,self.main,self.pid)
        # Playwright 1.65 uses an exact cmd.exe child on Windows. Direct proof is
        # also safe when launcher and main coincide, but never silently assumed.
        if wrapper==self.pid:
            need(p==self.nodepid and n_birth<=self.birth,"process")
        else:
            shell,s_birth=self.get(wrapper,cmd)
            need(p==wrapper and parent_of(self.api,shell,wrapper)==self.nodepid and
                 n_birth<=s_birth<=self.birth,"process")
        self.api.desktop()
    def prove(self):
        a,c=self.api,self.c
        need(a.current_pm() and a.process_still(self.main,self.pid) and a.generation(self.main)==self.birth,"process")
        need(image(a,a.process_image(self.main),self.images[0],c),"image")
        owner,tid=a.window_owner(self.hwnd)
        need(owner==self.pid and tid>0 and (self.tid is None or self.tid==tid),"process")
        self.tid=tid
        need(a.GetWindow(self.hwnd,4) is None and a.GetAncestor(self.hwnd,c.GA_ROOT)==self.hwnd and
             a.GetForegroundWindow()==self.hwnd and a.visible(self.hwnd),"foreground")
    def measure(self):
        a,c=self.api,self.c
        previous=a.enter_pm()
        try:
            self.prove()
            found=sample(a,c,self.hwnd,self.w,self.h,self.pts,C.set_last_error,C.get_last_error)
            self.prove()
            return found
        finally:
            need(a.restore_pm(previous),"dpi_context")
    def drained(self):
        return self.main is not None and self.api.WaitForSingleObject(self.main,2800)==0
    def close(self):
        ok=True
        for handle in reversed(self.handles):
            try: ok=bool(self.api.CloseHandle(handle)) and ok
            except Exception: ok=False
        self.handles.clear()
        return ok


def publish(out,data):
    out.write(json.dumps(data,separators=(",",":"),ensure_ascii=True).encode("ascii")+b"\n")
    out.flush()


def session(stream,out,owned):
    try:
        try:
            owned.bind(input_frame(stream))
            native=owned.measure()
        except Exception:
            publish(out,{"status":"unverified"})
            control=input_frame(stream)
        else:
            publish(out,{"status":"ready"})
            control=input_frame(stream)
            if control=={"op":"sample"}:
                try:
                    public=observation(native,owned.measure())
                except Exception:
                    publish(out,{"status":"unverified"})
                else:
                    publish(out,{"status":"observed","proof":public})
                control=input_frame(stream)
        if control!={"op":"finish"}:
            return 2
        # If a trusted main handle was opened, require exact process exit before returning.
        closed=owned.drained() if owned.main is not None else True
        released=owned.close()
        publish(out,{"status":"closed" if closed and released else "unverified"})
        return 0 if closed and released else 2
    finally:
        owned.close()


def main(stream,out):
    c=exact_peer()
    need(c.admitted() and not sys.stdin.isatty() and C.sizeof(WindowInfo)==60 and C.sizeof(Basic)==48,"native_helper")
    a=c.Native()
    c.bind(a,"ntdll.dll",{"NtQueryInformationProcess":(I,H,U,H,U,P(U))})
    c.bind(a,"user32.dll",{"GetWindow":(H,H,U),"GetWindowInfo":(I,H,P(WindowInfo)),
          "MapWindowPoints":(I,H,H,P(c.Point),U),"ScreenToClient":(I,H,P(c.Point)),
          "PhysicalToLogicalPointForPerMonitorDPI":(I,H,P(c.Point)),
          "LogicalToPhysicalPointForPerMonitorDPI":(I,H,P(c.Point))})
    return session(stream,out,Owned(a,c,installed(os.environ,c),os.getppid()))


def self_test():
    c=exact_peer()
    assert C.sizeof(WindowInfo)==60 and WindowInfo.client.offset==20 and C.sizeof(Basic)==48
    samples=((5,6),(9,6),(5,10))
    o={"op":"begin","pid":800,"wrapper":802,"hwnd":"44","w":120,"h":80,"points":[list(x) for x in samples]}
    assert request(o)==(800,802,44,120,80,samples)
    for xs in ([[0,0],[3,3],[5,5]],[[0,0],[3,0],[5,80]],[[0,0],[False,1],[5,4]]):
        try: request({**o,"points":xs})
        except Guard: pass
        else: raise AssertionError("invalid points")
    class Fake:
        dx=110;dy=200;ctx=-3;err=0;dpi=96;shift_logical=0;map_delta=0;inverse_delta=0;hit=44
        def GetWindowDpiAwarenessContext(self,hwnd): return self.ctx
        def AreDpiAwarenessContextsEqual(self,ctx,check): return H(ctx).value==check.value
        def GetDpiForWindow(self,hwnd): return self.dpi
        def GetClientRect(self,hwnd,r):
            r._obj.right=120;r._obj.bottom=80;return 1
        def GetWindowInfo(self,hwnd,w):
            assert w._obj.size==60
            w._obj.client=Irect(self.dx,self.dy,self.dx+120,self.dy+80)
            return 1
        def ClientToScreen(self,hwnd,v):
            v._obj.x+=self.dx;v._obj.y+=self.dy;return 1
        def MapWindowPoints(self,hwnd,to,values,n):
            assert n==3 and to is None and hwnd==44
            for v in values:v.x+=self.dx+self.map_delta;v.y+=self.dy
            return 0
        def ScreenToClient(self,hwnd,v):
            v._obj.x-=self.dx+self.inverse_delta;v._obj.y-=self.dy;return 1
        def PhysicalToLogicalPointForPerMonitorDPI(self,hwnd,v):
            v._obj.x+=self.shift_logical;return 1
        def LogicalToPhysicalPointForPerMonitorDPI(self,hwnd,v):
            v._obj.x-=self.shift_logical;return 1
        def WindowFromPoint(self,v): return self.hit
        def GetAncestor(self,hwnd,flag): assert flag==2;return hwnd
    a=Fake()
    run=lambda:sample(a,c,44,120,80,samples,lambda e:None,lambda:a.err)
    base=run()
    assert base[0]["targetContext"]=="pm_v1" and base[0]["nativeDpi"]==96 and all(base[0][k] for k in BITS)
    assert observation(base,run())["stableGeometry"]
    a.shift_logical=1
    assert run()[0]["logicalRoundTrip"] and not run()[0]["logicalIdentity"]
    assert not observation(base,run())["stableGeometry"]
    a.map_delta=2; a.inverse_delta=2
    assert not run()[0]["mapMatches"] and not run()[0]["inverseMatches"]
    a.map_delta=0;a.err=5;a.hit=55
    assert not run()[0]["mapMatches"] and not run()[0]["ownHit"]
    a.err=0;a.dx=0;a.dy=0
    assert run()[0]["mapMatches"]  # Explicit legitimate zero translation.
    assert not observation(base,run())["stableGeometry"]
    class Transcript:
        main=None
        def bind(self,obj): assert obj==o
        def measure(self): return base
        def drained(self): return True
        def close(self): return True
    wire=b"\n".join(json.dumps(x).encode("ascii") for x in (o,{"op":"sample"},{"op":"finish"}))+b"\n"
    out=BytesIO()
    assert session(BytesIO(wire),out,Transcript())==0
    rows=list(map(json.loads,out.getvalue().splitlines()))
    assert rows[0]=={"status":"ready"} and rows[-1]=={"status":"closed"} and rows[1]["proof"]["stableGeometry"]
    assert all(k not in rows[1]["proof"] for k in ("hwnd","x","y","points","pid"))
    class AbortBeforeSecond(Transcript):
        attempts=0
        def measure(self):
            self.attempts+=1
            assert self.attempts==1
            return base
    halt=AbortBeforeSecond()
    early=BytesIO(json.dumps(o).encode("ascii")+b'\n{"op":"finish"}\n')
    out=BytesIO()
    assert session(early,out,halt)==0 and halt.attempts==1
    assert out.getvalue()==b'{"status":"ready"}\n{"status":"closed"}\n'

    print("offline DPI observer checks passed (owned query framing, three-point map/inverse/identity, stable geometry, redaction)")
    return 0


if __name__=="__main__":
    try:
        if sys.argv[1:]==["--self-test"]:
            sys.exit(self_test())
        if sys.argv[1:]:
            sys.exit(2)
        sys.exit(main(sys.stdin.buffer,sys.stdout.buffer))
    except Exception:
        sys.exit(2)

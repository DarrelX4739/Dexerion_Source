"""Opt-in DXCore runtime collector for the exact Windows OwnedJob. No CLI.

Uses Microsoft DirectX-Headers DXCore PID ABI (not the Learn page's
"handle" prose). A process stays alive, observed through the same retained
job-member handle, on both sides of every documented PID-based QueryState.
This is acquisition only; no host calibration is created here. Use on a
qualified private GPU host with an external timeout, never the stock VM.
"""
import ctypes as C
import os
import uuid
from time import perf_counter_ns

import gpu_dxcore_admission as guard
import windows_gpu_preflight as dxgi

H,U,I,B,Z,U64 = C.c_void_p,C.c_uint32,C.c_int32,C.c_uint8,C.c_size_t,C.c_uint64
GUID=dxgi.Guid
LUID=dxgi.Luid
FACTORY="78ee5945-c36e-4b13-a669-005dd11c0f06"
ADAPTER1="a0783366-cfa3-43be-9d79-55b2da97c63c"
D3D11="8c47866b-7583-450d-f0f0-6bada895af4b"
WAIT_TIMEOUT=258
SYSTEM32=0x800
RUNTIME=5
ENGINE_NAMES={
    "3d":"3D","graphics":"3D","copy":"Copy","compute":"Compute",
    "video decode":"VideoDecode","videodecode":"VideoDecode",
    "video encode":"VideoEncode","videoencode":"VideoEncode",
    "video processing":"VideoProcessing","videoprocessing":"VideoProcessing",
    "other":"Other",}
class Index(C.Structure):
    _fields_=[("physical",U),("engine",U)]
class ProcessQuery(C.Structure):
    _fields_=[("index",Index),("pid",U)]
class ProcessResult(C.Structure):
    _fields_=[("running_us",U64),("process_succeeded",B)]
class NameIn(C.Structure):
    _fields_=[("index",Index),("characters",U),("buffer",H)]
class NameOut(C.Structure):
    _fields_=[("characters",U)]

def check_abi():
    guard.need(C.sizeof(H)==8 and C.sizeof(GUID)==16 and C.sizeof(LUID)==8
               and C.sizeof(dxgi.AdapterDesc1)==312 and C.sizeof(Index)==8
               and C.sizeof(ProcessQuery)==12 and ProcessQuery.pid.offset==8
               and C.sizeof(ProcessResult)==16 and ProcessResult.process_succeeded.offset==8
               and C.sizeof(NameIn)==24 and NameIn.buffer.offset==16 and C.sizeof(NameOut)==4,
               "GPU_UNSUPPORTED_ABI")

def guid(s):
    return GUID.from_buffer_copy(uuid.UUID(str(s)).bytes_le)
def luid(x):
    return (x.high & 0xFFFFFFFF,x.low)
def api_ok(rc):
    guard.need(rc==0,"GPU_NATIVE_CALL_UNAVAILABLE")
def release(p):
    if p:
        dxgi.com_method(p,2,U)(p)

def local_luid():
    """Allow one local, nonsoftware, known-vendor render adapter only."""
    factory=H()
    args=guid(dxgi.IID_DXGI_FACTORY1)
    lib=C.WinDLL("dxgi.dll",winmode=SYSTEM32)
    f=lib.CreateDXGIFactory1
    f.argtypes=[C.POINTER(GUID),C.POINTER(H)]
    f.restype=I
    chosen=[]
    try:
        api_ok(f(C.byref(args),C.byref(factory)))
        guard.need(bool(factory),"GPU_NATIVE_CALL_UNAVAILABLE")
        next_=dxgi.com_method(factory,12,I,U,C.POINTER(H))
        for n in range(32):
            adapter=H()
            status=next_(factory,n,C.byref(adapter))
            if status & 0xffffffff == dxgi.DXGI_ERROR_NOT_FOUND:
                guard.need(len(chosen)==1,"GPU_LOCAL_HARDWARE_NOT_UNIQUE")
                return chosen[0]
            try:
                api_ok(status)
                guard.need(bool(adapter),"GPU_NATIVE_CALL_UNAVAILABLE")
                d=dxgi.AdapterDesc1()
                get=dxgi.com_method(adapter,10,I,C.POINTER(dxgi.AdapterDesc1))
                api_ok(get(adapter,C.byref(d)))
                if d.flags & (dxgi.DXGI_ADAPTER_FLAG_REMOTE|dxgi.DXGI_ADAPTER_FLAG_SOFTWARE):
                    continue
                guard.need(d.flags==0 and d.vendor in dxgi.KNOWN_DESKTOP_GPU_VENDORS
                           and d.device>0 and any(luid(d.luid)),"GPU_UNQUALIFIED_LOCAL_ADAPTER")
                chosen.append(luid(d.luid))
            finally:
                release(adapter)
        raise guard.Hold("GPU_ADAPTER_ENUMERATION_BOUND")
    finally:
        release(factory)

class DXCore:
    def __init__(self, wanted):
        guard.need(os.name=="nt","GPU_REQUIRES_WINDOWS")
        check_abi()
        guard.need(local_luid()==wanted,"GPU_LUID_MISMATCH")
        self.ptr,self.lib=H(),C.WinDLL("dxcore.dll",winmode=SYSTEM32)
        factory=H()
        f=self.lib.DXCoreCreateAdapterFactory
        f.argtypes=[C.POINTER(GUID),C.POINTER(H)]
        f.restype=I
        try:
            api_ok(f(C.byref(guid(FACTORY)),C.byref(factory)))
            guard.need(bool(factory),"GPU_NATIVE_CALL_UNAVAILABLE")
            g=guid(ADAPTER1)
            l=LUID(wanted[1],C.c_int32(wanted[0]).value)
            get=dxgi.com_method(factory,4,I,C.POINTER(LUID),C.POINTER(GUID),C.POINTER(H))
            api_ok(get(factory,C.byref(l),C.byref(g),C.byref(self.ptr)))
            guard.need(bool(self.ptr),"GPU_NATIVE_CALL_UNAVAILABLE")
            self._verify_attributes(wanted)
        except BaseException:
            self.close()
            raise
        finally:
            release(factory)

    def meth(self,slot,typ,*args):
        return dxgi.com_method(self.ptr,slot,typ,*args)
    def _verify_attributes(self,wanted):
        p=self.ptr
        is_attr=self.meth(4,B,C.POINTER(GUID))
        guard.need(self.meth(3,B)(p)==1 and is_attr(p,C.byref(guid(D3D11)))==1
                   and luid(self.prop(0,LUID))==wanted and self.prop(11,B).value==1
                   and self.prop(15,U).value==1 and self.state_ok(RUNTIME),
                   "GPU_DXCORE_ADAPTER_UNQUALIFIED")
    def prop(self,property_id,typ):
        p=self.ptr
        out=typ()
        need_size=Z()
        guard.need(self.meth(5,B,U)(p,property_id)==1,"GPU_DXCORE_PROPERTY_UNSUPPORTED")
        api_ok(self.meth(7,I,U,C.POINTER(Z))(p,property_id,C.byref(need_size)))
        guard.need(need_size.value==C.sizeof(out),"GPU_DXCORE_PROPERTY_ABI")
        api_ok(self.meth(6,I,U,Z,H)(p,property_id,C.sizeof(out),C.byref(out)))
        return out
    def prop_with_input(self,property_id,inp,out):
        p=self.ptr
        guard.need(self.meth(5,B,U)(p,property_id)==1,"GPU_DXCORE_PROPERTY_UNSUPPORTED")
        f=self.meth(13,I,U,Z,H,Z,H)
        api_ok(f(p,property_id,C.sizeof(inp),C.byref(inp),C.sizeof(out),C.byref(out)))
    def state_ok(self,state):
        return self.meth(8,B,U)(self.ptr,state)==1
    def state(self,state,inp,out):
        p=self.ptr
        i,n=(None,0) if inp is None else (C.byref(inp),C.sizeof(inp))
        api_ok(self.meth(9,I,U,Z,H,Z,H)(p,state,n,i,C.sizeof(out),C.byref(out)))
    def epoch(self,expected_luid):
        self._verify_attributes(expected_luid)
        guard.need(self.state_ok(0),"GPU_DXCORE_EPOCH_UNVERIFIED")
        updating=B(255)
        self.state(0,None,updating)
        wddm,driver=self.prop(4,U).value,self.prop(1,U64).value
        guard.need(updating.value==0 and 2000<=wddm<10000 and driver>0,
                   "GPU_DXCORE_EPOCH_UNVERIFIED")
        return wddm,driver
    def engine_map(self):
        count=U()
        self.prop_with_input(16,U(0),count)
        guard.need(1<=count.value<=16,"GPU_DXCORE_ENGINE_COUNT")
        rows=[]
        for i in range(count.value):
            raw=(C.c_uint16*64)(*[0xFFFF]*64)
            inp=NameIn(Index(0,i),64,C.cast(raw,H))
            out=NameOut()
            self.prop_with_input(17,inp,out)
            chars=tuple(raw)
            guard.need(1<=out.characters<=64 and 0 in chars,"GPU_DXCORE_ENGINE_NAME")
            n=chars.index(0)
            guard.need(1<=n<=63 and out.characters in (n,n+1)
                       and all(32<=x<=126 for x in chars[:n]),"GPU_DXCORE_ENGINE_NAME")
            label=ENGINE_NAMES.get("".join(chr(x) for x in chars[:n]).strip().lower())
            guard.need(label is not None,"GPU_DXCORE_ENGINE_NAME_UNKNOWN")
            rows.append((i,label))
        return tuple(rows)
    def runtime(self,pid,node):
        guard.need(type(pid) is int and 0<pid<=0xFFFFFFFF and type(node) is int
                   and 0<=node<=63,"GPU_DXCORE_INPUT_INVALID")
        # Official source: input is {Index{uint32 physical, uint32 engine}, uint32 pid}.
        out=ProcessResult(0,0)
        self.state(RUNTIME,ProcessQuery(Index(0,node),pid),out)
        guard.need(out.process_succeeded==1,"GPU_DXCORE_PROCESS_QUERY_UNAVAILABLE")
        return out.running_us
    def close(self):
        p,self.ptr=self.ptr,H()
        release(p)

class Gpu:
    """Exact runner optional hook. Caller supplies a native-calibrated Host and
    its privately observed driver version, not user inputs or a claim from
    capability discovery. Always run this isolated with an external deadline.
    """
    def __init__(self,native,host,driver,*,clock=perf_counter_ns,reader=DXCore):
        guard.checked(host)
        guard.need(guard.u(driver) and driver>0,"GPU_DXCORE_EPOCH_UNVERIFIED")
        self.native,self.host,self.driver,self.clock,self.reader=native,host,driver,clock,reader
        self.gpu,self.job,self.hwnd=None,None,None
        self.owners={}
        self.begin=None
    def _check(self,pid,h,birth):
        j=self.job
        c,exit_,_=self.native._proc_times(j.api,h)
        guard.need(c==birth and c>0 and not exit_ and
                   j.api.WaitForSingleObject(h,0)==WAIT_TIMEOUT and j._in_job(h),
                   "GPU_PROCESS_GENERATION_UNVERIFIED")
    def _open(self,job,hwnd):
        guard.need(type(job) is self.native.OwnedJob and self.job is None
                   and job.job and job.pid and job.birth,"GPU_OWNED_JOB_REQUIRED")
        self.job,self.hwnd=job,hwnd
        job.assert_foreground(hwnd)
        self.gpu=self.reader(self.host.luid)
        guard.need(self.gpu.epoch(self.host.luid)==(self.host.wddm,self.driver)
                   and self.gpu.engine_map()==self.host.engines,"GPU_DXCORE_EPOCH_CHANGED")
        pids=job.job_pids()
        guard.need(1<=len(pids)<=64 and len(pids)*len(self.host.engines)<=256
                   and job.pid in pids,"GPU_ACQUISITION_LIMIT")
        for p in pids:
            h=job.api.OpenProcess(0x101000,False,p)
            guard.need(bool(h),"GPU_OWNED_PROCESS_OPEN_UNAVAILABLE")
            self.owners[p]=(h,0)
            born,_,_=self.native._proc_times(job.api,h)
            self._check(p,h,born)
            self.owners[p]=(h,born)
        guard.need(tuple(self.owners)==job.job_pids()
                   and self.owners[job.pid][1]==job.birth,"GPU_MEMBERSHIP_CHANGED")
    def _sample(self):
        j=self.job
        j.assert_foreground(self.hwnd)
        before=j.cpu_sample()
        guard.need(tuple(self.owners)==j.job_pids()
                   and before["active_processes"]==len(self.owners),"GPU_MEMBERSHIP_CHANGED")
        rows=[]
        for p,(h,b) in self.owners.items():
            for node,_ in self.host.engines:
                guard.need(self.clock()-before["left_ns"]<=guard.BOUND_NS,"GPU_ENDPOINT_TOO_SLOW")
                self._check(p,h,b)
                left=self.clock()
                value=self.gpu.runtime(p,node)
                right=self.clock()
                self._check(p,h,b)
                rows.append((p,b,node,left,right,value,True))
        j.assert_foreground(self.hwnd)
        after=j.cpu_sample()
        guard.need(tuple(self.owners)==j.job_pids()
                   and after["active_processes"]==len(self.owners)
                   and after["total_processes"]==before["total_processes"]
                   and after["right_ns"]-before["left_ns"]<=guard.BOUND_NS,
                   "GPU_ENDPOINT_MEMBERSHIP_OR_ALIGNMENT")
        return (before,after,tuple(rows))
    def _shape(self,sample,cpu):
        before,after,rows=sample
        guard.need(before["total_processes"]==cpu["total_processes"]==after["total_processes"]
                   and before["active_processes"]==cpu["active_processes"]==after["active_processes"]
                   and max(after["right_ns"],cpu["right_ns"])-min(before["left_ns"],cpu["left_ns"])
                       <=guard.BOUND_NS,"GPU_ENDPOINT_MEMBERSHIP_OR_ALIGNMENT")
        return guard.Snap(self.host.ticket,self.host.luid,cpu["left_ns"],cpu["right_ns"],
               cpu["total_processes"],tuple((p,b) for p,(_,b) in self.owners.items()),rows,True)
    def start(self,job,hwnd):
        try:
            self._open(job,hwnd)
            self.begin=self._sample()
        except BaseException:
            self.close()
            raise
    def stop(self,job,hwnd,first,last,_ram):
        guard.need(job is self.job and hwnd==self.hwnd and self.begin is not None,
                   "GPU_OWNED_JOB_REQUIRED")
        end=self._sample()
        guard.need(local_luid()==self.host.luid and
                   self.gpu.epoch(self.host.luid)==(self.host.wddm,self.driver)
                   and self.gpu.engine_map()==self.host.engines and
                   tuple(self.owners)==job.job_pids(),"GPU_DXCORE_EPOCH_CHANGED")
        q=guard.reduce(self.host,self._shape(self.begin,first),self._shape(end,last))
        return {"state":"observed_owned_per_engine_diagnostic","engines":q["engines"],
                "gpuTotal":None,"score":None}
    def close(self):
        g,self.gpu=self.gpu,None
        try:
            if g is not None:
                g.close()
        finally:
            j,self.job=self.job,None
            for h,_ in self.owners.values():
                j.api.CloseHandle(h)
            self.owners.clear()
            self.begin=None

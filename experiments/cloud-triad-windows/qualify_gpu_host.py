"""Fresh hardware calibration for the standalone runner; no hand-entered claims."""
from __future__ import annotations

import json
import os
from pathlib import Path
from secrets import token_hex
import subprocess
import sys
from time import perf_counter_ns,sleep

import gpu_dxcore_admission as proof
import native_gpu_dxcore as native
import d3d11_control as d3d

PHASE_NS=1_250_000_000
DRIVER_PROBE_NS=10_000_000
WORKER_LIMIT=22
KEYS={"host","driver","fullMap"}


def _need(ok):
    proof.need(ok,"gpu_native_control_required")


def phase(snapshot, work=None, *, clock=perf_counter_ns,wait=sleep):
    first=snapshot()
    start=clock()
    n=0
    while clock()-start<PHASE_NS:
        if work is not None:
            work()
            n+=1
        wait(.004)
    final=snapshot()
    span=clock()-start
    _need(PHASE_NS<=span<=PHASE_NS+200_000_000
          and (work is None or n>=12))
    result={}
    for index,t0 in first.items():
        dt=final[index]-t0
        _need(type(dt) is int and 0<=dt<=span//1000)
        result[index]=dt
    return (span,result)


def choose(early, active, late, warp):
    """Only a positive, distinguishable native engine receives a route."""
    a,b,c,w=(r[1] for r in (early,active,late,warp))
    _need(a.keys()==b.keys()==c.keys()==w.keys())
    # Normalize each interval to exactly 1s; round quiet upper and active lower.
    base=1_000_000_000
    for i in b:
        idle0=(a[i]*base+early[0]-1)//early[0]
        idle1=(c[i]*base+late[0]-1)//late[0]
        driving=b[i]*base//active[0]
        # WARP must not increment this *physical* target node.
        if w[i]==0 and driving-max(idle0,idle1)>=1000:
            yield i,(idle0,driving,idle1)


def rising_control(work,runtime):
    # After a real readback on the same native engine we require a positive
    # re-read in the bounded observation interval. This is a qualification
    # control for this driver epoch, not a universal driver guarantee.
    prev=runtime()
    after=work()
    while perf_counter_ns()-after<=DRIVER_PROBE_NS:
        value=runtime()
        if value>prev and perf_counter_ns()-after<=DRIVER_PROBE_NS:
            return True
        sleep(.0004)
    return False


def calibrate():
    _need(os.name=="nt")
    adapter=native.local_luid()
    counter=native.DXCore(adapter)
    hw=sw=None
    try:
        wddm,driver=counter.epoch(adapter)
        allnodes=counter.engine_map()
        pid=os.getpid()
        def snap():
            return {node:counter.runtime(pid,node) for node,_ in allnodes}
        hw=d3d.Control(adapter)
        for _ in range(12):
            hw.render()
        idle=phase(snap)
        active=phase(snap,hw.render)
        late=phase(snap)
        # Pulse observation prior to releasing the hardware context.
        # Calibrate one engine; unused engines are not declared absent/zero.
        possible={node:spans for node,spans in choose(idle,active,late,(idle[0],dict.fromkeys(snap(),0)))}
        matched={node:spans for node,spans in possible.items()
                 if all(rising_control(hw.render,lambda:counter.runtime(pid,node)) for _ in range(3))}
        _need(bool(matched))
        hw.close()
        hw=None
        # No hardware command is sent during the software-only negative phase.
        sw=d3d.Control(adapter,warp=True)
        for _ in range(6):
            sw.render()
        negative=phase(snap,sw.render)
        nodes={i:spans for i,spans in choose(idle,active,late,negative) if i in matched}
        _need(bool(nodes) and counter.epoch(adapter)==(wddm,driver) and
              counter.engine_map()==allnodes and native.local_luid()==adapter)
        candidate=max(nodes,key=lambda i:nodes[i][1])
        label=dict(allnodes)[candidate]
        h=proof.Host(token_hex(16),adapter,adapter,wddm,True,True,True,True,True,True,
                     1_000_000,nodes[candidate],DRIVER_PROBE_NS,((candidate,label),))
        proof.checked(h)
        return {"host":h._asdict(),"driver":driver,"fullMap":allnodes}
    finally:
        if hw is not None: hw.close()
        if sw is not None: sw.close()
        counter.close()


def parse_control(obj):
    _need(type(obj) is dict and set(obj)==KEYS and type(obj["host"]) is dict and
          set(obj["host"])==set(proof.Host._fields) and proof.u(obj["driver"],(1<<64)-1) and obj["driver"]>0)
    h=dict(obj["host"])
    for k in ("luid","control_luid","control_intervals_us"):
        _need(type(h[k]) is list)
        h[k]=tuple(h[k])
    full=obj["fullMap"]
    _need(type(full) is list and 1<=len(full)<=16 and type(h["engines"]) is list and len(h["engines"])==1)
    def rows(x):
        out=[]
        for row in x:
            _need(type(row) is list and len(row)==2 and proof.u(row[0],63) and row[1] in proof.ENGINE_CLASSES)
            out.append(tuple(row))
        _need(len({r[0] for r in out})==len(out))
        return tuple(out)
    full=rows(full)
    h["engines"]=rows(h["engines"])
    _need(all(x in full for x in h["engines"]))
    host=proof.Host(**h)
    proof.checked(host)
    return host,obj["driver"],full


def from_worker(launch=subprocess.run):
    f=Path(__file__).resolve()
    p=launch([sys.executable,"-E","-s",str(f),"--native-control"],cwd=str(f.parent),
             capture_output=True,check=False,timeout=WORKER_LIMIT)
    _need(p.returncode==0 and type(p.stdout) is bytes and 0<len(p.stdout)<=8192)
    return parse_control(json.loads(p.stdout.decode("ascii",errors="strict")))


def gpu_factory(win32_native):
    host,version,full=from_worker()
    class ScopedEngine:
        def __init__(self,luid):
            self.actual=native.DXCore(luid)
        def epoch(self,luid): return self.actual.epoch(luid)
        def engine_map(self):
            _need(self.actual.engine_map()==full)
            return host.engines
        def runtime(self,pid,node): return self.actual.runtime(pid,node)
        def close(self): self.actual.close()
    return lambda:native.Gpu(win32_native,host,version,reader=ScopedEngine)


if __name__=="__main__":
    if sys.argv[1:]!=["--native-control"]:
        raise SystemExit(2)
    try:
        print(json.dumps(calibrate(),separators=(",",":"),allow_nan=False))
    except Exception:
        raise SystemExit(1) from None

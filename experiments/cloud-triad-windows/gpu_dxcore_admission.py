"""Bounded DXCore GPU observer admission. Pure; no native calls or stored data."""
import re
from collections import defaultdict
from typing import NamedTuple

BOUND_NS = 50_000_000
MAX_DELAY_NS = 10_000_000  # Must be separately bounded by native timed controls.
MIN_WINDOW_NS, MAX_WINDOW_NS = 60_000_000_000, 60_500_000_000
ENGINE_CLASSES = frozenset(("3D","Copy","Compute","VideoDecode","VideoEncode","VideoProcessing","Other"))
class Hold(ValueError): pass
class Host(NamedTuple):
    ticket: str
    luid: tuple                     # UInt32 (high bits, low bits), kept private.
    control_luid: tuple
    wddm: int
    known_hardware: bool
    one_physical: bool
    unsupported_flags_absent: bool
    driver_stable: bool
    warp_negative: bool
    d3d_control_complete: bool
    phase_duration_us: int
    control_intervals_us: tuple     # Equal-length idle/active/idle engine deltas.
    driver_bound_ns: int
    engines: tuple                 # Qualified (native node, allowlisted label).
class Snap(NamedTuple):
    ticket: str
    luid: tuple
    cpu_l: int
    cpu_r: int
    lifetime_count: int
    expected_generations: tuple
    rows: tuple                    # (pid,birth,node,leftQpcNs,rightQpcNs,timeUs,true).
    stable_job_and_foreground: bool

def need(x, reason):
    if not x:
        raise Hold(reason)

def u(x, upper=(1<<63)-1):
    return type(x) is int and 0<=x<=upper

def checked(h):
    need(type(h) is Host and type(h.ticket) is str and
         re.fullmatch("[a-f0-9]{32}",h.ticket) is not None
         and type(h.luid) is tuple and len(h.luid)==2 and any(h.luid)
         and all(u(x,(1<<32)-1) for x in h.luid) and h.luid==h.control_luid
         and u(h.wddm,9999) and h.wddm>=2000
         and all(x is True for x in (h.known_hardware,h.one_physical,
               h.unsupported_flags_absent,h.driver_stable,h.warp_negative,h.d3d_control_complete)),
         "GPU_HARDWARE_CONTROL_NOT_QUALIFIED")
    need(u(h.phase_duration_us,10_000_000) and h.phase_duration_us>=1_000_000
         and type(h.control_intervals_us) is tuple and len(h.control_intervals_us)==3
         and all(u(x,h.phase_duration_us) for x in h.control_intervals_us)
         and h.control_intervals_us[1]-max(h.control_intervals_us[0],h.control_intervals_us[2])>=1000
         and u(h.driver_bound_ns,MAX_DELAY_NS),"GPU_TIMED_CONTROL_NOT_QUALIFIED")
    need(type(h.engines) is tuple and 1<=len(h.engines)<=16,"GPU_ENGINE_MAP_NOT_QUALIFIED")
    nodes={}
    for q in h.engines:
        need(type(q) is tuple and len(q)==2,"GPU_ENGINE_MAP_NOT_QUALIFIED")
        i,k=q
        need(u(i,63) and i not in nodes and type(k) is str and k in ENGINE_CLASSES,
             "GPU_ENGINE_MAP_NOT_QUALIFIED")
        nodes[i]=k
    return nodes

def collect_shape(h,nodes,s):
    need(type(s) is Snap and s.ticket==h.ticket and s.luid==h.luid
         and s.stable_job_and_foreground is True and u(s.cpu_l) and u(s.cpu_r)
         and s.cpu_l<=s.cpu_r<=s.cpu_l+BOUND_NS and u(s.lifetime_count,4096)
         and type(s.expected_generations) is tuple and 1<=len(s.expected_generations)<=64
         and s.lifetime_count>=len(s.expected_generations),"GPU_SCOPE_NOT_VERIFIED")
    pids={}
    for g in s.expected_generations:
        need(type(g) is tuple and len(g)==2,"GPU_SCOPE_NOT_VERIFIED")
        p,b=g
        need(u(p,(1<<32)-1) and p>0 and p not in pids and u(b) and b>0,
             "GPU_SCOPE_NOT_VERIFIED")
        pids[p]=b
    need(type(s.rows) is tuple and len(s.rows)==len(pids)*len(nodes)<=256,
         "GPU_QUERY_COVERAGE_NOT_VERIFIED")
    rows={}
    for row in s.rows:
        need(type(row) is tuple and len(row)==7,"GPU_ROW_NOT_VERIFIED")
        p,b,i,l,r,v,ok=row
        need(all(u(x) for x in (p,b,i,l,r,v)) and pids.get(p)==b and i in nodes
             and ok is True and l<=r and max(r,s.cpu_r)-min(l,s.cpu_l)<=BOUND_NS
             and (p,b,i) not in rows,"GPU_ROW_NOT_VERIFIED")
        rows[p,b,i]=l,r,v
    return rows

def reduce(h,start,finish):
    nodes=checked(h)
    a,b=collect_shape(h,nodes,start),collect_shape(h,nodes,finish)
    need(a.keys()==b.keys() and start.lifetime_count==finish.lifetime_count,"GPU_GENERATION_CHURN")
    wall_lo=(finish.cpu_l-start.cpu_r)//1000
    wall_hi=(finish.cpu_r-start.cpu_l+999)//1000
    need(MIN_WINDOW_NS<=wall_lo*1000<=wall_hi*1000<=MAX_WINDOW_NS,"GPU_WRONG_WINDOW")
    group=defaultdict(list)
    for key,(l0,r0,t0) in a.items():
        l1,r1,t1=b[key]
        d=t1-t0
        need(0<=d<=(r1-l0+2*h.driver_bound_ns+999)//1000,"GPU_COUNTER_RESET_OR_RANGE")
        def cost(l,r,s):
            return max(r,s.cpu_r)-min(l,s.cpu_l)+h.driver_bound_ns
        err=(cost(l0,r0,start)+cost(l1,r1,finish)+999)//1000
        lo,hi=max(0,d-err),min(wall_hi,d+err)
        need(lo<=hi,"GPU_COUNTER_RESET_OR_RANGE")
        group[key[2]].append((lo,hi))
    need(any(lo>0 for pairs in group.values() for lo,_ in pairs),"GPU_NO_POSITIVE_RUNTIME_BOUND")
    result=[]
    for slot,(node,pairs) in enumerate(sorted(group.items()),1):
        lo,hi=max(lo for lo,_ in pairs),min(wall_hi,sum(hi for _,hi in pairs))
        result.append({"engine":slot,"class":nodes[node],"coveredProcesses":len(pairs),
                       "activeUsBounds":[lo,hi],
                       "engineMilliPercentBounds":[100_000*lo//wall_hi,
                           min(100_000,(100_000*hi+wall_lo-1)//wall_lo)]})
    # Bounds for admitted process handles on this mapped adapter; not physical
    # total, out-of-Job compositor work, power, frame rate or a benchmark win.
    return {"status":"DIAGNOSTIC_OWNED_PER_ENGINE","engines":result,
            "gpuTotal":None,"power":None,"score":None}

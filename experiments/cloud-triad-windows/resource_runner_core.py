"""Measure exact owned Windows browser arms; optional devices fail closed."""
from fractions import Fraction
import math
from time import perf_counter_ns,sleep

FIXED_NS=60_000_000_000
OVERRUN_NS=500_000_000
RAM_START_NS=50_000_000
RAM_DURATION_NS=500_000_000
POLL_NS=180_000_000


class Hold(ValueError): pass


def need(x,why):
    if not x: raise Hold(why)


def bound(a,z,r):
    for x in (a,z):
        keys=("left_ns","right_ns","usage_100ns","total_processes","active_processes")
        need(type(x) is dict and set(x)==set(keys) and
             all(type(x[k]) is int and 0<=x[k]<2**63 for k in keys) and
             x["left_ns"]<=x["right_ns"] and 0<x["active_processes"]<=x["total_processes"],
             "owned_cpu_invalid")
    low=z["left_ns"]-a["right_ns"]
    high=z["right_ns"]-a["left_ns"]
    ticks=z["usage_100ns"]-a["usage_100ns"]
    need(FIXED_NS<=low<=high<=FIXED_NS+OVERRUN_NS and
         z["total_processes"]>=a["total_processes"] and 0<=ticks<2**49,"owned_cpu_window_invalid")
    numbers=("before_ns","after_ns","private_working_set_bytes","processes")
    need(type(r) is dict and set(r)==set(numbers) and
         all(type(r[k]) is int and 0<r[k]<2**63 for k in numbers) and
         0<=r["before_ns"]-z["right_ns"]<=RAM_START_NS and
         0<=r["after_ns"]-r["before_ns"]<=RAM_DURATION_NS and
         r["private_working_set_bytes"]<=2**44,"owned_resident_endpoint_invalid")
    # Outward rounding in milli-percentage-points of one logical core.
    lower=Fraction(ticks*10_000_000,high)
    upper=Fraction(ticks*10_000_000,low)
    under,over=math.floor(lower),math.ceil(upper)
    need(0<=under<=over<=102400000,"owned_cpu_impossible_bounds")
    return {"ownedCpuMilliPercentagePointInterval":[under,over],
            "ownedPrivateResidentBytes":r["private_working_set_bytes"],
            "ownedLiveProcessesAtRamSample":r["processes"]}


def no_metric(reason):
    return {"state":"not_measured","reason":reason,"value":None}


def _hardware_hold(kind,exc,default):
    # Do not publish OS error text, arbitrary exceptions, file names, or paths.
    if kind=="power":
        from emi_windows import Hold as MeterHold
        from meter_worker import KNOWN_HOLDS
        if type(exc) is MeterHold and len(exc.args)==1 and type(exc.args[0]) is str and exc.args[0] in KNOWN_HOLDS:
            return no_metric(exc.args[0])
    return no_metric(default)


def collect(job,hwnd,*,gpu=None,meter=None,clock=perf_counter_ns,wait=sleep):
    """On one vetted arm. Returns raw-private validity only after caller vouches
    for entire visual/retention/cleanup arm. Optional hooks never affect
    measured CPU and RAM validity and cannot fabricate a zero.
    """
    devices={"gpu":gpu,"power":meter}
    optional={k:no_metric("source_not_selected_or_unavailable") for k in devices}
    for kind,device in tuple(devices.items()):
        if device is None: continue
        try:
            device.start(job,hwnd)
        except Exception as exc:
            optional[kind]=_hardware_hold(kind,exc,"hardware_start_rejected")
            try: device.close()
            except Exception: pass
            del devices[kind]
    try:
        job.assert_foreground(hwnd)
        first=job.cpu_sample()
        cutoff=first["right_ns"]+FIXED_NS
        while True:
            now=clock()
            if now>=cutoff: break
            wait(min(cutoff-now,POLL_NS)/1e9)
            need(clock()>now,"runner_monotonic_clock_stalled")
            job.assert_foreground(hwnd)
        job.assert_foreground(hwnd)
        last=job.cpu_sample()
        ram=job.memory_sample()
        stable=bound(first,last,ram)
        for kind,device in devices.items():
            if device is None: continue
            try:
                r=device.stop(job,hwnd,first,last,ram)
                need(type(r) is dict and type(r.get("state")) is str,"hardware_output_invalid")
                optional[kind]=r
            except Exception as exc:
                optional[kind]=_hardware_hold(kind,exc,"hardware_measurement_rejected")
        return {**stable,**optional}
    finally:
        for device in devices.values():
            if device is not None:
                try: device.close()
                except Exception: pass

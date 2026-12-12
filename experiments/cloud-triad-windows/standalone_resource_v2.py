"""Bounded four-metric adapter for the existing native retained-page benchmark.

Import and invoke run() from an exact reviewed Windows workflow. The supplied
qualifier must own app/window lifetime, real display and retained-document
witnesses and exact browser asset admission. This adapter is not an arbitrary
process monitor. Optional native readings are diagnostics, never a win score.
"""
import math
import time

import resource_runner_core as core
import process_snapshot as breakdown
from meter_worker import KNOWN_HOLDS,Meter

ROLES=("dexerion","edge","chrome")
# Round two is reversed to reduce a simple host warm-up order effect.
SEQUENCE=ROLES+tuple(reversed(ROLES))
FORMAT="dexerion-windows-resource-runner-v2"
GPU_HOLDS=frozenset({"gpu_no_local_nonsoftware_adapter","gpu_adapter_requires_hardware_validation",
                     "gpu_driver_control_not_qualified","gpu_read_only_discovery_unavailable"})
OPTIONAL_MISSING=KNOWN_HOLDS|GPU_HOLDS|{"source_not_selected_or_unavailable","hardware_start_rejected",
                                     "hardware_measurement_rejected"}


def _missing(metric):
    core.need(type(metric) is dict and set(metric)=={"state","reason","value"}
             and metric["state"]=="not_measured" and metric["value"] is None
             and type(metric["reason"]) is str and metric["reason"] in OPTIONAL_MISSING,
             "unsafe_unavailable_metric")
    return dict(metric)


class UnavailableGpu:
    """The default unqualified host never falls through to runtime readings."""
    def __init__(self,reason):
        core.need(type(reason) is str and reason in GPU_HOLDS,"untrusted_gpu_preflight")
        self.reason=reason

    def start(self,job,hwnd):
        pass

    def stop(self,job,hwnd,first,last,ram):
        return core.no_metric(self.reason)

    def close(self):
        pass


def checked_power(metric):
    if type(metric) is dict and metric.get("state")=="not_measured":
        return _missing(metric)
    fields={"state","energyJ","meanPowerW","meterIntervalSeconds","cpuAligned","scope"}
    core.need(type(metric) is dict and set(metric)==fields and
             metric["state"]=="observed_device_channel_only" and metric["cpuAligned"] is False
             and metric["scope"]=="one windows EMI device channel, not per-process or wall power",
             "power_source_unqualified")
    j,w,s=(metric[k] for k in ("energyJ","meanPowerW","meterIntervalSeconds"))
    core.need(all(type(v) in (float,int) and math.isfinite(v) and v>0 for v in (j,w,s))
             and 1<=s<=120 and 0<w<=5000 and abs(j/s-w)<=0.000011,
             "power_source_unqualified")
    return dict(metric)


def checked_sample(metric, gpu_project=_missing):
    cpu="ownedCpuMilliPercentagePointInterval"
    ram="ownedPrivateResidentBytes"
    procs="ownedLiveProcessesAtRamSample"
    core.need(type(metric) is dict and set(metric)=={cpu,ram,procs,"gpu","power","processBreakdown"},
              "resource_metric_fields_invalid")
    span=metric[cpu]
    core.need(type(span) is list and len(span)==2
             and all(type(x) is int for x in span) and 0<=span[0]<=span[1]<=102400000
             and type(metric[ram]) is int and 0<metric[ram]<=2**44
             and type(metric[procs]) is int and 0<metric[procs]<=4096,
             "resource_metric_value_invalid")
    return {cpu:list(span),ram:metric[ram],procs:metric[procs],
            "gpu":gpu_project(metric["gpu"]),"power":checked_power(metric["power"]),
            "processBreakdown":breakdown.inspect(metric["processBreakdown"])}


class _Observer:
    def __init__(self,settle,meter,gpu,collect,wait,process_snapshot):
        self.settle,self.meter,self.gpu,self.collect,self.wait=settle,meter,gpu,collect,wait
        self.process_snapshot=process_snapshot
        self._state=0
        self._value=None

    def after_sweep(self,job,hwnd):
        core.need(self._state==0,"measurement_observer_out_of_order")
        self.wait(self.settle)
        self._state=1

    def capture(self,job,hwnd):
        core.need(self._state==1,"measurement_observer_out_of_order")
        self._state=2
        self._value=self.collect(job,hwnd,gpu=self.gpu,meter=self.meter)
        # CPU/RAM and optional GPU/power reads have ended. This untimed,
        # separately labelled view must never perturb their sampling windows.
        try:
            rows=(breakdown.inspect(self.process_snapshot(job,hwnd)) if self.process_snapshot is not None
                  else breakdown.missing("disabled"))
        except Exception:
            rows=breakdown.missing()
        self._value={**self._value,"processBreakdown":rows}

    def admitted(self,verified,gpu_project):
        core.need(verified is True and self._state==2,"post_window_validation_missing")
        self._state=3
        return checked_sample(self._value,gpu_project)


def run(q,native,specs,*,make_meter=Meter,make_gpu=None,gpu_project=_missing,
        collect=core.collect,wait=time.sleep,clock=time.perf_counter_ns,process_snapshot=breakdown.capture):
    core.need(type(specs) is dict and set(specs)==set(ROLES),"benchmark_roles_invalid")
    # Do not mix stale qualification imports or a modified mask with current
    # pinned launch assets. Caller also verifies the actual Git/workflow pin.
    settle=q.natural.QUIET_SETTLE_SECONDS
    core.need(type(settle) in (int,float) and settle==2.25,"benchmark_quiet_window_changed")
    deadline=clock()+900_000_000_000
    results={role:[] for role in ROLES}
    for role in SEQUENCE:
        core.need(clock()+80_000_000_000<deadline,"resource_run_time_budget")
        sample=_Observer(settle,make_meter(),None if make_gpu is None else make_gpu(),
                         collect,wait,process_snapshot)
        complete=q.qualify_arm(native,role,specs[role],diagnostic=sample)
        results[role].append(sample.admitted(complete,gpu_project))
    core.need(clock()<deadline,"resource_run_time_budget")
    for role in ROLES:
        q.v6.ensure_assets(specs[role])
    return {"format":FORMAT,"state":"matched_raw_diagnostics","workload":"ten_retained_local_documents",
            "sequence":list(SEQUENCE),"cpuUnit":"milli-percentage-points of one logical core",
            "ramUnit":"native private resident bytes",
            "sameBrowserPairs":3,"comparativeScore":None,"readings":results}

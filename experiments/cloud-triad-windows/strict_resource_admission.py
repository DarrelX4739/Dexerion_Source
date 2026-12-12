"""Evidence gate: missing timed GPU or physical energy is NOT a passed run."""
import resource_runner_core as core
from gpu_dxcore_admission import ENGINE_CLASSES
import standalone_resource_v2 as lane

HARDWARE_HOLD = {"lab":"standalone_windows_stock","state":"hold",
                 "reason":"timed_gpu_or_physical_energy_evidence_missing",
                 "readings":None,"comparativeScore":None}


def require_gpu(metric):
    core.need(type(metric) is dict and set(metric)=={"state","engines","gpuTotal","score"}
              and metric["state"]=="observed_owned_per_engine_diagnostic"
              and metric["gpuTotal"] is None and metric["score"] is None,
              "timed_gpu_counter_not_admitted")
    rows=metric["engines"]
    core.need(type(rows) is list and 1<=len(rows)<=16,"timed_gpu_counter_not_admitted")
    for idx,row in enumerate(rows,1):
        core.need(type(row) is dict and set(row)=={"engine","class","coveredProcesses",
                  "activeUsBounds","engineMilliPercentBounds"} and row["engine"]==idx and
                  type(row["class"]) is str and row["class"] in ENGINE_CLASSES and
                  type(row["coveredProcesses"]) is int and 1<=row["coveredProcesses"]<=64,
                  "timed_gpu_counter_not_admitted")
        for key,cap in (("activeUsBounds",60_500_000),("engineMilliPercentBounds",100_000)):
            span=row[key]
            core.need(type(span) is list and len(span)==2 and all(type(x) is int for x in span)
                      and 0<=span[0]<=span[1]<=cap,"timed_gpu_counter_not_admitted")
    core.need(any(r["activeUsBounds"][0]>0 for r in rows),"timed_gpu_counter_not_admitted")
    return {"state":metric["state"],"engines":[dict(r) for r in rows],"gpuTotal":None,"score":None}


def require_every_arm(payload):
    read=payload["readings"]
    core.need(set(read)==set(lane.ROLES) and all(len(read[k])==2 for k in lane.ROLES),
              "native_arm_count_incomplete")
    classes=set()
    for browser in lane.ROLES:
        for arm in read[browser]:
            gpu=require_gpu(arm["gpu"])
            core.need(type(arm["power"]) is dict and arm["power"].get("state")=="observed_device_channel_only",
                      "physical_energy_channel_not_admitted")
            lane.checked_power(arm["power"])
            classes.add(tuple((e["engine"],e["class"]) for e in gpu["engines"]))
    core.need(len(classes)==1,"gpu_scope_differs_across_arms")
    return payload

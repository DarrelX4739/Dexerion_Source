"""Optional Windows GPU diagnostic *after* a benchmark window. Not a score.

Windows WDDM performance provider, filtered to this fixture's live Job
members. The hardware driver/adapter are independently identified. These
formatted snapshots have a provider-selected interval and are not tied to
the benchmark's CPU interval. Video allocations may overlap across PIDs.
No raw identifiers, adapter names, paths or command lines leave the process.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess
import sys

GPU_ENGINE = re.compile(
    r"pid_(\d{1,10})_luid_0x([0-9a-f]{8})_0x([0-9a-f]{8})_phys_(\d{1,2})"
    r"_eng_(\d{1,3})_engtype_([a-z0-9_]{1,32})",re.I)
GPU_MEMORY = re.compile(
    r"pid_(\d{1,10})_luid_0x([0-9a-f]{8})_0x([0-9a-f]{8})_phys_(\d{1,2})",re.I)
ENGINE_LABELS = {
    "3d":"3D","copy":"Copy","compute":"Compute","videodecode":"Video decode",
    "videoencode":"Video encode","videoprocessing":"Video processing",
    "graphics":"3D","overlay":"Overlay","other":"Other",
}
WAIT_TIMEOUT = 258
TIMEOUT_SECONDS = 7
MAX_ROWS = 1024
RECEIPT_LIMIT = 120_000

NOT_MEASURED = {"state":"not_measured","reason":"hardware_or_provider_scope_unverified",
                "value":None}
GPU_POWERSHELL = r"""
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[string[]]$ids = $env:DEX_OWNED_JOB_IDS.Split(',')
if ($ids.Count -lt 1 -or $ids.Count -gt 64 -or @($ids | Where-Object { $_ -cnotmatch '^[1-9][0-9]{0,9}$' }).Count -ne 0) { exit 3 }
$filter = ($ids | ForEach-Object { "Name LIKE 'pid[_]$($_)[_]%' " }) -join "OR "
function Read-ScopedGpu([string]$class, [string[]]$prop) {
  @(Get-CimInstance -ClassName $class -Filter $filter -Property $prop -ErrorAction Stop)
}
$engine = @(Read-ScopedGpu 'Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine' @('Name','UtilizationPercentage') |
  ForEach-Object { if ($null -ne $_.UtilizationPercentage) { [ordered]@{ name=$_.Name; percent=[int64]$_.UtilizationPercentage } } })
$memory = @(Read-ScopedGpu 'Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory' @('Name','DedicatedUsage','SharedUsage') |
  ForEach-Object { if ($null -ne $_.DedicatedUsage -and $null -ne $_.SharedUsage) {
    [ordered]@{ name=$_.Name; dedicated=[int64]$_.DedicatedUsage; shared=[int64]$_.SharedUsage }
  } })
if ($engine.Count -gt 1024 -or $memory.Count -gt 1024) { exit 4 }
[ordered]@{ engine=$engine; memory=$memory } | ConvertTo-Json -Depth 4 -Compress
"""


def _valid_int(value, max_value, min_value=0):
    return type(value) is int and min_value <= value <= max_value


def _check(condition):
    if not condition:
        raise ValueError("GPU WDDM observation unqualified")


def project_snapshot(doc, owned, luid):
    """Owned indices match caller's private stable process census; never PIDs."""
    _check(type(doc) is dict and set(doc)=={"engine","memory"} and
           all(type(doc[k]) is list and len(doc[k])<=MAX_ROWS for k in doc))
    _check(type(owned) is tuple and 1<=len(owned)<=64 and
           len(set(owned))==len(owned) and all(_valid_int(p,(1<<32)-1,1) for p in owned))
    _check(type(luid) is tuple and len(luid)==2 and any(luid) and
           all(_valid_int(x,(1<<32)-1) for x in luid))
    groups={pid:{"engines":[],"gpuMemory":None} for pid in owned}
    seen=set()
    for kind,rx,attrs in (("engine",GPU_ENGINE,{"name","percent"}),("memory",GPU_MEMORY,{"name","dedicated","shared"})):
        for row in doc[kind]:
            _check(type(row) is dict and set(row)==attrs and type(row["name"]) is str and len(row["name"])<160)
            m=rx.fullmatch(row["name"])
            _check(m is not None)
            pid=int(m[1])
            _check(pid in groups and (int(m[2],16),int(m[3],16))==luid and int(m[4])==0)
            if kind=="engine":
                node,label=int(m[5]),m[6].lower()
                _check((pid,node) not in seen and node<64 and _valid_int(row["percent"],100))
                seen.add((pid,node))
                groups[pid]["engines"].append({"node":node,"engineClass":ENGINE_LABELS.get(label,"Other"),
                                              "busyPercent":row["percent"]})
            else:
                _check(groups[pid]["gpuMemory"] is None and
                       all(_valid_int(row[k],2**51) for k in ("dedicated","shared")))
                groups[pid]["gpuMemory"]={"dedicatedBytes":row["dedicated"],"sharedBytes":row["shared"]}
    if not any(v["engines"] or v["gpuMemory"] is not None for v in groups.values()):
        return dict(NOT_MEASURED)
    # Process ordinals are useful only alongside the *same* native census.
    # A missing counter row is missing, never the well-formed zero value.
    return {"state":"observed_wddm_post_window_diagnostic", "benchmarkIntervalAligned":False,
            "allProcessRowsAreSeparate":True,"memoryMayOverlapAcrossProcesses":True,
            "ownedProcesses":[{"processSlot":i,"engines":sorted(groups[pid]["engines"],key=lambda e:e["node"]) or None,
                  "gpuMemory":groups[pid]["gpuMemory"]} for i,pid in enumerate(owned,1)],
            "gpuTotal":None,"power":None,"score":None}


def _powershell(owned, launcher=subprocess.run):
    _check(os.name=="nt")
    system=Path(os.environ.get("SystemRoot",""))
    ps=system/"System32"/"WindowsPowerShell"/"v1.0"/"powershell.exe"
    _check(system.is_absolute() and ps.is_file() and
           all(_valid_int(p,(1<<32)-1,1) for p in owned))
    env={k:v for k,v in os.environ.items() if k.upper() in
         {"SYSTEMROOT","SYSTEMDRIVE","WINDIR","TEMP","TMP","LOCALAPPDATA","USERPROFILE"}}
    env["DEX_OWNED_JOB_IDS"]=",".join(map(str,owned))
    r=launcher([str(ps),"-NoLogo","-NoProfile","-NonInteractive","-Command",GPU_POWERSHELL],
               env=env,cwd=str(ps.parent),capture_output=True,timeout=TIMEOUT_SECONDS,check=False)
    _check(r.returncode==0 and type(r.stdout) is bytes and 0<len(r.stdout)<=RECEIPT_LIMIT)
    return json.loads(r.stdout.decode("ascii",errors="strict"))


def _device_ticket(gpu=None):
    if gpu is None:
        import native_gpu_dxcore as gpu
    ticket=gpu.local_luid()
    backend=gpu.DXCore(ticket)
    try:
        wddm,driver=backend.epoch(ticket)
        return {"luid":list(ticket),"wddm":wddm,"driver":driver}
    finally:
        backend.close()


def _bounded_device(launcher=subprocess.run):
    f=Path(__file__).resolve()
    r=launcher([sys.executable,"-E","-s",str(f),"--device-ticket"],
               capture_output=True,timeout=5,check=False,cwd=str(f.parent))
    _check(r.returncode==0 and type(r.stdout) is bytes and 0<len(r.stdout)<=256)
    obj=json.loads(r.stdout.decode("ascii",errors="strict"))
    _check(type(obj) is dict and set(obj)=={"luid","wddm","driver"} and type(obj["luid"]) is list and
           len(obj["luid"])==2 and any(obj["luid"]) and all(_valid_int(v,2**32-1) for v in obj["luid"]) and
           _valid_int(obj["wddm"],9999,2000) and _valid_int(obj["driver"],2**64-1,1))
    return obj


def optional_wddm_snapshot(job, hwnd, native, *, query=_powershell, device=_bounded_device):
    """Recheck held native generations before/after OS provider reads.

    The caller must keep this outside the sample interval and report only
    projected rows associated with this same census. No machine performance
    ranking or absolute GPU wattage can be obtained here.
    """
    handles={}
    try:
        _check(type(job) is native.OwnedJob)
        job.assert_foreground(hwnd)
        ticket=device()  # Bounded subprocess, one known local adapter only.
        wanted=tuple(ticket["luid"])
        pids=job.job_pids()
        _check(type(pids) is tuple and 1<=len(pids)<=64 and job.pid in pids)
        def live(h):
            b,x,_=native._proc_times(job.api,h)
            _check(job._in_job(h) and job.api.WaitForSingleObject(h,0)==WAIT_TIMEOUT and b>0 and x==0)
            return b
        for p in pids:
            h=job.api.OpenProcess(0x101000,False,p)
            _check(bool(h))
            handles[p]=(h,None)
            handles[p]=(h,live(h))
        _check(handles[job.pid][1]==job.birth and job.job_pids()==pids)
        raw=query(pids)
        _check(job.job_pids()==pids and device()==ticket)
        _check(all(live(h)==b for h,b in handles.values()))
        job.assert_foreground(hwnd)
        return project_snapshot(raw,pids,wanted)
    except Exception:
        return dict(NOT_MEASURED)
    finally:
        for h,_ in handles.values():
            try: job.api.CloseHandle(h)
            except Exception: pass


if __name__=="__main__":
    # An internal bounded subprocess: no process queries or outer receipt,
    # only independently identified hardware data returned to its caller.
    if sys.argv[1:] != ["--device-ticket"]:
        raise SystemExit(2)
    try:
        print(json.dumps(_device_ticket(),separators=(",",":"),allow_nan=False))
    except Exception:
        raise SystemExit(1) from None

"""Exact-source Windows Dexerion/Edge/Chrome diagnostic. No rankings."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

import qualify_retained as q
import retained_four_metric as f
import resource_runner_core as core
import run_retained_exploratory as stock
from run_retained_attribution import measured_memory_control

SUFFIX="/.github/workflows/dexerion-windows-four-metric.yml@refs/heads/E-dev"
HOLD={"format":f.FORMAT,"state":"hold","reason":"native_identity_measurement_or_output_unverified",
      "comparativeScore":None}
MAX_RECEIPT_BYTES=32768
FIELDS={"format","state","workload","sequence","cpuUnit","ramUnit",
        "sameBrowserPairs","comparativeScore","readings"}


GPU_WITNESS={
    "NO_LOCAL_NONSOFTWARE_DXGI_ADAPTER":"gpu_no_local_nonsoftware_adapter",
    "OTHER_ADAPTER_UNQUALIFIED":"gpu_adapter_requires_hardware_validation",
    "DESKTOP_VENDOR_CANDIDATE_UNQUALIFIED":"gpu_driver_control_not_qualified",
    "DISCOVERY_UNAVAILABLE":"gpu_read_only_discovery_unavailable",
    "DISCOVERY_ERROR":"gpu_read_only_discovery_unavailable",
}
GPU_PREFIX="DEX_WINDOWS_DXGI_WITNESS "


def gpu_preflight(*, read=subprocess.run):
    unknown="gpu_read_only_discovery_unavailable"
    try:
        source=Path(__file__).resolve().with_name("windows_gpu_preflight.py")
        v=read([sys.executable,"-E","-s",str(source)],capture_output=True,text=True,
               encoding="utf-8",errors="strict",timeout=4,check=False)
        row=v.stdout.strip()
        if v.returncode!=0 or len(row)>256 or row.count("\n") or not row.startswith(GPU_PREFIX):
            return unknown
        d=json.loads(row[len(GPU_PREFIX):])
        if (type(d) is not dict or set(d)!={"status","scored","gpu"}
                or type(d["status"]) is not str or d["scored"] is not False or d["gpu"] is not None):
            return unknown
        return GPU_WITNESS.get(d["status"],unknown)
    except (OSError,ValueError,TypeError,AttributeError,subprocess.TimeoutExpired):
        return unknown


def inspect_receipt(data,status,*,gpu_project=f._missing):
    if type(status) is not int or status !=0:
        core.need(data==HOLD,"failed_run_attempted_result_projection")
        return dict(HOLD),1
    core.need(type(data) is dict and set(data)==FIELDS and data["format"]==f.FORMAT
              and data["state"]=="matched_raw_diagnostics" and data["workload"]=="ten_retained_local_documents"
              and data["sequence"]==list(f.SEQUENCE)
              and data["cpuUnit"]=="milli-percentage-points of one logical core"
              and data["ramUnit"]=="native private resident bytes"
              and type(data["sameBrowserPairs"]) is int and data["sameBrowserPairs"]==3
              and data["comparativeScore"] is None,"resource_receipt_scope_invalid")
    rows=data["readings"]
    core.need(type(rows) is dict and set(rows)==set(f.ROLES)
              and all(type(rows[r]) is list and len(rows[r])==2 for r in f.ROLES),
              "resource_receipt_pair_incomplete")
    return {**data,"readings":{r:[f.checked_sample(a,gpu_project) for a in rows[r]] for r in f.ROLES}},0


def project(path,status):
    try:
        core.need(path.is_file() and not path.is_symlink()
                  and 0<path.stat().st_size<=MAX_RECEIPT_BYTES,"unsafe_resource_receipt")
        data=json.loads(path.read_text(encoding="utf-8"))
        return inspect_receipt(data,status)
    except (ValueError,OSError,TypeError,KeyError,OverflowError):
        return dict(HOLD),1


def main(argv=None):
    p=argparse.ArgumentParser(description=__doc__)
    for role in f.ROLES:
        p.add_argument("--"+role,required=True)
    p.add_argument("--source",required=True)
    p.add_argument("--source-tree",required=True)
    p.add_argument("--receipt",required=True)
    a=p.parse_args(argv)
    try:
        env=os.environ
        q.v6.need(os.name=="nt" and env.get("GITHUB_WORKFLOW_REF")==q.REPOSITORY+SUFFIX,
                  "unsupported_review_host")
        # Verify the unchanged native display controls and exact stock packages
        # before creating any owned-job child or reading an optional sensor.
        import win32_native as native
        q.verified_host(env,{"workPx":q.natural.WORK,"screenPx":q.natural.SCREEN})
        q.verified_host(env,q.v6.host_controls(native))
        specs=stock.stocks_for(a)
        measured_memory_control(native)
        # This default standard host has no trusted hardware calibration.
        # Run isolated actual DXGI discovery, not a simulated GPU measurement.
        reason=gpu_preflight()
        result,rc=inspect_receipt(f.run(q,native,specs,make_gpu=lambda:f.UnavailableGpu(reason)),0)
    except Exception:
        result,rc=dict(HOLD),1
    q.v6.private_receipt(Path(a.receipt),result)
    return rc


if __name__=="__main__":
    if len(sys.argv)==4 and sys.argv[1]=="--project":
        document,rc=project(Path(sys.argv[2]),int(sys.argv[3]))
        print("DEX_WINDOW_RESOURCES "+json.dumps(document,separators=(",",":"),allow_nan=False))
        raise SystemExit(rc)
    raise SystemExit(main())

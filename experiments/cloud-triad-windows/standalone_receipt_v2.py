"""Bounded preflight and receipt projection for the standalone Windows runner."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

import standalone_resource_v2 as f
import resource_runner_core as core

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


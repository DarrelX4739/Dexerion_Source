"""Windows normal-start, one-delivered-fixture resource diagnostic; no score."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import tempfile
import time

import qualify_retained as q
import ram_attribution as ram
import resource_runner_core as core
import retained_four_metric as f
import run_four_metric as four
import run_retained_exploratory as stock
from meter_worker import Meter
from retained_fixture import retained_server
from run_retained_attribution import measured_memory_control,ram_view

SUFFIX="/.github/workflows/dexerion-windows-single-fixture.yml@refs/heads/E-dev"
FORMAT="dexerion-windows-single-fixture-v1"
WORKLOAD="one_delivered_normal_address_bar_fixture"
FAMILIES=("root","pinnedImageChildren","pinnedHelpers","unverifiedImages")
CPU_KEY="ownedCpuMilliPercentagePointInterval"
RAM_KEY="ownedPrivateResidentBytes"
PROC_KEY="ownedLiveProcessesAtRamSample"
MISSING_ROLES={"state":"not_measured","reason":"optional_owned_image_family_unavailable","value":None}
QUALIFIERS={
    "fixtureDocumentsDelivered":1,
    "nativeTabCountVerified":None,
    "sameFixturePixelsAfterFirstAndLastShortcuts":True,
    "timedFixtureFetchOrActivation":False,
    "knownPhysicalViewportCssDprOne":[890,615],
}
HOLD={"format":FORMAT,"state":"hold","reason":"native_identity_measurement_or_output_unverified",
      "comparativeScore":None}
FIELDS={"format","state","workload","sequence","qualifiers","cpuUnit","ramUnit",
        "sameBrowserPairs","comparativeScore","readings"}
ROW_FIELDS={CPU_KEY,RAM_KEY,PROC_KEY,"gpu","power","afterWindowResidentImageFamilies"}


def validated_url(urls):
    core.need(type(urls) is tuple and len(urls)==1 and type(urls[0]) is str,
              "single_fixture_scope_invalid")
    m=q.TAB_ROUTE.fullmatch(urls[0])
    core.need(m is not None and int(m[1])<=65535 and m[3]=="00","single_fixture_scope_invalid")
    return m


def launch_args(role,profile,version,urls):
    m=validated_url(urls)
    # Constructor accepts the exact private fixture for validation only.
    reference=f"http://127.0.0.1:{m[1]}/comparison-diagnostic/{m[2]}"
    args=q.v6.window_args(role,profile,version,reference,diagnose=True)
    core.need(args[-1]==reference and not any(
        x.startswith(("http://","https://","file://")) for x in args[:-1]),
        "unexpected_external_launch_target")
    return args[:-1]


class SingleInput:
    """Fixed native chords for the owned browser; no UIA, CDP or extra tabs."""
    def __init__(self,native,job,hwnd,urls,*,wait=time.sleep):
        validated_url(urls)
        self.native,self.job,self.hwnd,self.url,self.wait=native,job,hwnd,urls[0],wait
        self.did_navigate=False

    def _packet(self,packet):
        self.job.assert_foreground(self.hwnd)
        self.native._keys(self.job.api,packet)
        self.job.assert_foreground(self.hwnd)

    def _control(self,key):
        self._packet(((0x11,0,0),(key,0,0),(key,0,2),(0x11,0,2)))

    def navigate(self):
        core.need(not self.did_navigate,"single_fixture_navigation_repeated")
        self.did_navigate=True
        self._control(0x4c)
        self.wait(.25)
        self._packet(tuple(x for ch in self.url for x in ((0,ord(ch),4),(0,ord(ch),6))))
        self._packet(((0x0d,0,0),(0x0d,0,2)))

    def endpoint_shortcuts(self, witness):
        core.need(self.did_navigate,"single_fixture_navigation_unverified")
        # Only witness what actually paints. Looking the same does not prove
        # indexing works on a hidden tab or that there is exactly one native tab.
        for key in (0x31,0x39):
            self._control(key)
            self.wait(q.TAB_SWITCH_SETTLE_SECONDS)
            q.unique_window(self.job,self.hwnd)
            witness()


def checked_families(obj):
    if obj==MISSING_ROLES:
        return dict(MISSING_ROLES)
    core.need(type(obj) is dict and set(obj)=={"state","scope","processCount","privateWorkingSetBytes","imageFamilies"}
              and obj["state"]=="observed" and obj["scope"]=="separate_post_window_owned_image_families"
              and type(obj["processCount"]) is int and 1<=obj["processCount"]<=ram.MAX_PROCESSES
              and type(obj["privateWorkingSetBytes"]) is int and 1<=obj["privateWorkingSetBytes"]<=2**44,
              "single_fixture_image_scope_invalid")
    fam=obj["imageFamilies"]
    core.need(type(fam) is dict and set(fam)==set(FAMILIES) and all(type(xs) is list and len(xs)==2
        and type(xs[0]) is int and 0<=xs[0]<=ram.MAX_PROCESSES
        and type(xs[1]) is int and 0<=xs[1]<=2**44 and (xs[0]>0 or xs[1]==0)
        for xs in fam.values()) and fam["root"][0]==1 and fam["pinnedHelpers"]==[0,0]
        and sum(xs[0] for xs in fam.values())==obj["processCount"]
        and sum(xs[1] for xs in fam.values())==obj["privateWorkingSetBytes"],
        "single_fixture_image_scope_invalid")
    return {**obj,"imageFamilies":{k:list(fam[k]) for k in FAMILIES}}


def image_families(role,job,hwnd):
    # Optional, separate snapshot after the canonical RAM endpoint. Some
    # owned generations could change when attributing an image; decline only
    # this diagnostic, never assert canonical RAM failed or mix these bytes.
    try:
        rows=[]
        job.assert_foreground(hwnd)
        after_window=job.cpu_sample()
        measured=job.memory_sample(private_image_sink=lambda *parts:rows.append(parts))
        job.assert_foreground(hwnd)
        core.need(len(rows)==1,"image_family_source_incomplete")
        root,birth,first,last,raw,identity_end,numeric=rows[0]
        core.need(numeric is measured and root==job.pid and birth==job.birth,
                  "image_family_source_changed")
        classified=tuple(ram.Row(p,g0,g1,True,True,pri,ws,
                        ram.ImageFamily.PINNED_BROWSER if same is True else ram.ImageFamily.UNVERIFIED_IMAGE)
                        for p,g0,g1,pri,ws,same in raw)
        v=ram.project(ram.Snapshot(role,root,birth,True,after_window["right_ns"],
                     measured["before_ns"],measured["after_ns"],identity_end,
                     first,last,classified,measured["private_working_set_bytes"],measured["processes"]))
        return checked_families({"state":"observed","scope":"separate_post_window_owned_image_families",
                                 **ram_view(v)})
    except Exception:
        return dict(MISSING_ROLES)


def arm(native,role,spec,*,gpu,meter,wait=time.sleep,collect=core.collect):
    q.v6.ensure_assets(spec)
    with tempfile.TemporaryDirectory(prefix="dexwin-one-fixture-") as d, retained_server(q.v6.vis.scene_html(),1) as (lab,urls):
        args=launch_args(role,Path(d),spec["version"],urls)
        with native.OwnedJob(spec["path"],args,spec["path"].parent) as job:
            hwnd=job.window(timeout=30)
            job.activate(hwnd,width=q.natural.INITIAL[0],height=q.natural.INITIAL[1])
            keys=SingleInput(native,job,hwnd,urls,wait=wait)
            wait(q.INITIAL_WINDOW_SETTLE_SECONDS)
            keys.navigate()
            lab.wait_count(1,timeout=12)
            q.native_scene(q.natural.fit,q.v6,native,job,hwnd,role)
            def scene():
                q.native_scene(q.natural.endpoint,q.v6,native,job,hwnd)
            keys.endpoint_shortcuts(scene)
            wait(q.natural.QUIET_SETTLE_SECONDS)
            q.unique_window(job,hwnd)
            scene()
            lab.advance("timed")
            primary=collect(job,hwnd,gpu=gpu,meter=meter)
            # Confirm same presented pixels and no fixture activity before
            # optional diagnostics. The canonical timed bracket has ended.
            scene()
            keys.endpoint_shortcuts(scene)
            lab.advance("done")
            families=image_families(role,job,hwnd)
            q.unique_window(job,hwnd)
            q.v6.ensure_assets(spec)
            job.close(hwnd)
        core.need(lab.receipt()=={"tabCount":1,"documentIdentityPreserved":False,
            "noTimedFixtureActivations":True,"exactOneDeliveryPerTab":True},"single_fixture_not_admitted")
    q.v6.ensure_assets(spec)
    return check_row({**primary,"afterWindowResidentImageFamilies":families})


def check_row(row):
    core.need(type(row) is dict and set(row)==ROW_FIELDS,"single_fixture_fields_invalid")
    v={k:x for k,x in row.items() if k!="afterWindowResidentImageFamilies"}
    out=f.checked_sample(v)
    try:
        images=checked_families(row["afterWindowResidentImageFamilies"])
    except (ValueError,TypeError,KeyError):
        images=dict(MISSING_ROLES)
    return {**out,"afterWindowResidentImageFamilies":images}


def run(native,specs,reason,*,one=arm,make_meter=Meter,clock=time.perf_counter_ns):
    core.need(type(specs) is dict and set(specs)==set(f.ROLES),"single_fixture_roles_invalid")
    deadline=clock()+900_000_000_000
    readings={role:[] for role in f.ROLES}
    for role in f.SEQUENCE:
        core.need(clock()+80_000_000_000<deadline,"single_fixture_native_budget")
        data=one(native,role,specs[role],gpu=f.UnavailableGpu(reason),meter=make_meter())
        readings[role].append(check_row(data))
    core.need(clock()<deadline,"single_fixture_native_budget")
    for spec in specs.values():
        q.v6.ensure_assets(spec)
    return {"format":FORMAT,"state":"matched_raw_diagnostics","workload":WORKLOAD,
            "sequence":list(f.SEQUENCE),"qualifiers":dict(QUALIFIERS),"cpuUnit":"milli-percentage-points of one logical core",
            "ramUnit":"native private resident bytes","sameBrowserPairs":3,"comparativeScore":None,"readings":readings}


def inspect_receipt(result,status):
    if type(status) is not int or status!=0:
        return dict(HOLD),1
    core.need(type(result) is dict and set(result)==FIELDS and result["format"]==FORMAT
              and result["state"]=="matched_raw_diagnostics" and result["workload"]==WORKLOAD
              and result["sequence"]==list(f.SEQUENCE) and result["qualifiers"]==QUALIFIERS
              and result["cpuUnit"]=="milli-percentage-points of one logical core"
              and result["ramUnit"]=="native private resident bytes" and type(result["sameBrowserPairs"]) is int
              and result["sameBrowserPairs"]==3 and result["comparativeScore"] is None,
              "single_fixture_projection_scope_invalid")
    rows=result["readings"]
    core.need(type(rows) is dict and set(rows)==set(f.ROLES)
              and all(type(rows[r]) is list and len(rows[r])==2 for r in f.ROLES),
              "single_fixture_pair_invalid")
    # Copy the known qualifiers rather than render arbitrary parsed equal values.
    return {**result,"qualifiers":dict(QUALIFIERS),
            "readings":{r:[check_row(a) for a in rows[r]] for r in f.ROLES}},0


def project(path,status):
    try:
        core.need(path.is_file() and not path.is_symlink() and 0<path.stat().st_size<=32768,
                  "single_fixture_receipt_invalid")
        return inspect_receipt(json.loads(path.read_text(encoding="utf-8")),status)
    except (ValueError,OSError,TypeError,KeyError,OverflowError):
        return dict(HOLD),1


def main(argv=None):
    p=argparse.ArgumentParser(description=__doc__)
    for role in f.ROLES:
        p.add_argument("--"+role,required=True)
    p.add_argument("--source",required=True)
    p.add_argument("--source-tree",required=True)
    p.add_argument("--receipt",required=True)
    args=p.parse_args(argv)
    try:
        core.need(os.name=="nt" and os.environ.get("GITHUB_WORKFLOW_REF")==q.REPOSITORY+SUFFIX,
                  "single_fixture_host_invalid")
        import win32_native as native
        q.verified_host(os.environ,{"workPx":q.natural.WORK,"screenPx":q.natural.SCREEN})
        q.verified_host(os.environ,q.v6.host_controls(native))
        specs=stock.stocks_for(args)
        measured_memory_control(native)
        result,rc=inspect_receipt(run(native,specs,four.gpu_preflight()),0)
    except Exception:
        result,rc=dict(HOLD),1
    q.v6.private_receipt(Path(args.receipt),result)
    return rc


if __name__=="__main__":
    if len(sys.argv)==4 and sys.argv[1]=="--project":
        result,rc=project(Path(sys.argv[2]),int(sys.argv[3]))
        print("DEX_WINDOW_SINGLE_FIXTURE "+json.dumps(result,separators=(",",":"),allow_nan=False))
        raise SystemExit(rc)
    raise SystemExit(main())
